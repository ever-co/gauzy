/**
 * `@gauzy/core` boots the whole application graph from its barrel — configuration, the ORM, the job
 * registry, the module scanner — none of which a billing ledger needs and none of which is available
 * outside a running application. The seam is therefore doubled at the module boundary, exactly as the
 * catalogue and inventory packages' service specs do, and **the service under test is the real one**,
 * with the platform's real money layer and the platform's own `isUniqueViolation` behind it — the
 * whole point of the race case below is which errors it recognises.
 */
jest.mock('@gauzy/core', () => {
	const { NotFoundException } = require('@nestjs/common');

	/** A no-op decorator factory: the entities are declared but never mapped onto a database here. */
	const decorator = () => () => undefined;

	class BaseEntity {}

	const RequestContext = {
		currentUser: () => null,
		currentUserId: () => null,
		currentTenantId: (): string | null => null,
		currentOrganizationId: (): string | null => null,
		currentEmployeeId: () => null,
		hasPermission: () => false
	};

	class TenantAwareCrudService {
		constructor(
			protected readonly typeOrmRepository: any,
			protected readonly mikroOrmRepository?: any
		) {}

		get ormType(): string {
			return 'typeorm';
		}

		/** The platform's read, kept inside the caller's tenant and organization (a caller confined to one). */
		async find(options: any = {}): Promise<any> {
			const tenantId = RequestContext.currentTenantId();
			const organizationId = RequestContext.currentOrganizationId();

			return this.typeOrmRepository.find({
				...options,
				where: {
					...(options.where ?? {}),
					...(tenantId ? { tenantId } : {}),
					...(organizationId ? { organizationId } : {})
				}
			});
		}

		async paginate(options: any = {}): Promise<any> {
			const [items, total] = await this.typeOrmRepository.findAndCount(options);

			return { items, total };
		}

		async findOneByIdString(id: any, options: any = {}): Promise<any> {
			if (!id) {
				throw new NotFoundException('The requested record was not found');
			}

			const record = await this.typeOrmRepository.findOne({
				...options,
				where: { ...(options.where ?? {}), id }
			});

			if (!record) {
				throw new NotFoundException('The requested record was not found');
			}

			return record;
		}

		async create(entity: any): Promise<any> {
			return this.typeOrmRepository.save(this.typeOrmRepository.create(entity));
		}

		async update(id: any, partial: any): Promise<any> {
			return this.typeOrmRepository.update(id, partial);
		}

		async delete(criteria: any): Promise<any> {
			return this.typeOrmRepository.delete(criteria);
		}

		async softDelete(criteria: any): Promise<any> {
			return this.typeOrmRepository.softDelete(criteria);
		}

		async softRemove(id: any): Promise<any> {
			const record = await this.findOneByIdString(id);

			await this.typeOrmRepository.softDelete(id);

			return { ...record, deletedAt: new Date() };
		}
	}

	return {
		TenantAwareCrudService,
		BaseEntity,
		TenantBaseEntity: BaseEntity,
		TenantOrganizationBaseEntity: BaseEntity,
		TenantOrganizationBaseDTO: class {},
		MikroOrmBaseEntityRepository: class {},
		ColumnIndex: decorator,
		MultiORMColumn: decorator,
		MultiORMEntity: decorator,
		MultiORMManyToOne: decorator,
		MultiORMOneToMany: decorator,
		VersionedColumn: decorator,
		JsonColumn: decorator,
		ColumnNumericTransformerPipe: class {
			to(value: unknown) {
				return value;
			}
			from(value: unknown) {
				return value;
			}
		},
		BaseEvent: class {},
		EventBus: class {},
		Money: jest.requireActual('@gauzy/core/src/lib/money/money').Money,
		isUniqueViolation: jest.requireActual('@gauzy/core/src/lib/core/errors/unique-violation').isUniqueViolation,
		// The order path's fence a charge claim is measured in (`chargeClaimWindowMs`): the platform's own stale-lock
		// window, `IdempotencyService.DEFAULT_STALE_LOCK_MS` in `idempotency.service.ts`.
		IdempotencyService: class IdempotencyService {
			static readonly DEFAULT_STALE_LOCK_MS = 2 * 60 * 1000;
		},
		SequenceService: class SequenceService {},
		// The same object the base class reads, so a suite's spies on it reach the base class's scope too.
		RequestContext
	};
});

import { NotFoundException } from '@nestjs/common';
import { FindOperator } from 'typeorm';
import { RequestContext } from '@gauzy/core';
import { SubscriptionBillingStatus } from '../subscription.types';
import { SubscriptionBillingService, chargeClaimWindowMs } from './subscription-billing.service';

/**
 * The billing ledger: one row per cycle, and the attempt history on it.
 *
 * The service owns the two writes that make a billing run safe to retry, and doc 05 §15.4 states
 * both of them as invariants of the table:
 *
 * - **one billing row per `(subscription, periodStart)`** — "the unique index is what makes a retried
 *   billing run idempotent, which is the whole point of the constraint" — so `createPending` answers
 *   the row that is already there rather than opening a second one, and a loser of an insert race
 *   reads the winner's row instead of being handed a driver error;
 * - **`paidAt` is non-null exactly when `status = 'PAID'`** — the pair asserts what the other says
 *   rather than merely accompanying it — plus `amount >= 0` and `periodStart < periodEnd`.

 * The suite pins those, the refusal that keeps the cycle's own arithmetic honest (a period that does
 * not end after it starts, a negative amount), the attempt history every dunning decision is read
 * from, and the refund guard ("only a paid cycle has money to give back").
 *
 * The service is constructed directly over one in-memory table. The double states the `where` and the
 * operators the service states — equality, `In` and `LessThanOrEqual` — because a double that
 * answered everything would make the due-retry and scope cases vacuous.
 */

const TENANT = '00000000-0000-4000-8000-000000000001';
const ORG = '00000000-0000-4000-8000-000000000002';
const OTHER_ORG = '00000000-0000-4000-8000-000000000003';
const SUBSCRIPTION = '00000000-0000-4000-8000-000000000010';
const OTHER_SUBSCRIPTION = '00000000-0000-4000-8000-000000000011';

type Row = Record<string, any>;

const PERIOD_START = new Date('2026-03-01T00:00:00.000Z');
const PERIOD_END = new Date('2026-04-01T00:00:00.000Z');

/**
 * The in-memory stand-in for the cycle table's TypeORM repository.
 *
 * @param rows The whole table.
 * @param options.onSave What the write does instead of succeeding, when a case is about a race.
 */
function repository(rows: Row[], options: { onSave?: (entity: Row) => void } = {}) {
	let sequence = 0;
	const live = () => rows.filter((row) => !row.deletedAt);
	const same = (left: unknown, right: unknown) => String(left ?? '') === String(right ?? '');
	/** The instant a column value stands for, whichever form the driver handed it back in. */
	const instant = (value: unknown): number => new Date(value as string | number | Date).getTime();
	const matchesValue = (value: unknown, expected: unknown): boolean => {
		if (expected instanceof FindOperator) {
			switch (expected.type) {
				case 'in':
					return (expected.value ?? []).some((candidate: unknown) => matchesValue(value, candidate));
				case 'lessThanOrEqual':
					return instant(value ?? 0) <= instant(expected.value ?? 0);
				// SQL's `NULL < x` matches nothing, which is why a stale-or-absent claim is stated as `Or(IsNull(), LessThan(…))`.
				case 'lessThan':
					return value !== null && value !== undefined && instant(value) < instant(expected.value);
				case 'or':
					return (expected.value as unknown as unknown[]).some((operand) => matchesValue(value, operand));
				case 'isNull':
					return value === null || value === undefined;
				default:
					throw new Error(`the in-memory double does not implement the "${expected.type}" operator`);
			}
		}

		// TypeORM drops an `undefined` member from the condition rather than matching nothing.
		if (expected === undefined) {
			return true;
		}

		// A timestamp column hands back a `Date` and the condition carries one too.
		if (value instanceof Date || expected instanceof Date) {
			return instant(value ?? 0) === instant(expected ?? 0);
		}

		return same(value, expected);
	};
	const matches = (row: Row, where: Row = {}): boolean =>
		Object.entries(where ?? {}).every(([field, expected]) => matchesValue(row[field], expected));
	const sorted = (found: Row[], order?: Record<string, 'ASC' | 'DESC'>) => {
		const columns = Object.keys(order ?? {});

		if (!columns.length) {
			return found;
		}

		return [...found].sort((left, right) => {
			for (const column of columns) {
				const a = left[column] instanceof Date ? left[column].getTime() : left[column];
				const b = right[column] instanceof Date ? right[column].getTime() : right[column];

				if (a === b) {
					continue;
				}

				const direction = order?.[column] === 'DESC' ? -1 : 1;

				return (a > b ? 1 : -1) * direction;
			}

			return 0;
		});
	};
	const limited = (found: Row[], take?: number) => (take === undefined ? found : found.slice(0, take));

	return {
		rows: live,
		find: async (options: any = {}) =>
			limited(sorted(live().filter((row) => matches(row, options.where)), options.order), options.take),
		findOne: async (options: any = {}) => live().find((row) => matches(row, options.where)) ?? null,
		findAndCount: async (options: any = {}) => {
			const items = live().filter((row) => matches(row, options.where));

			return [items, items.length];
		},
		count: async (options: any = {}) => live().filter((row) => matches(row, options.where)).length,
		create: (partial: any) => ({
			// The platform's own `create` stamps the tenant the request carries onto the row it writes.
			...(partial.tenantId === undefined ? { tenantId: RequestContext.currentTenantId() } : {}),
			...(partial.organizationId === undefined ? { organizationId: RequestContext.currentOrganizationId() } : {}),
			...partial
		}),
		save: async (entity: any) => {
			options.onSave?.(entity);

			if (entity.id) {
				const index = rows.findIndex((row) => same(row.id, entity.id));

				if (index >= 0) {
					rows[index] = { ...rows[index], ...entity };

					return rows[index];
				}
			}

			const created = { id: `billing-new-${++sequence}`, ...entity };

			rows.push(created);

			return created;
		},
		// TypeORM's `update` applies the whole criteria it is handed - the conditional writes predicate the status
		// and the billing history in it - so the double matches every member, not the id alone.
		update: async (criteria: any, partial: any) => {
			const where = typeof criteria === 'string' ? { id: criteria } : (criteria ?? {});
			const index = rows.findIndex((row) => matches(row, where));

			if (index >= 0) {
				Object.assign(rows[index], partial);
			}

			return { affected: index >= 0 ? 1 : 0 };
		},
		softDelete: async (criteria: any) => {
			// The platform's `softDelete` takes an id as readily as a criteria object.
			const where = typeof criteria === 'string' ? { id: criteria } : criteria;
			const matching = rows.filter((row) => matches(row, where));

			for (const row of matching) {
				row.deletedAt = new Date();
			}

			return { affected: matching.length };
		},
		// A hard delete removes the rows it matches, so a suite can see what a removal took and what it left.
		delete: async (criteria: any) => {
			const where = typeof criteria === 'string' ? { id: criteria } : criteria;
			const matching = rows.filter((row) => matches(row, where));

			for (const row of matching) {
				rows.splice(rows.indexOf(row), 1);
			}

			return { affected: matching.length };
		}
	};
}

/** One `subscription_billing` row, as the service reads it. */
const billingRow = (id: string, overrides: Row = {}): Row => ({
	id,
	tenantId: TENANT,
	organizationId: ORG,
	subscriptionId: SUBSCRIPTION,
	periodStart: new Date(PERIOD_START),
	periodEnd: new Date(PERIOD_END),
	amount: '120.000000',
	currency: 'USD',
	status: SubscriptionBillingStatus.PENDING,
	dueAt: new Date(PERIOD_START),
	paidAt: null,
	attemptCount: 0,
	...overrides
});

/**
 * Builds the billing service over one in-memory table.
 *
 * @param rows The cycles the fixture starts with.
 * @param options.uniqueViolationOnInsert Whether the insert loses a race against another worker.
 */
function billingFixture(rows: Row[] = [], options: { uniqueViolationOnInsert?: boolean } = {}) {
	const table = rows.map((row) => ({ ...row }));
	let raced = false;
	// A competing worker's row is committed *before* this writer's insert reaches the database, which is
	// what a lost race actually looks like from the loser's side.
	const store = repository(table, {
		onSave: (entity) => {
			if (!options.uniqueViolationOnInsert || raced) {
				return;
			}

			raced = true;
			table.push(
				billingRow('billing-of-the-winner', {
					periodStart: new Date(entity.periodStart),
					periodEnd: new Date(entity.periodEnd),
					amount: '120.000000'
				})
			);

			const error = new Error('duplicate key value violates unique constraint "UQ_subscription_billing_period"');

			(error as Row).code = '23505';

			throw error;
		}
	});
	const service = new SubscriptionBillingService(store as never, {} as never);

	return {
		service,
		table,
		billing: (id: string) => table.find((row) => row.id === id)
	};
}

describe('SubscriptionBillingService — opening a cycle (doc 05 §15.4, doc 11 §10.5)', () => {
	beforeEach(() => {
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(TENANT);
		jest.spyOn(RequestContext, 'currentOrganizationId').mockReturnValue(ORG);
	});

	afterEach(() => jest.restoreAllMocks());

	it('opens the cycle in PENDING before any work starts, with the documented defaults', async () => {
		// "One `subscription_billing` row per subscription per period, in `PENDING`, **before** any
		// billing work starts, so a crash cannot silently skip a period" (doc 11 §10.5).
		const fixture = billingFixture();

		const billing = await fixture.service.createPending({
			subscriptionId: SUBSCRIPTION,
			periodStart: PERIOD_START,
			periodEnd: PERIOD_END,
			amount: '120',
			currency: 'USD'
		});

		expect(billing).toMatchObject({
			subscriptionId: SUBSCRIPTION,
			status: SubscriptionBillingStatus.PENDING,
			amount: '120.000000',
			currency: 'USD',
			dueAt: PERIOD_START,
			attemptCount: 0,
			tenantId: TENANT,
			organizationId: ORG
		});
		// A row that was opened and never settled carries no payment instant: `paidAt` is non-null exactly
		// when the cycle is `PAID`, and the column's default is null.
		expect(billing.paidAt ?? null).toBeNull();
		expect(billing.periodStart).toEqual(PERIOD_START);
		expect(billing.periodEnd).toEqual(PERIOD_END);
	});

	it('refuses a period that does not end after it starts, and one that is not a period at all', async () => {
		// The table's own check constraint is `periodStart < periodEnd`; a zero-length period is a cycle
		// that bills an instant, and a reversed one is a cycle that ends before it begins.
		const fixture = billingFixture();

		for (const [start, end] of [
			[PERIOD_START, PERIOD_START],
			[PERIOD_END, PERIOD_START]
		] as Array<[Date, Date]>) {
			await expect(
				fixture.service.createPending({
					subscriptionId: SUBSCRIPTION,
					periodStart: start,
					periodEnd: end,
					amount: '1',
					currency: 'USD'
				})
			).rejects.toThrow(/SUBSCRIPTION_BILLING_PERIOD_INVALID/);
		}

		await expect(
			fixture.service.createPending({
				subscriptionId: SUBSCRIPTION,
				periodStart: '2026-03-01' as never,
				periodEnd: PERIOD_END,
				amount: '1',
				currency: 'USD'
			})
		).rejects.toThrow(/SUBSCRIPTION_BILLING_PERIOD_INVALID/);
		expect(fixture.table).toEqual([]);
	});

	it('refuses a negative amount, at the currency’s scale', async () => {
		// `amount >= 0` is the column's invariant, and the check is made on what the currency will store:
		// minus half a cent in a currency with no minor unit is nothing at all.
		const fixture = billingFixture();

		await expect(
			fixture.service.createPending({
				subscriptionId: SUBSCRIPTION,
				periodStart: PERIOD_START,
				periodEnd: PERIOD_END,
				amount: '-1',
				currency: 'USD'
			})
		).rejects.toThrow(/SUBSCRIPTION_BILLING_AMOUNT_INVALID/);

		await expect(
			fixture.service.createPending({
				subscriptionId: SUBSCRIPTION,
				periodStart: PERIOD_START,
				periodEnd: PERIOD_END,
				amount: '-0.4',
				currency: 'JPY'
			})
		).resolves.toMatchObject({ amount: '0.000000' });
	});

	it('writes the amount at the currency’s scale, half-up', async () => {
		const fixture = billingFixture();

		const usd = await fixture.service.createPending({
			subscriptionId: SUBSCRIPTION,
			periodStart: PERIOD_START,
			periodEnd: PERIOD_END,
			amount: '10.005',
			currency: 'USD'
		});
		const jpy = await fixture.service.createPending({
			subscriptionId: OTHER_SUBSCRIPTION,
			periodStart: PERIOD_START,
			periodEnd: PERIOD_END,
			amount: '100.5',
			currency: 'JPY'
		});

		expect(usd.amount).toBe('10.010000');
		expect(jpy.amount).toBe('101.000000');
	});

	it('answers the cycle that already exists for the period rather than opening a second one', async () => {
		// The whole point of the unique `(subscriptionId, periodStart)` key: a retried pass — or a manual
		// run racing the scheduled one — finds the period it was going to bill and does nothing further.
		const fixture = billingFixture();

		const first = await fixture.service.createPending({
			subscriptionId: SUBSCRIPTION,
			periodStart: PERIOD_START,
			periodEnd: PERIOD_END,
			amount: '120',
			currency: 'USD'
		});
		const second = await fixture.service.createPending({
			subscriptionId: SUBSCRIPTION,
			periodStart: PERIOD_START,
			periodEnd: PERIOD_END,
			amount: '999',
			currency: 'USD'
		});

		expect(second.id).toBe(first.id);
		// And the amount the row already carries is left alone: a second attempt is not a re-pricing.
		expect(second.amount).toBe('120.000000');
		expect(fixture.table).toHaveLength(1);
	});

	it('answers the winner’s row when the insert lost a race', async () => {
		// Two workers reached the same period at the same instant. The loser reads the winner's row and
		// does nothing further, which is what keeps one period to one charge — and it is not handed the
		// driver error, which would abandon the cycle it was trying to bill.
		const fixture = billingFixture([], { uniqueViolationOnInsert: true });

		const billing = await fixture.service.createPending({
			subscriptionId: SUBSCRIPTION,
			periodStart: PERIOD_START,
			periodEnd: PERIOD_END,
			amount: '120',
			currency: 'USD'
		});

		expect(billing).toMatchObject({ id: 'billing-of-the-winner', amount: '120.000000' });
		expect(fixture.table).toHaveLength(1);
	});

	it('tells two periods of one subscription apart, and two subscriptions’ periods apart', async () => {
		// Control for the identity above: the key is the pair, so neither a later period nor another
		// subscription's cycle is mistaken for the one that already exists.
		const fixture = billingFixture();

		await fixture.service.createPending({
			subscriptionId: SUBSCRIPTION,
			periodStart: PERIOD_START,
			periodEnd: PERIOD_END,
			amount: '120',
			currency: 'USD'
		});
		await fixture.service.createPending({
			subscriptionId: SUBSCRIPTION,
			periodStart: PERIOD_END,
			periodEnd: new Date('2026-05-01T00:00:00.000Z'),
			amount: '120',
			currency: 'USD'
		});
		await fixture.service.createPending({
			subscriptionId: OTHER_SUBSCRIPTION,
			periodStart: PERIOD_START,
			periodEnd: PERIOD_END,
			amount: '120',
			currency: 'USD'
		});

		expect(fixture.table).toHaveLength(3);
	});
});

describe('SubscriptionBillingService — the attempt history on the row (doc 11 §10.5, §10.6)', () => {
	beforeEach(() => {
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(TENANT);
		jest.spyOn(RequestContext, 'currentOrganizationId').mockReturnValue(ORG);
	});

	afterEach(() => jest.restoreAllMocks());

	it('records that the cycle produced an order', async () => {
		const fixture = billingFixture([billingRow('billing-1', { lastError: 'a previous decline' })]);

		const invoiced = await fixture.service.markInvoiced('billing-1', 'order-1');

		expect(invoiced).toMatchObject({
			status: SubscriptionBillingStatus.INVOICED,
			orderId: 'order-1',
			amount: '120.000000',
			lastError: null
		});
	});

	it('records an amount that differs from the one the cycle was opened with', async () => {
		const fixture = billingFixture([billingRow('billing-1')]);

		const invoiced = await fixture.service.markInvoiced('billing-1', 'order-1', '118.8');

		expect(invoiced.amount).toBe('118.800000');
	});

	it('makes paidAt non-null exactly when the cycle is PAID', async () => {
		// Doc 05 §15.4: "`paidAt` is non-null exactly when `status = 'PAID'`". Every write that moves the
		// status moves the timestamp with it, so the two can never disagree.
		const fixture = billingFixture([billingRow('billing-1')]);

		const paid = await fixture.service.markPaid('billing-1', { orderId: 'order-1', attemptCount: 1 });

		expect(paid).toMatchObject({ status: SubscriptionBillingStatus.PAID, orderId: 'order-1', nextRetryAt: null });
		expect(paid.paidAt).toBeInstanceOf(Date);

		const failed = await fixture.service.markFailed('billing-1', { attemptCount: 2, error: 'declined' });

		expect(failed).toMatchObject({ status: SubscriptionBillingStatus.FAILED, paidAt: null });
	});

	it('keeps the attempt count and the order a paid cycle already carried when none is stated', async () => {
		const fixture = billingFixture([billingRow('billing-1', { attemptCount: 3, orderId: 'order-1' })]);

		const paid = await fixture.service.markPaid('billing-1');

		expect(paid).toMatchObject({ attemptCount: 3, orderId: 'order-1' });
	});

	it('records a failed attempt with the instant the next one is owed', async () => {
		const fixture = billingFixture([billingRow('billing-1')]);
		const retryAt = new Date('2026-04-02T00:00:00.000Z');

		const failed = await fixture.service.markFailed('billing-1', {
			attemptCount: 1,
			error: 'SUBSCRIPTION_CHARGE_FAILED: the instrument was declined',
			nextRetryAt: retryAt
		});

		expect(failed).toMatchObject({
			status: SubscriptionBillingStatus.FAILED,
			attemptCount: 1,
			nextRetryAt: retryAt,
			paidAt: null
		});
		expect(failed.lastError).toMatch(/the instrument was declined/);
	});

	it('clears the retry instant when the schedule is exhausted', async () => {
		// A null `nextRetryAt` is what takes the cycle out of the due-retry scan, which is how "no further
		// automatic attempt is owed" is expressed.
		const fixture = billingFixture([
			billingRow('billing-1', { attemptCount: 4, nextRetryAt: new Date('2026-03-08T00:00:00.000Z') })
		]);

		const failed = await fixture.service.markFailed('billing-1', { attemptCount: 5, error: 'declined again', nextRetryAt: null });

		expect(failed).toMatchObject({ attemptCount: 5, nextRetryAt: null });
	});

	it('records why a cycle was deliberately not charged, keeping what the row already carried', async () => {
		// `WAIVED` is deliberately distinct from `PAID`: reporting that treats them alike overstates
		// revenue, so the reason is kept on the row.
		const fixture = billingFixture([
			billingRow('billing-1', { attemptCount: 1, paidAt: new Date(), metadata: { gross: '120.000000' } })
		]);

		const waived = await fixture.service.markWaived('billing-1', { reason: 'goodwill', note: 'support credit' });

		expect(waived).toMatchObject({
			status: SubscriptionBillingStatus.WAIVED,
			paidAt: null,
			nextRetryAt: null,
			metadata: { gross: '120.000000', waivedReason: 'goodwill', waivedNote: 'support credit' }
		});
	});

	it('refuses to refund a cycle that was never paid', async () => {
		const fixture = billingFixture([
			billingRow('pending', { status: SubscriptionBillingStatus.PENDING }),
			billingRow('invoiced', { status: SubscriptionBillingStatus.INVOICED })
		]);

		for (const id of ['pending', 'invoiced']) {
			await expect(fixture.service.markRefunded(id, 'customer asked')).rejects.toThrow(
				/only a paid cycle has money to give back/
			);
			expect(fixture.billing(id)?.status).not.toBe(SubscriptionBillingStatus.REFUNDED);
		}
	});

	it('refunds a cycle once when two refunds read it paid', async () => {
		const fixture = billingFixture([
			billingRow('billing-1', { status: SubscriptionBillingStatus.PAID, paidAt: new Date() })
		]);
		const readPaid = { ...fixture.billing('billing-1') };

		await fixture.service.markRefunded('billing-1', 'first');
		jest.spyOn(fixture.service, 'findOneScoped').mockResolvedValueOnce(readPaid as never);

		await expect(fixture.service.markRefunded('billing-1', 'second')).rejects.toThrow(
			/only a paid cycle has money to give back/
		);
		expect(fixture.billing('billing-1')?.metadata).toMatchObject({ refundNote: 'first' });
	});

	it('records that a paid cycle was refunded, and keeps the note', async () => {
		const fixture = billingFixture([
			billingRow('billing-1', { status: SubscriptionBillingStatus.PAID, paidAt: new Date() })
		]);

		const refunded = await fixture.service.markRefunded('billing-1', 'service never delivered');

		expect(refunded).toMatchObject({ status: SubscriptionBillingStatus.REFUNDED });
		expect(refunded.metadata).toMatchObject({ refundNote: 'service never delivered' });
	});

	it('refuses a cycle of another organization, and one that does not exist', async () => {
		const fixture = billingFixture([billingRow('theirs', { organizationId: OTHER_ORG })]);

		await expect(fixture.service.markPaid('theirs')).rejects.toBeInstanceOf(NotFoundException);
		await expect(fixture.service.markInvoiced('theirs', 'order-1')).rejects.toBeInstanceOf(NotFoundException);
		await expect(fixture.service.markFailed('theirs', { attemptCount: 1, error: 'x' })).rejects.toBeInstanceOf(
			NotFoundException
		);
		await expect(fixture.service.markWaived('theirs')).rejects.toBeInstanceOf(NotFoundException);
		await expect(fixture.service.markRefunded('theirs')).rejects.toBeInstanceOf(NotFoundException);
		await expect(fixture.service.findOneScoped('no-such-cycle')).rejects.toBeInstanceOf(NotFoundException);
	});
});

/**
 * R4-08 and R4-17: the correction route and the settling actions.
 *
 * `PUT /subscription-billings/:id` and `updateSubscriptionBilling` say "corrects a cycle that has not been charged",
 * but wrote `status`, `paidAt`, `attemptCount` and `orderId` verbatim (`{status:"PAID"}` marked a cycle paid with no
 * order) and rewrote the amount of a `PAID` cycle. `pay` turned a `REFUNDED` or `WAIVED` cycle back into `PAID`, and
 * `waive` turned a `PAID` one into `WAIVED`, erasing the revenue it recorded.
 */
describe('SubscriptionBillingService — a correction moves an uncharged cycle’s amount, due date and metadata only', () => {
	beforeEach(() => {
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(TENANT);
		jest.spyOn(RequestContext, 'currentOrganizationId').mockReturnValue(ORG);
	});

	afterEach(() => jest.restoreAllMocks());

	it.each([
		['status', SubscriptionBillingStatus.PAID],
		['paidAt', new Date('2026-03-02T00:00:00.000Z')],
		['attemptCount', 3],
		['orderId', 'order-9'],
		['periodStart', new Date('2025-01-01T00:00:00.000Z')]
	])('refuses to write %s, and leaves the cycle as it was', async (member, value) => {
		const fixture = billingFixture([billingRow('billing-1')]);
		const before = { ...fixture.billing('billing-1') };

		await expect(fixture.service.update('billing-1', { [member]: value })).rejects.toMatchObject({
			response: { code: 'SUBSCRIPTION_BILLING_FIELD_NOT_WRITABLE', details: { fields: [member] } }
		});
		expect(fixture.billing('billing-1')).toEqual(before);
	});

	it('refuses any correction of a cycle that records money billed', async () => {
		const fixture = billingFixture([
			billingRow('paid', { status: SubscriptionBillingStatus.PAID, paidAt: new Date(), orderId: 'order-1' }),
			billingRow('attempted', { attemptCount: 1 })
		]);

		for (const id of ['paid', 'attempted']) {
			await expect(fixture.service.update(id, { amount: '0' })).rejects.toMatchObject({
				response: { code: 'SUBSCRIPTION_BILLING_SETTLED' }
			});
		}
		expect(fixture.billing('paid')?.amount).toBe('120.000000');
	});

	it('corrects the amount, the due date and the metadata of an uncharged cycle, restated members accepted', async () => {
		const fixture = billingFixture([billingRow('billing-1')]);
		const dueAt = new Date('2026-03-05T00:00:00.000Z');

		await fixture.service.update('billing-1', {
			amount: '99.5',
			dueAt,
			metadata: { note: 'agreed discount' },
			status: SubscriptionBillingStatus.PENDING
		});

		expect(fixture.billing('billing-1')).toMatchObject({
			amount: '99.500000',
			dueAt,
			metadata: { note: 'agreed discount' },
			status: SubscriptionBillingStatus.PENDING
		});
	});

	it('answers a cycle that is already paid as settled, without writing it again', async () => {
		const paidAt = new Date('2026-03-02T00:00:00.000Z');
		const fixture = billingFixture([billingRow('billing-1', { status: SubscriptionBillingStatus.PAID, paidAt, orderId: 'order-1' })]);

		const paid = await fixture.service.markPaid('billing-1', { paidAt: new Date(), orderId: 'order-2' });

		expect(paid).toMatchObject({ status: SubscriptionBillingStatus.PAID, paidAt, orderId: 'order-1' });
	});

	it.each([SubscriptionBillingStatus.REFUNDED, SubscriptionBillingStatus.WAIVED])(
		'refuses to pay a %s cycle',
		async (status) => {
			const fixture = billingFixture([billingRow('billing-1', { status, paidAt: null })]);

			await expect(fixture.service.markPaid('billing-1')).rejects.toMatchObject({
				response: { code: 'SUBSCRIPTION_BILLING_TRANSITION_INVALID', details: { status } }
			});
			expect(fixture.billing('billing-1')?.status).toBe(status);
		}
	);

	it.each([SubscriptionBillingStatus.PAID, SubscriptionBillingStatus.REFUNDED, SubscriptionBillingStatus.INVOICED])(
		'refuses to waive a %s cycle',
		async (status) => {
			const fixture = billingFixture([billingRow('billing-1', { status })]);

			await expect(fixture.service.markWaived('billing-1', { reason: 'goodwill' })).rejects.toMatchObject({
				response: { code: 'SUBSCRIPTION_BILLING_TRANSITION_INVALID', details: { status } }
			});
			expect(fixture.billing('billing-1')?.status).toBe(status);
		}
	);

	it('decides the write on the cycle as the statement finds it, not as an earlier read saw it (Greptile)', async () => {
		// A charge lands between the correction's read and its write, and a waiver races a payment: the read says
		// PENDING while the row is already PAID. The conditional statement matches nothing and the caller is refused.
		const fixture = billingFixture([
			billingRow('billing-1', { status: SubscriptionBillingStatus.PAID, paidAt: new Date(), orderId: 'order-1' })
		]);
		const stale = { ...fixture.billing('billing-1'), status: SubscriptionBillingStatus.PENDING, paidAt: null, orderId: null };

		jest.spyOn(fixture.service, 'findOneScoped').mockResolvedValueOnce(stale as never);
		await expect(fixture.service.update('billing-1', { amount: '0' })).rejects.toMatchObject({
			response: { code: 'SUBSCRIPTION_BILLING_SETTLED', details: { status: SubscriptionBillingStatus.PAID } }
		});

		jest.spyOn(fixture.service, 'findOneScoped').mockResolvedValueOnce(stale as never);
		await expect(fixture.service.markWaived('billing-1', { reason: 'goodwill' })).rejects.toMatchObject({
			response: { code: 'SUBSCRIPTION_BILLING_TRANSITION_INVALID', details: { status: SubscriptionBillingStatus.PAID } }
		});

		expect(fixture.billing('billing-1')).toMatchObject({ status: SubscriptionBillingStatus.PAID, amount: '120.000000' });
		expect(fixture.billing('billing-1')?.paidAt).toBeInstanceOf(Date);
	});

	it('writes back none of the restated members it checked', async () => {
		const fixture = billingFixture([billingRow('billing-1')]);
		const update = jest.spyOn((fixture.service as any).typeOrmSubscriptionBillingRepository, 'update');

		await fixture.service.update('billing-1', { amount: '99', status: SubscriptionBillingStatus.PENDING, attemptCount: 0 });

		// The correction's own write, which also ends the fence it held against the billing run for that write.
		expect(update).toHaveBeenLastCalledWith(expect.anything(), {
			amount: '99.000000',
			chargeClaimToken: null,
			chargeClaimedAt: null
		});
	});

	it('pays a cycle that is due, invoiced or retrying, and waives one that is due or retrying', async () => {
		const fixture = billingFixture([
			billingRow('due'),
			billingRow('invoiced', { status: SubscriptionBillingStatus.INVOICED }),
			billingRow('failed', { status: SubscriptionBillingStatus.FAILED }),
			billingRow('waive-due'),
			billingRow('waive-failed', { status: SubscriptionBillingStatus.FAILED })
		]);

		for (const id of ['due', 'invoiced', 'failed']) {
			expect((await fixture.service.markPaid(id)).status).toBe(SubscriptionBillingStatus.PAID);
		}
		for (const id of ['waive-due', 'waive-failed']) {
			expect((await fixture.service.markWaived(id, { reason: 'goodwill' })).status).toBe(
				SubscriptionBillingStatus.WAIVED
			);
		}
	});
});

describe('SubscriptionBillingService — the reads a pass is built from (doc 11 §10.6)', () => {
	beforeEach(() => {
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(TENANT);
		jest.spyOn(RequestContext, 'currentOrganizationId').mockReturnValue(ORG);
	});

	afterEach(() => jest.restoreAllMocks());

	it('reads a subscription’s cycles newest period first, inside the caller’s organization', async () => {
		const fixture = billingFixture([
			billingRow('older', { periodStart: new Date('2026-01-01T00:00:00.000Z') }),
			billingRow('newer', { periodStart: new Date('2026-03-01T00:00:00.000Z') }),
			billingRow('another-subscription', { subscriptionId: OTHER_SUBSCRIPTION }),
			billingRow('theirs', { organizationId: OTHER_ORG })
		]);

		expect((await fixture.service.findForSubscription(SUBSCRIPTION)).map((row) => row.id)).toEqual([
			'newer',
			'older'
		]);
	});

	it('reads a cycle by its period, and answers nothing for a period never billed', async () => {
		const fixture = billingFixture([billingRow('billing-1')]);

		expect(await fixture.service.findByPeriod(SUBSCRIPTION, PERIOD_START)).toMatchObject({ id: 'billing-1' });
		expect(await fixture.service.findByPeriod(SUBSCRIPTION, new Date('2026-05-01T00:00:00.000Z'))).toBeNull();
		// The same period of another subscription is another cycle.
		expect(await fixture.service.findByPeriod(OTHER_SUBSCRIPTION, PERIOD_START)).toBeNull();
	});

	it('reads only the failed cycles whose retry has come due, oldest first', async () => {
		const now = new Date('2026-03-10T00:00:00.000Z');
		const fixture = billingFixture([
			billingRow('due-later', {
				status: SubscriptionBillingStatus.FAILED,
				nextRetryAt: new Date('2026-03-11T00:00:00.000Z')
			}),
			billingRow('due-now', {
				status: SubscriptionBillingStatus.FAILED,
				nextRetryAt: new Date('2026-03-10T00:00:00.000Z')
			}),
			billingRow('due-earlier', {
				status: SubscriptionBillingStatus.FAILED,
				nextRetryAt: new Date('2026-03-09T00:00:00.000Z')
			}),
			// A cycle that is still in progress or that has settled is not a candidate for another charge,
			// which is what makes the scan an index seek.
			billingRow('pending', { status: SubscriptionBillingStatus.PENDING }),
			billingRow('paid', { status: SubscriptionBillingStatus.PAID, nextRetryAt: now })
		]);

		expect((await fixture.service.findDueRetries(now)).map((row) => row.id)).toEqual(['due-earlier', 'due-now']);
		// The boundary itself is due: `nextRetryAt <= now`.
		expect((await fixture.service.findDueRetries(now, 1)).map((row) => row.id)).toEqual(['due-earlier']);
	});

	it('takes at least one cycle however the caller states the limit', async () => {
		// A pass that took zero cycles would report a successful run forever while billing nobody.
		const now = new Date('2026-03-10T00:00:00.000Z');
		const fixture = billingFixture([
			billingRow('due-1', { status: SubscriptionBillingStatus.FAILED, nextRetryAt: new Date('2026-03-09T00:00:00.000Z') }),
			billingRow('due-2', { status: SubscriptionBillingStatus.FAILED, nextRetryAt: new Date('2026-03-09T00:00:00.000Z') })
		]);

		expect(await fixture.service.findDueRetries(now, 0)).toHaveLength(1);
		expect(await fixture.service.findDueRetries(now, -5)).toHaveLength(1);
		expect(await fixture.service.findDueRetries(now, 1.9)).toHaveLength(1);
		expect(await fixture.service.findDueRetries(now, 2)).toHaveLength(2);
	});

	it('records the run that billed a cycle on that cycle alone, and on no cycle of another organization', async () => {
		const run = '00000000-0000-4000-8000-000000000901';
		const fixture = billingFixture([
			billingRow('billing-1', { status: SubscriptionBillingStatus.PAID, amount: '120.000000' }),
			billingRow('billing-2'),
			billingRow('theirs', { organizationId: OTHER_ORG })
		]);

		expect(await fixture.service.recordRunOf('billing-1', run)).toBe(true);
		expect(fixture.billing('billing-1')).toMatchObject({
			operationId: run,
			status: SubscriptionBillingStatus.PAID,
			amount: '120.000000'
		});
		expect(fixture.billing('billing-2')?.operationId).toBeUndefined();

		expect(await fixture.service.recordRunOf('theirs', run)).toBe(false);
		expect(fixture.billing('theirs')?.operationId).toBeUndefined();
	});
});

describe('SubscriptionBillingService — a cycle that is not the caller’s is not a cycle', () => {
	beforeEach(() => {
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(TENANT);
		jest.spyOn(RequestContext, 'currentOrganizationId').mockReturnValue(ORG);
	});

	afterEach(() => jest.restoreAllMocks());

	it('writes a cycle in the caller’s scope and reads it back only inside that scope', async () => {
		// The scope a cycle is written with is the scope it is read with, so a row opened by one tenant is
		// never returned to another.
		const fixture = billingFixture();

		const billing = await fixture.service.createPending({
			subscriptionId: SUBSCRIPTION,
			periodStart: PERIOD_START,
			periodEnd: PERIOD_END,
			amount: '0',
			currency: 'USD'
		});

		expect(billing).toMatchObject({ tenantId: TENANT, organizationId: ORG });
		await expect(fixture.service.findOneScoped(billing.id)).resolves.toMatchObject({ id: billing.id });

		jest.spyOn(RequestContext, 'currentOrganizationId').mockReturnValue(OTHER_ORG);

		await expect(fixture.service.findOneScoped(billing.id)).rejects.toBeInstanceOf(NotFoundException);
		expect(await fixture.service.findByPeriod(SUBSCRIPTION, PERIOD_START)).toBeNull();
	});
});

/**
 * `DELETE /subscription-billings/:id` reached the generic hard delete (handover 2026-09-20 §7.65 item 23 (d)),
 * while doc 13 §11.4 names `subscription_billing` in its "soft delete only; no hard delete through the API" row.
 * The route is unchanged; the service refuses to destroy a cycle that records money billed and still removes a
 * schedule entry nothing has billed.
 */
describe('SubscriptionBillingService — a cycle that records money billed is not hard-deleted (doc 13 §11.4)', () => {
	beforeEach(() => {
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(TENANT);
		jest.spyOn(RequestContext, 'currentOrganizationId').mockReturnValue(ORG);
	});

	afterEach(() => jest.restoreAllMocks());

	/** The generic delete the route reached before the guard, called past it, for the control. */
	const genericDelete = (service: SubscriptionBillingService, id: string) =>
		(Object.getPrototypeOf(SubscriptionBillingService.prototype) as { delete: Function }).delete.call(service, id);

	it('control: the generic delete destroyed a paid cycle and its money history with it', async () => {
		const fixture = billingFixture([
			billingRow('billing-paid', { status: SubscriptionBillingStatus.PAID, orderId: 'order-1', paidAt: new Date() })
		]);

		await expect(genericDelete(fixture.service, 'billing-paid')).resolves.toMatchObject({ affected: 1 });
		expect(fixture.billing('billing-paid')).toBeUndefined();
	});

	it.each([
		['an invoiced cycle', { status: SubscriptionBillingStatus.INVOICED, orderId: 'order-1' }],
		['a paid cycle', { status: SubscriptionBillingStatus.PAID, orderId: 'order-1', paidAt: new Date() }],
		['a failed cycle', { status: SubscriptionBillingStatus.FAILED, attemptCount: 2 }],
		['a refunded cycle', { status: SubscriptionBillingStatus.REFUNDED, orderId: 'order-1' }],
		['a waived cycle', { status: SubscriptionBillingStatus.WAIVED }],
		['a pending cycle a charge attempt already reached', { status: SubscriptionBillingStatus.PENDING, attemptCount: 1 }],
		['a pending cycle that already has an order', { status: SubscriptionBillingStatus.PENDING, orderId: 'order-1' }]
	])('refuses to hard-delete %s, and keeps the row', async (_label, overrides) => {
		const fixture = billingFixture([billingRow('billing-1', overrides)]);

		await expect(fixture.service.delete('billing-1')).rejects.toMatchObject({
			status: 409,
			response: {
				code: 'SUBSCRIPTION_BILLING_NOT_DELETABLE',
				details: { subscriptionBillingId: 'billing-1', status: overrides.status }
			}
		});
		expect(fixture.billing('billing-1')).toBeDefined();
	});

	it('still removes a pending cycle nothing has billed, which is a schedule entry rather than history', async () => {
		const fixture = billingFixture([billingRow('billing-pending')]);

		await expect(fixture.service.delete('billing-pending')).resolves.toMatchObject({ affected: 1 });
		expect(fixture.billing('billing-pending')).toBeUndefined();
	});

	it('leaves the soft delete free to retire a billed cycle, keeping its row as history', async () => {
		const fixture = billingFixture([
			billingRow('billing-paid', { status: SubscriptionBillingStatus.PAID, orderId: 'order-1', paidAt: new Date() })
		]);

		await fixture.service.softDelete('billing-paid' as never);

		expect(fixture.billing('billing-paid')).toMatchObject({ deletedAt: expect.any(Date), status: SubscriptionBillingStatus.PAID });
	});

	it('answers a cycle of another organization exactly as before: the guard does not read it, the base class decides', async () => {
		const fixture = billingFixture([
			billingRow('billing-elsewhere', { organizationId: OTHER_ORG, status: SubscriptionBillingStatus.PAID })
		]);

		// No refusal names a row the caller cannot read; the call reaches the base class as it always did.
		await expect(fixture.service.delete('billing-elsewhere')).resolves.toBeDefined();
	});
});

/**
 * The charge claim: a billing pass fences the cycle it is charging, and an operator's settling write waits for it.
 *
 * A pass calls the order path to charge a cycle, and an operator could pay or waive the same cycle while that call was
 * in flight; the run only noticed after the money was taken (CodeRabbit on ever-co/ever-gauzy#11565). The pass now
 * claims the cycle in one conditional statement before it calls the order path, the write that records the attempt
 * ends the claim, and a claim older than its window is stale and recovered by the next pass.
 */
describe('SubscriptionBillingService — a charge in flight fences the cycle (charge claim)', () => {
	beforeEach(() => {
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(TENANT);
		jest.spyOn(RequestContext, 'currentOrganizationId').mockReturnValue(ORG);
	});

	afterEach(() => jest.restoreAllMocks());

	/** A claim another pass took the given time ago. */
	const claimedAgo = (ms: number, token = 'another-pass'): Row => ({
		chargeClaimToken: token,
		chargeClaimedAt: new Date(Date.now() - ms)
	});
	const live = () => claimedAgo(1000);
	const stale = () => claimedAgo(chargeClaimWindowMs() + 1000, 'a-pass-that-died');
	const inFlight = { status: 409, response: { code: 'SUBSCRIPTION_BILLING_CHARGE_IN_FLIGHT' } };
	/** A second cycle of the same subscription, one period later. */
	const nextPeriod = (id: string, overrides: Row = {}) =>
		billingRow(id, {
			periodStart: new Date(PERIOD_END),
			periodEnd: new Date('2026-05-01T00:00:00.000Z'),
			...overrides
		});

	it('lasts two of the order path’s fences, which is what a recovering pass relies on', () => {
		// `IdempotencyService.DEFAULT_STALE_LOCK_MS` is two minutes: the order path fences one attempt's key that long.
		expect(chargeClaimWindowMs()).toBe(4 * 60 * 1000);
	});

	it.each([SubscriptionBillingStatus.PENDING, SubscriptionBillingStatus.FAILED])(
		'claims a %s cycle for one pass, writing a token and the instant, and refuses a second pass while it is live',
		async (status) => {
			const fixture = billingFixture([billingRow('billing-1', { status })]);

			const first = await fixture.service.claimCharge('billing-1');
			const second = await fixture.service.claimCharge('billing-1');

			expect(first.token).toEqual(expect.any(String));
			expect(fixture.billing('billing-1')).toMatchObject({
				chargeClaimToken: first.token,
				chargeClaimedAt: expect.any(Date)
			});
			expect(second.token).toBeNull();
			expect(second.billing.chargeClaimToken).toBe(first.token);
		}
	);

	it.each([
		SubscriptionBillingStatus.INVOICED,
		SubscriptionBillingStatus.PAID,
		SubscriptionBillingStatus.WAIVED,
		SubscriptionBillingStatus.REFUNDED
	])('does not claim a %s cycle: its outcome is recorded, and a pass replays it', async (status) => {
		const fixture = billingFixture([billingRow('billing-1', { status })]);

		const claim = await fixture.service.claimCharge('billing-1');

		expect(claim.token).toBeNull();
		expect(fixture.billing('billing-1')?.chargeClaimToken ?? null).toBeNull();
	});

	it('refuses an operator’s payment of a cycle a pass is charging, and leaves the cycle to the pass', async () => {
		const fixture = billingFixture([billingRow('billing-1', live())]);

		await expect(fixture.service.markPaid('billing-1')).rejects.toMatchObject(inFlight);
		expect(fixture.billing('billing-1')).toMatchObject({
			status: SubscriptionBillingStatus.PENDING,
			paidAt: null,
			chargeClaimToken: 'another-pass'
		});
	});

	it('refuses an operator’s waiver of a cycle a pass is charging', async () => {
		const fixture = billingFixture([billingRow('billing-1', { status: SubscriptionBillingStatus.FAILED, ...live() })]);

		await expect(fixture.service.markWaived('billing-1', { reason: 'goodwill' })).rejects.toMatchObject(inFlight);
		expect(fixture.billing('billing-1')).toMatchObject({
			status: SubscriptionBillingStatus.FAILED,
			chargeClaimToken: 'another-pass'
		});
	});

	it.each([
		['paid', (service: SubscriptionBillingService) => service.markPaid('billing-1')],
		['waived', (service: SubscriptionBillingService) => service.markWaived('billing-1', { reason: 'goodwill' })]
	])(
		'refuses the operator’s %s write when a pass claims the cycle between the operator’s read and its statement',
		async (_action, settle) => {
			const fixture = billingFixture([billingRow('billing-1')]);
			const store = fixture.service.typeOrmSubscriptionBillingRepository as unknown as Row;
			const update = store.update;

			// The pass's claim commits after the operator read the cycle unclaimed and before the operator's write runs.
			store.update = async (criteria: Row, partial: Row) => {
				store.update = update;
				Object.assign(fixture.billing('billing-1')!, live());

				return update(criteria, partial);
			};

			await expect(settle(fixture.service)).rejects.toMatchObject(inFlight);
			expect(fixture.billing('billing-1')).toMatchObject({
				status: SubscriptionBillingStatus.PENDING,
				chargeClaimToken: 'another-pass'
			});
		}
	);

	it('refuses a waiver when the cycle is restated between the waiver’s read and its write, keeping the restatement', async () => {
		const fixture = billingFixture([
			billingRow('billing-1', { status: SubscriptionBillingStatus.FAILED, metadata: { gross: '120.000000', discount: '0.000000' } })
		]);
		const store = fixture.service.typeOrmSubscriptionBillingRepository as unknown as Row;
		const update = store.update;

		// A restatement commits after the waiver read the cycle and before the waiver's write runs.
		store.update = async (criteria: Row, partial: Row) => {
			store.update = update;
			Object.assign(fixture.billing('billing-1')!, {
				amount: '99.000000',
				metadata: { gross: '110.000000', discount: '11.000000' }
			});

			return update(criteria, partial);
		};

		await expect(fixture.service.markWaived('billing-1', { reason: 'goodwill' })).rejects.toMatchObject({
			status: 409,
			response: { code: 'SUBSCRIPTION_BILLING_CYCLE_RESTATED' }
		});
		expect(fixture.billing('billing-1')).toMatchObject({
			status: SubscriptionBillingStatus.FAILED,
			amount: '99.000000',
			metadata: { gross: '110.000000', discount: '11.000000' }
		});
		expect(fixture.billing('billing-1')?.metadata?.waivedReason).toBeUndefined();
	});

	it('restates or reprices a cycle only under the claim of the pass that names it, or when no pass is charging it', async () => {
		const fixture = billingFixture([billingRow('billing-1', { status: SubscriptionBillingStatus.FAILED, ...live() })]);
		// The change's transaction: the double's transactional repository is the same table.
		const manager = { getRepository: () => fixture.service.typeOrmSubscriptionBillingRepository } as never;
		const values = { amount: '99', pricing: { gross: '99.000000', discount: '0.000000' } };
		const pricing = { gross: '98.000000', discount: '0.000000' };

		// No claim named: another pass is charging the cycle.
		await expect(fixture.service.restateUnsettled('billing-1', values, manager)).rejects.toMatchObject(inFlight);
		// A claim that is no longer the writer's.
		await expect(
			fixture.service.restateUnsettled('billing-1', values, manager, 'the-pass-whose-claim-went-stale')
		).rejects.toMatchObject(claimLost);
		await expect(
			fixture.service.repriceUnsettled(fixture.billing('billing-1') as never, '98', pricing, 'the-pass-whose-claim-went-stale')
		).rejects.toMatchObject(claimLost);
		expect(fixture.billing('billing-1')?.amount).toBe('120.000000');

		// The pass that holds the claim restates and reprices it.
		await fixture.service.restateUnsettled('billing-1', values, manager, 'another-pass');
		expect(fixture.billing('billing-1')?.amount).toBe('99.000000');

		await fixture.service.repriceUnsettled(fixture.billing('billing-1') as never, '98', pricing, 'another-pass');
		expect(fixture.billing('billing-1')).toMatchObject({ amount: '98.000000', chargeClaimToken: 'another-pass' });
	});

	it('refuses a repricing whose price is unchanged when the pass no longer holds the claim', async () => {
		const fixture = billingFixture([
			billingRow('billing-1', {
				status: SubscriptionBillingStatus.FAILED,
				metadata: { gross: '120.000000', discount: '0.000000' },
				...live()
			})
		]);

		await expect(
			fixture.service.repriceUnsettled(
				fixture.billing('billing-1') as never,
				'120',
				{ gross: '120.000000', discount: '0.000000' },
				'the-pass-whose-claim-went-stale'
			)
		).rejects.toMatchObject(claimLost);
	});

	it('raises a failed guard read of a retirement rather than retiring the cycle unfenced', async () => {
		const fixture = billingFixture([billingRow('billing-1', live())]);

		jest.spyOn(fixture.service, 'findOneByIdString').mockRejectedValueOnce(new Error('the database went away'));

		await expect(fixture.service.softRemove('billing-1')).rejects.toThrow('the database went away');
		expect(fixture.billing('billing-1')?.deletedAt).toBeUndefined();
	});

	it('fences again when a pass’s claim ends between the fence’s statement and its read', async () => {
		const fixture = billingFixture([billingRow('billing-1', live())]);
		const store = fixture.service.typeOrmSubscriptionBillingRepository as unknown as Row;
		const update = store.update;

		// The first fence statement meets the pass's live claim; the pass then records its outcome and ends the claim
		// before the fence reads the row again.
		store.update = async (criteria: Row, partial: Row) => {
			store.update = update;
			const result = await update(criteria, partial);

			Object.assign(fixture.billing('billing-1')!, { chargeClaimToken: null, chargeClaimedAt: null });

			return result;
		};

		await fixture.service.softRemove('billing-1');

		// The retirement went ahead only once its own fence was taken, and released it.
		expect(fixture.billing('billing-1')).toMatchObject({ deletedAt: expect.any(Date), chargeClaimToken: null });
	});

	it('refuses to correct, delete or reschedule a cycle a pass is charging', async () => {
		const fixture = billingFixture([billingRow('billing-1', live())]);

		await expect(fixture.service.update('billing-1', { amount: '99' })).rejects.toMatchObject(inFlight);
		await expect(fixture.service.delete('billing-1')).rejects.toMatchObject(inFlight);

		const kept = await fixture.service.reschedulePending('billing-1', {
			start: new Date('2026-05-01T00:00:00.000Z'),
			end: new Date('2026-06-01T00:00:00.000Z')
		});

		expect(kept.periodStart).toEqual(PERIOD_START);
		expect(fixture.billing('billing-1')).toMatchObject({ amount: '120.000000', periodStart: PERIOD_START });
	});

	it('records the pass’s own payment under its claim, and ends the claim in the same statement', async () => {
		const fixture = billingFixture([billingRow('billing-1')]);
		const { token } = await fixture.service.claimCharge('billing-1');

		const paid = await fixture.service.markPaid('billing-1', { orderId: 'order-1', attemptCount: 0, chargeClaim: token });

		expect(paid).toMatchObject({
			status: SubscriptionBillingStatus.PAID,
			orderId: 'order-1',
			chargeClaimToken: null,
			chargeClaimedAt: null
		});
	});

	it.each(['paid', 'invoiced', 'failed'])('records the run in the guarded %s outcome', async (outcome) => {
		const fixture = billingFixture([billingRow('billing-1')]);
		const { token } = await fixture.service.claimCharge('billing-1');
		const operationId = 'c270b1bf-3212-4381-9e03-54c99ee3a77c';
		if (outcome === 'paid') {
			await fixture.service.markPaid('billing-1', { orderId: 'order-1', chargeClaim: token, operationId });
		} else if (outcome === 'invoiced') {
			await fixture.service.markInvoiced('billing-1', 'order-1', undefined, undefined, token, undefined, operationId);
		} else {
			await fixture.service.markFailed('billing-1', { attemptCount: 1, error: 'declined', chargeClaim: token, operationId });
		}

		expect(await fixture.service.findOneScoped('billing-1')).toMatchObject({ operationId, chargeClaimToken: null });
	});

	it('ends the claim when the pass records an invoice', async () => {
		const fixture = billingFixture([billingRow('billing-1')]);

		await fixture.service.claimCharge('billing-1');

		const invoiced = await fixture.service.markInvoiced('billing-1', 'order-1');

		expect(invoiced).toMatchObject({
			status: SubscriptionBillingStatus.INVOICED,
			chargeClaimToken: null,
			chargeClaimedAt: null
		});
	});

	it('records the pass’s failed attempt only while the claim is still the pass’s, and ends it', async () => {
		const fixture = billingFixture([billingRow('billing-1')]);
		const { token } = await fixture.service.claimCharge('billing-1');

		const failed = await fixture.service.markFailed('billing-1', { attemptCount: 1, error: 'declined', chargeClaim: token });

		expect(failed).toMatchObject({ status: SubscriptionBillingStatus.FAILED, attemptCount: 1, chargeClaimToken: null });
	});

	it('records nothing for an attempt whose claim another pass recovered, and leaves that pass’s claim in place', async () => {
		const fixture = billingFixture([billingRow('billing-1', live())]);

		const failed = await fixture.service.markFailed('billing-1', {
			attemptCount: 1,
			error: 'declined',
			chargeClaim: 'the-pass-whose-claim-went-stale'
		});

		expect(failed).toBeNull();
		expect(fixture.billing('billing-1')).toMatchObject({
			status: SubscriptionBillingStatus.PENDING,
			attemptCount: 0,
			chargeClaimToken: 'another-pass'
		});
	});

	it('releases only the claim the token names', async () => {
		const fixture = billingFixture([billingRow('billing-1', live())]);

		await expect(fixture.service.releaseChargeClaim('billing-1', 'not-this-pass')).resolves.toBe(false);
		expect(fixture.billing('billing-1')?.chargeClaimToken).toBe('another-pass');

		await expect(fixture.service.releaseChargeClaim('billing-1', 'another-pass')).resolves.toBe(true);
		expect(fixture.billing('billing-1')).toMatchObject({ chargeClaimToken: null, chargeClaimedAt: null });
	});

	it('recovers a stale claim for the next pass, and keeps a claim just inside its window live', async () => {
		const fixture = billingFixture([
			billingRow('stale', stale()),
			nextPeriod('just-live', claimedAgo(chargeClaimWindowMs() - 5000))
		]);

		const recovered = await fixture.service.claimCharge('stale');
		const refused = await fixture.service.claimCharge('just-live');

		expect(recovered.token).toEqual(expect.any(String));
		expect(recovered.token).not.toBe('a-pass-that-died');
		expect(fixture.billing('stale')?.chargeClaimToken).toBe(recovered.token);
		expect(refused.token).toBeNull();
		expect(fixture.billing('just-live')?.chargeClaimToken).toBe('another-pass');
	});

	const claimLost = { status: 409, response: { code: 'SUBSCRIPTION_BILLING_CHARGE_CLAIM_LOST' } };

	it('refuses the payment of a pass whose claim another pass recovered, and leaves that pass’s fence in place', async () => {
		const fixture = billingFixture([billingRow('billing-1', live())]);

		await expect(
			fixture.service.markPaid('billing-1', { orderId: 'order-1', chargeClaim: 'the-pass-whose-claim-went-stale' })
		).rejects.toMatchObject(claimLost);
		expect(fixture.billing('billing-1')).toMatchObject({
			status: SubscriptionBillingStatus.PENDING,
			paidAt: null,
			chargeClaimToken: 'another-pass'
		});
	});

	it('refuses a late pass’s payment of a cycle another pass paid, and keeps the no-op for one an operator paid', async () => {
		const fixture = billingFixture([
			billingRow('paid-by-a-pass', { status: SubscriptionBillingStatus.PAID, paidAt: new Date(), orderId: 'order-1' }),
			nextPeriod('paid-by-an-operator', { status: SubscriptionBillingStatus.PAID, paidAt: new Date() })
		]);

		await expect(
			fixture.service.markPaid('paid-by-a-pass', { orderId: 'order-1', chargeClaim: 'the-pass-whose-claim-went-stale' })
		).rejects.toMatchObject(claimLost);
		// The operator's payment left no order, so the pass whose charge was in flight is not refused: its payment is a
		// no-op on the cycle the operator paid, and its order id is not written over the operator's payment.
		const operatorPaid = await fixture.service.markPaid('paid-by-an-operator', { orderId: 'order-2', chargeClaim: 'a-pass' });

		expect(operatorPaid.status).toBe(SubscriptionBillingStatus.PAID);
		expect(operatorPaid.orderId ?? null).toBeNull();
		// An operator's payment of a cycle a pass already paid stays a no-op.
		await expect(fixture.service.markPaid('paid-by-a-pass')).resolves.toMatchObject({ orderId: 'order-1' });
	});

	it('refuses the invoice of a pass whose claim another pass recovered', async () => {
		const fixture = billingFixture([billingRow('billing-1', live())]);

		await expect(
			fixture.service.markInvoiced('billing-1', 'order-1', undefined, undefined, 'the-pass-whose-claim-went-stale')
		).rejects.toMatchObject(claimLost);
		expect(fixture.billing('billing-1')).toMatchObject({
			status: SubscriptionBillingStatus.PENDING,
			chargeClaimToken: 'another-pass'
		});
	});

	it('refuses a late pass’s invoice of a cycle the recovering pass already recorded', async () => {
		const fixture = billingFixture([
			billingRow('billing-1', { status: SubscriptionBillingStatus.PAID, paidAt: new Date(), orderId: 'order-1' })
		]);

		await expect(
			fixture.service.markInvoiced('billing-1', 'order-1', undefined, undefined, 'the-pass-whose-claim-went-stale')
		).rejects.toMatchObject(claimLost);
		expect(fixture.billing('billing-1')).toMatchObject({ status: SubscriptionBillingStatus.PAID });
	});

	it('fences a cycle of another organization that the base class’s soft removal reaches (a tenant admin’s)', async () => {
		// The caller works in ORG; the base class's own read reaches the tenant's other organization, as it does for a
		// tenant admin, so the fence is written in the cycle's own organization rather than the caller's.
		const fixture = billingFixture([billingRow('theirs', { organizationId: OTHER_ORG, ...live() })]);

		await expect(fixture.service.softRemove('theirs')).rejects.toMatchObject(inFlight);
		expect(fixture.billing('theirs')?.deletedAt).toBeUndefined();
		expect(fixture.billing('theirs')?.chargeClaimToken).toBe('another-pass');
	});

	it('does not write a late invoice over a cycle an operator settled once the pass’s claim went stale', async () => {
		const paidAt = new Date('2026-03-02T00:00:00.000Z');
		const fixture = billingFixture([billingRow('billing-1', { status: SubscriptionBillingStatus.PAID, paidAt })]);

		await expect(
			fixture.service.markInvoiced('billing-1', 'order-1', undefined, undefined, 'the-pass-whose-claim-went-stale')
		).rejects.toMatchObject({ status: 400, response: { code: 'SUBSCRIPTION_BILLING_TRANSITION_INVALID' } });
		expect(fixture.billing('billing-1')).toMatchObject({ status: SubscriptionBillingStatus.PAID, paidAt });
	});

	it('refuses to retire a cycle a pass is charging, and retires one no pass is charging', async () => {
		const fixture = billingFixture([
			billingRow('charging', live()),
			nextPeriod('idle'),
			billingRow('paid', {
				periodStart: new Date('2026-05-01T00:00:00.000Z'),
				periodEnd: new Date('2026-06-01T00:00:00.000Z'),
				status: SubscriptionBillingStatus.PAID,
				paidAt: new Date()
			})
		]);

		await expect(fixture.service.softRemove('charging')).rejects.toMatchObject(inFlight);
		expect(fixture.billing('charging')?.deletedAt).toBeUndefined();

		await fixture.service.softRemove('idle');
		await fixture.service.softRemove('paid');

		// The retirement's own fence is released once it lands.
		expect(fixture.billing('idle')).toMatchObject({ deletedAt: expect.any(Date), chargeClaimToken: null });
		expect(fixture.billing('paid')).toMatchObject({ deletedAt: expect.any(Date), status: SubscriptionBillingStatus.PAID });
	});

	/** An attempt a pass froze for the order path (`freezeAttempt`). */
	const frozenAttempt = (billingId: string) =>
		({
			attempt: 1,
			request: {
				subscriptionId: SUBSCRIPTION,
				billingId,
				currency: 'USD',
				periodStart: new Date(PERIOD_START),
				periodEnd: new Date(PERIOD_END),
				firstCycle: false,
				lines: [],
				amount: '120.000000',
				idempotencyKey: `${SUBSCRIPTION}:${PERIOD_START}:1`
			},
			bookkeeping: {}
		}) as never;

	it('refuses to retire a cycle whose attempt was sent to the order path and never recorded', async () => {
		// The pass froze its request, raised the order, failed to record the outcome and released its claim: the next pass
		// recovers the order from this row. Retired, the row would leave every read and the order would never be recorded.
		const fixture = billingFixture([billingRow('billing-1'), nextPeriod('idle')]);
		const claim = await fixture.service.claimCharge('billing-1');

		expect(await fixture.service.freezeAttempt('billing-1', claim.token as string, frozenAttempt('billing-1'))).toBe(true);
		await fixture.service.releaseChargeClaim('billing-1', claim.token as string);

		await expect(fixture.service.softRemove('billing-1')).rejects.toMatchObject(inFlight);
		await expect(fixture.service.softDelete({ subscriptionId: SUBSCRIPTION } as never)).rejects.toMatchObject(inFlight);

		// Nothing was retired, and the retirement's own fences were released.
		expect(fixture.billing('billing-1')).toMatchObject({ chargeClaimToken: null });
		expect(fixture.billing('billing-1')?.deletedAt).toBeUndefined();
		expect(fixture.billing('idle')).toMatchObject({ chargeClaimToken: null });
		expect(fixture.billing('idle')?.deletedAt).toBeUndefined();
	});

	it('trusts a frozen attempt only when this service froze it, on that cycle', async () => {
		const fixture = billingFixture([billingRow('billing-1')]);
		const claim = await fixture.service.claimCharge('billing-1');

		await fixture.service.freezeAttempt('billing-1', claim.token as string, frozenAttempt('billing-1'));

		expect(fixture.service.frozenAttemptOf(fixture.billing('billing-1') as never, 1)).toMatchObject({ attempt: 1 });

		// Written through a caller's metadata before the key was reserved: no signature, or the signature of another cycle.
		// Neither is resent to the order path nor held against an operator.
		const unsigned = { ...fixture.billing('billing-1'), metadata: { attemptRequest: frozenAttempt('billing-1') } };
		const copied = { ...fixture.billing('billing-1'), id: 'billing-2' };

		for (const forged of [unsigned, copied]) {
			expect(fixture.service.frozenAttemptOf(forged as never, 1)).toBeNull();
			expect(fixture.service.holdsUnrecordedAttempt(forged as never)).toBe(false);
		}
	});

	it('refuses a bulk delete or retirement whose conditions state no value, rather than writing every cycle in scope', async () => {
		const fixture = billingFixture([billingRow('billing-1'), nextPeriod('billing-2')]);

		for (const criteria of [{}, { subscriptionId: undefined }, { subscription: { id: undefined } }]) {
			await expect(fixture.service.delete(criteria as never)).rejects.toThrow('SUBSCRIPTION_BILLING_CRITERIA_REQUIRED');
			await expect(fixture.service.softDelete(criteria as never)).rejects.toThrow('SUBSCRIPTION_BILLING_CRITERIA_REQUIRED');
		}

		expect(fixture.billing('billing-1')?.deletedAt).toBeUndefined();
		expect(fixture.billing('billing-2')?.deletedAt).toBeUndefined();
	});

	it('deletes only the cycles its conditions selected when they were checked, and nothing when they selected none', async () => {
		const fixture = billingFixture([billingRow('billing-1')]);
		const find = fixture.service.find.bind(fixture.service);

		// A pass opens the next cycle right after the delete read its selection.
		jest.spyOn(fixture.service, 'find').mockImplementationOnce(async (options: never) => {
			const selected = await find(options);

			fixture.table.push(nextPeriod('opened-after-the-read'));

			return selected;
		});

		await fixture.service.delete({ subscriptionId: SUBSCRIPTION } as never);

		expect(fixture.billing('billing-1')).toBeUndefined();
		expect(fixture.billing('opened-after-the-read')).toBeDefined();

		await expect(fixture.service.delete({ subscriptionId: 'no-such-subscription' } as never)).resolves.toMatchObject({
			affected: 0
		});
		expect(fixture.billing('opened-after-the-read')).toBeDefined();
	});

	it.each([
		['retire', (service: SubscriptionBillingService) => service.softRemove('billing-1'), 'findOne'],
		['delete', (service: SubscriptionBillingService) => service.delete('billing-1'), 'find']
	])(
		'refuses to %s a cycle a pass claims after the operator’s write read it',
		async (_action, write, readWith) => {
			const fixture = billingFixture([billingRow('billing-1')]);
			const store = fixture.service.typeOrmSubscriptionBillingRepository as unknown as Row;
			const read = store[readWith];

			// The pass's claim commits right after the operator's write read the cycle unclaimed.
			store[readWith] = async (options: Row) => {
				store[readWith] = read;
				const found = await read(options);

				Object.assign(fixture.billing('billing-1')!, live());

				return found;
			};

			await expect(write(fixture.service)).rejects.toMatchObject(inFlight);
			expect(fixture.billing('billing-1')).toMatchObject({ chargeClaimToken: 'another-pass' });
			expect(fixture.billing('billing-1')?.deletedAt).toBeUndefined();
		}
	);

	it('lets an operator settle a cycle whose claim is stale, and clears the claim with it', async () => {
		const fixture = billingFixture([billingRow('to-pay', stale()), nextPeriod('to-waive', stale())]);

		await expect(fixture.service.markPaid('to-pay')).resolves.toMatchObject({
			status: SubscriptionBillingStatus.PAID,
			chargeClaimToken: null,
			chargeClaimedAt: null
		});
		await expect(fixture.service.markWaived('to-waive', { reason: 'goodwill' })).resolves.toMatchObject({
			status: SubscriptionBillingStatus.WAIVED,
			chargeClaimToken: null,
			chargeClaimedAt: null
		});
	});
});

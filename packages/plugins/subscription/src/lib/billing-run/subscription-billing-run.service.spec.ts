/**
 * `@gauzy/core` boots the whole application graph from its barrel. The run reads only the money layer, the request
 * context and the operation registry from it: the money layer and the registry are the platform's real ones, the
 * request context is the caller's organization, and the operation runtime is a double below that runs the registered
 * definition step by step, as the platform's runtime does.
 */
jest.mock('@gauzy/core', () => ({
	Money: jest.requireActual('@gauzy/core/src/lib/money/money').Money,
	...jest.requireActual('@gauzy/core/src/lib/money/decimal'),
	OperationRegistry: jest.requireActual('@gauzy/core/src/lib/operation/operation.registry').OperationRegistry,
	RequestContext: { currentTenantId: jest.fn(), currentOrganizationId: jest.fn() }
}));

// The services the run calls are doubled below; their modules reach the entity graph, which the barrel above leaves out.
jest.mock('../subscription/subscription.service', () => ({ SubscriptionService: class SubscriptionService {} }));
jest.mock('../subscription-billing/repository/type-orm-subscription-billing.repository', () => ({
	TypeOrmSubscriptionBillingRepository: class TypeOrmSubscriptionBillingRepository {}
}));

import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { OperationStatus } from '@gauzy/contracts';
import { OperationRegistry, RequestContext } from '@gauzy/core';
import {
	ISubscriptionBillingOutcome,
	ISubscriptionBillingRunLine,
	SUBSCRIPTION_BILLING_RUN_OPERATION,
	SubscriptionBillingRunDecision,
	SubscriptionBillingStatus,
	SubscriptionStatus
} from '../subscription.types';
import { SUBSCRIPTION_BILLING_RUN_DEADLINE_MS, SUBSCRIPTION_BILLING_RUN_LEASE_MS } from './subscription-billing-run.operation';
import { SUBSCRIPTION_BILLING_RUN_COMPLETED, SubscriptionBillingRunService } from './subscription-billing-run.service';

const TENANT = '00000000-0000-4000-8000-000000000001';
const ORG = '00000000-0000-4000-8000-000000000002';
const CUSTOMER = '00000000-0000-4000-8000-000000000030';
const PLAN = '00000000-0000-4000-8000-000000000040';

const NOVEMBER_1 = new Date('2026-11-01T00:00:00.000Z');
const NOVEMBER_26 = new Date('2026-11-26T00:00:00.000Z');
const DECEMBER_1 = new Date('2026-12-01T00:00:00.000Z');
const NOW = new Date('2026-11-26T10:00:00.000Z');

type Row = Record<string, any>;

/** One subscription of Acme's organization, due on November 26. */
const subscriptionRow = (id: string, overrides: Row = {}): Row => ({
	id,
	tenantId: TENANT,
	organizationId: ORG,
	planId: PLAN,
	customerId: CUSTOMER,
	status: SubscriptionStatus.ACTIVE,
	nextBillingAt: new Date(NOVEMBER_26),
	createdAt: new Date(NOVEMBER_1),
	currency: 'USD',
	...overrides
});

/**
 * The operation runtime, reduced to what a run uses: one live operation per aggregate, a key that answers with the
 * operation it opened, and an execution that runs the registered steps in order, each reading the outputs of the
 * steps before it, the last step's output becoming the result. As the platform's runtime does, it fixes the deadline
 * when the operation opens and refuses a step that would start after it.
 */
function operationRuntime(registry: OperationRegistry) {
	const operations: Row[] = [];
	const steps = new Map<string, Row[]>();
	let sequence = 0;

	const runtime = {
		operations,
		start: jest.fn(async (input: Row) => {
			const byKey = operations.find((operation) => !!input.idempotencyKey && operation.idempotencyKey === input.idempotencyKey);

			if (byKey) {
				return { operation: byKey, created: false };
			}

			const live = operations.find(
				(operation) =>
					operation.aggregateId === input.aggregateId &&
					[OperationStatus.PENDING, OperationStatus.RUNNING].includes(operation.status)
			);

			if (live) {
				return { operation: live, created: false };
			}

			const definition = registry.require(input.type);

			const operation = {
				id: `operation-${++sequence}`,
				type: input.type,
				status: OperationStatus.PENDING,
				input: input.input,
				idempotencyKey: input.idempotencyKey,
				aggregateType: input.aggregateType,
				aggregateId: input.aggregateId,
				deadlineAt: new Date(Date.now() + (definition.defaultDeadlineMs ?? 15 * 60 * 1000))
			};

			operations.push(operation);

			return { operation, created: true };
		}),
		execute: jest.fn(async (operationId: string, _options?: Row) => {
			const operation = operations.find((candidate) => candidate.id === operationId) as Row;

			if (operation.status !== OperationStatus.PENDING) {
				return { operation, executedSteps: [], finished: true };
			}

			operation.status = OperationStatus.RUNNING;

			const definition = registry.require(operation.type);
			const outputs: Row = {};
			const done: Row[] = [];

			for (const step of [...definition.steps].sort((left, right) => left.order - right.order)) {
				const context = {
					operationId,
					stepName: step.name,
					variables: {},
					checkpointVariables: async () => undefined,
					deadlineAt: operation.deadlineAt,
					cancelRequested: async () => false
				} as never;

				try {
					if (Date.now() >= operation.deadlineAt.getTime()) {
						throw new Error('DEADLINE_EXCEEDED: The operation passed its deadline and was not continued.');
					}

					const produced = (await step.invoke(JSON.parse(JSON.stringify({ ...operation.input, outputs })), context)) as Row | undefined;

					outputs[step.name] = JSON.parse(JSON.stringify(produced?.output ?? {}));
					done.push({ name: step.name, output: outputs[step.name] });
				} catch (error) {
					operation.status = OperationStatus.COMPENSATED;
					operation.lastError = (error as Error).message;
					steps.set(operationId, done);

					return { operation, executedSteps: done.map((row) => row.name), finished: true };
				}
			}

			steps.set(operationId, done);
			operation.status = OperationStatus.COMPLETED;
			operation.result = { steps: done.map((row) => row.name), output: done[done.length - 1]?.output ?? {} };

			return { operation, executedSteps: done.map((row) => row.name), finished: true };
		}),
		findSteps: jest.fn(async (operationId: string) => steps.get(operationId) ?? [])
	};

	return runtime;
}

/**
 * The run over a subscription service double: due subscriptions as `findDueForRun` answers them, named ones as
 * `findOneScoped` reads them, each cycle billed as `billCycle` answers.
 */
function runFixture(
	options: {
		subscriptions?: Row[];
		held?: Row[];
		invoiceOpen?: string[];
		bill?: (id: string) => Promise<ISubscriptionBillingOutcome>;
		explain?: (subscription: Row, asOf: Date) => Promise<ISubscriptionBillingRunLine>;
	} = {}
) {
	const subscriptions = options.subscriptions ?? [subscriptionRow('subscription-1')];
	const subscriptionService = {
		findDueForRun: jest.fn(async (asOf: Date) => ({
			due: subscriptions.filter((row) => new Date(row.nextBillingAt).getTime() <= asOf.getTime()),
			held: options.held ?? []
		})),
		findOneScoped: jest.fn(async (id: string) => {
			const found = subscriptions.find((row) => row.id === id);

			if (!found) {
				throw new NotFoundException('The subscription was not found.');
			}

			return found;
		}),
		heldByOpenInvoice: jest.fn(
			async (rows: Row[]) =>
				new Set(rows.map((row) => String(row.id)).filter((id) => (options.invoiceOpen ?? []).includes(id)))
		),
		recoverAbandonedChanges: jest.fn(async () => undefined),
		billingRunPeriodStart: jest.fn(async (row: Row) => new Date(row.nextBillingAt)),
		billCycle: jest.fn(
			options.bill ??
				(async (id: string) => ({
					subscriptionId: id,
					billingId: `cycle-of-${id}`,
					status: SubscriptionBillingStatus.PAID,
					replayed: false,
					amount: '120.000000',
					currency: 'USD'
				}))
		),
		explainCycleAt: jest.fn(
			options.explain ??
				(async (subscription: Row) => ({
					subscriptionId: subscription.id,
					customerId: subscription.customerId,
					decision: SubscriptionBillingRunDecision.BILL,
					planId: PLAN,
					amount: '120.000000',
					currency: 'USD'
				}))
		)
	};
	const registry = new OperationRegistry();
	const operations = operationRuntime(registry);
	const outbox = { append: jest.fn(async (_manager: unknown, _event: Row) => ({})) };
	const service = new SubscriptionBillingRunService(
		subscriptionService as never,
		operations as never,
		registry,
		outbox as never,
		{ manager: {} } as never
	);

	service.onModuleInit();

	return { service, subscriptionService, operations, outbox, registry };
}

/** Lets the run a request started in the background reach its end. */
const settle = () => new Promise((resolve) => setImmediate(resolve));

describe('SubscriptionBillingRunService', () => {
	beforeEach(() => {
		(RequestContext.currentTenantId as jest.Mock).mockReturnValue(TENANT);
		(RequestContext.currentOrganizationId as jest.Mock).mockReturnValue(ORG);
	});

	afterEach(() => jest.clearAllMocks());

	it('registers the run as SUBSCRIPTION_BILLING_RUN: select, bill, report, in that order', () => {
		const { registry } = runFixture();

		expect(registry.require(SUBSCRIPTION_BILLING_RUN_OPERATION).steps.map((step) => [step.name, step.order])).toEqual([
			['select', 1],
			['bill', 2],
			['report', 3]
		]);
	});

	describe('run to its end', () => {
		it('bills each due subscription, passes the run into each charge, and answers in the pass’s shape', async () => {
			const fixture = runFixture({
				subscriptions: [subscriptionRow('subscription-1'), subscriptionRow('subscription-2')]
			});

			const outcome = await fixture.service.run({ planId: PLAN }, { now: NOW });

			expect(outcome).toMatchObject({
				examined: 2,
				billed: 2,
				failed: 0,
				skipped: 0,
				held: 0,
				refused: 0,
				refusals: [],
				operationId: 'operation-1'
			});
			expect(outcome.results.map((result) => result.subscriptionId)).toEqual(['subscription-1', 'subscription-2']);
			expect(fixture.subscriptionService.findDueForRun).toHaveBeenCalledWith(NOW, 200, {
				planId: PLAN,
				customerId: undefined
			});
			expect(fixture.subscriptionService.recoverAbandonedChanges).toHaveBeenCalledWith(200);
			for (const id of ['subscription-1', 'subscription-2']) {
				expect(fixture.subscriptionService.billCycle).toHaveBeenCalledWith(
					id,
					expect.objectContaining({ run: { operationId: 'operation-1', periodStart: NOVEMBER_26 } })
				);
			}
			expect(fixture.operations.operations[0]).toMatchObject({
				type: SUBSCRIPTION_BILLING_RUN_OPERATION,
				aggregateType: 'organization',
				aggregateId: ORG,
				status: OperationStatus.COMPLETED,
				input: { asOf: NOW.toISOString(), limit: 200, planId: PLAN, tenantId: TENANT, organizationId: ORG }
			});
		});

		it('resumes only the remaining selected periods and keeps the first result after a process stop', async () => {
			const fixture = runFixture({ subscriptions: [subscriptionRow('a'), subscriptionRow('b')] });
			const steps = fixture.registry.require(SUBSCRIPTION_BILLING_RUN_OPERATION).steps;
			const input = { tenantId: TENANT, organizationId: ORG, asOf: DECEMBER_1.toISOString(), outputs: {} };
			const selected = (await steps[0].invoke(input, {} as never)) as Row;
			const saved = JSON.stringify({ ...input, outputs: { select: selected.output } });
			let checkpoint: Row = {};
			const context = {
				operationId: 'run',
				variables: {},
				cancelRequested: async () => false,
				checkpointVariables: async () => {
					checkpoint = JSON.parse(JSON.stringify(context.variables));
					throw new Error('process stopped after saving');
				}
			};
			await expect(steps[1].invoke(JSON.parse(saved), context as never)).rejects.toThrow('process stopped');
			const resumed = { ...context, variables: checkpoint, checkpointVariables: async () => undefined };
			// On retry the compensation walk can leave select out of the handed outputs.
			fixture.operations.findSteps.mockResolvedValueOnce([{ name: 'select', output: selected.output }]);
			const result = (await steps[1].invoke(input, resumed as never)) as Row;
			expect(fixture.operations.findSteps).toHaveBeenCalledWith('run');

			expect(result.output.outcomes.map((item: Row) => item.subscriptionId)).toEqual(['a', 'b']);
			expect(fixture.subscriptionService.billCycle.mock.calls).toEqual(
				['a', 'b'].map((id) => [id, { asOf: DECEMBER_1, dueOnly: true, run: { operationId: 'run', periodStart: NOVEMBER_26 } }])
			);
		});

		it('keeps a failed period lookup local and bills the next subscription with its own start', async () => {
			const fixture = runFixture({ subscriptions: [subscriptionRow('a'), subscriptionRow('b')] });
			fixture.subscriptionService.billingRunPeriodStart.mockRejectedValueOnce(new Error('plan unavailable'));
			const result = await fixture.service.run({ planId: PLAN }, { now: NOW });
			expect(result).toMatchObject({ examined: 2, billed: 1, failed: 1 });
			expect(result.results[0]).toMatchObject({ subscriptionId: 'a', status: SubscriptionBillingStatus.FAILED });
			expect(fixture.subscriptionService.billCycle).toHaveBeenCalledTimes(1);
			expect(fixture.subscriptionService.billCycle).toHaveBeenCalledWith(
				'b',
				expect.objectContaining({ run: { operationId: 'operation-1', periodStart: NOVEMBER_26 } })
			);
		});

		it('refuses to infer periods for an old selection that recorded only subscription IDs', async () => {
			const fixture = runFixture();
			const step = fixture.registry.require(SUBSCRIPTION_BILLING_RUN_OPERATION).steps[1];
			const input = { tenantId: TENANT, organizationId: ORG, asOf: NOW.toISOString(), outputs: { select: { subscriptionIds: ['a'] } } };
			await expect(step.invoke(input, { checkpointVariables: async () => undefined } as never)).rejects.toThrow(
				'SUBSCRIPTION_BILLING_RUN_UNPINNED'
			);
			expect(fixture.subscriptionService.billCycle).not.toHaveBeenCalled();
		});

		it('goes on past a subscription that cannot be billed, and lists the failure with its reason', async () => {
			const fixture = runFixture({
				subscriptions: [
					subscriptionRow('subscription-1'),
					subscriptionRow('without-lines'),
					subscriptionRow('declined'),
					subscriptionRow('subscription-4')
				],
				bill: async (id) => {
					if (id === 'without-lines') {
						throw new Error('SUBSCRIPTION_ITEMS_REQUIRED: this subscription has no recurring lines.');
					}

					if (id === 'declined') {
						return {
							subscriptionId: id,
							billingId: 'cycle-declined',
							status: SubscriptionBillingStatus.FAILED,
							replayed: false,
							errorCode: 'card_declined',
							message: 'The card was declined.'
						};
					}

					return { subscriptionId: id, billingId: `cycle-of-${id}`, status: SubscriptionBillingStatus.PAID, replayed: false };
				}
			});

			const outcome = await fixture.service.run({ customerId: CUSTOMER }, { now: NOW });

			expect(fixture.subscriptionService.billCycle).toHaveBeenCalledTimes(4);
			expect(outcome).toMatchObject({ examined: 4, billed: 2, failed: 2, skipped: 0 });
			expect(fixture.operations.operations[0].result.output.failures).toEqual([
				{
					subscriptionId: 'without-lines',
					errorCode: 'SUBSCRIPTION_ITEMS_REQUIRED',
					message: 'SUBSCRIPTION_ITEMS_REQUIRED: this subscription has no recurring lines.'
				},
				{
					subscriptionId: 'declined',
					billingId: 'cycle-declined',
					errorCode: 'card_declined',
					message: 'The card was declined.'
				}
			]);
		});

		it('appends one digest of the run, with its counts and failures', async () => {
			const fixture = runFixture();

			await fixture.service.run({ planId: PLAN }, { now: NOW });

			expect(fixture.outbox.append).toHaveBeenCalledTimes(1);
			expect(fixture.outbox.append.mock.calls[0][1]).toMatchObject({
				name: SUBSCRIPTION_BILLING_RUN_COMPLETED,
				aggregateType: SUBSCRIPTION_BILLING_RUN_OPERATION,
				aggregateId: 'operation-1',
				tenantId: TENANT,
				organizationId: ORG,
				data: { operationId: 'operation-1', examined: 1, billed: 1, failed: 0, failures: [] }
			});
		});

		it('records no run on a cycle it only replayed', async () => {
			const fixture = runFixture({
				bill: async (id) => ({
					subscriptionId: id,
					billingId: 'cycle-earlier',
					status: SubscriptionBillingStatus.PAID,
					replayed: true
				})
			});

			const outcome = await fixture.service.run({ planId: PLAN }, { now: NOW });

			expect(outcome).toMatchObject({ billed: 0, skipped: 1 });
		});

		it('reports a retried run from what its steps recorded once the compensation walk skipped them', async () => {
			const fixture = runFixture();

			fixture.outbox.append.mockRejectedValueOnce(new Error('the database went away'));

			await expect(fixture.service.run({ planId: PLAN }, { now: NOW })).rejects.toThrow(
				/^SUBSCRIPTION_BILLING_RUN_FAILED:/
			);

			// A retry hands the report the outputs of completed steps only, and the walk marked select and bill skipped.
			const report = fixture.registry
				.require(SUBSCRIPTION_BILLING_RUN_OPERATION)
				.steps.find((step) => step.name === 'report');
			const input = { ...fixture.operations.operations[0].input, outputs: {} };

			const reported = await report?.invoke(input, { operationId: 'operation-1' } as never);

			expect(reported).toMatchObject({ output: { examined: 1, billed: 1, failed: 0 } });
			expect(fixture.outbox.append.mock.calls[1][1]).toMatchObject({
				data: { operationId: 'operation-1', billed: 1 }
			});
			expect(fixture.subscriptionService.billCycle).toHaveBeenCalledTimes(1);
		});

		it.each([
			['ran the undo to its end itself', OperationStatus.COMPENSATED, null, true],
			['found the undo claimed by another worker', OperationStatus.COMPENSATING, 'replacement', false]
		] as const)(
			'answers a run whose step failed as failed when its pass %s',
			async (_pass, status, lockedBy, finished) => {
				const fixture = runFixture();

				// The runtime's two answers for a run whose step failed. Either this pass walked the undo to its
				// end, or another worker claimed the operation between the move into compensation and this pass's
				// claim of the walk; then the runtime answers the row as that worker holds it, unfinished. A
				// compensating operation moves only to COMPENSATED or FAILED, so in both cases the run will not
				// complete, and the answer is the same.
				fixture.operations.execute.mockImplementationOnce(async (operationId: string) => {
					const operation = fixture.operations.operations.find((row) => row.id === operationId) as Row;

					Object.assign(operation, { status, lockedBy, lastError: 'the card was declined' });

					return { operation, executedSteps: [], finished };
				});

				await expect(fixture.service.run({ planId: PLAN }, { now: NOW })).rejects.toThrow(
					/^SUBSCRIPTION_BILLING_RUN_FAILED:/
				);
			}
		);

		it('stops billing a lease before its deadline, so the report still starts in time and the run is reported', async () => {
			const fixture = runFixture({ subscriptions: [subscriptionRow('subscription-1'), subscriptionRow('subscription-2')] });
			const opened = Date.now();
			const clock = jest.spyOn(Date, 'now').mockReturnValue(opened);

			// The first cycle takes the run to half a lease before its deadline: the next one could end past it.
			fixture.subscriptionService.billCycle.mockImplementationOnce(async (id: string) => {
				clock.mockReturnValue(opened + SUBSCRIPTION_BILLING_RUN_DEADLINE_MS - SUBSCRIPTION_BILLING_RUN_LEASE_MS / 2);

				return {
					subscriptionId: id,
					billingId: `cycle-of-${id}`,
					status: SubscriptionBillingStatus.PAID,
					replayed: false,
					amount: '120.000000',
					currency: 'USD'
				};
			});

			try {
				const outcome = await fixture.service.run({ planId: PLAN }, { now: NOW });

				expect(fixture.subscriptionService.billCycle).toHaveBeenCalledTimes(1);
				expect(outcome).toMatchObject({ examined: 1, billed: 1, operationId: 'operation-1' });
				expect(fixture.operations.operations[0].status).toBe(OperationStatus.COMPLETED);
				expect(fixture.outbox.append).toHaveBeenCalledTimes(1);
			} finally {
				clock.mockRestore();
			}
		});
	});

	describe('re-driven from outside the scope it was opened in', () => {
		const OTHER_TENANT = '00000000-0000-4000-8000-000000000003';
		const OTHER_ORG = '00000000-0000-4000-8000-000000000004';

		/**
		 * Opens a run of Acme's organization that stops before its first step, as one whose process died does, and
		 * answers its row, for whoever retries or resumes it.
		 */
		async function stalledRun(fixture: ReturnType<typeof runFixture>): Promise<Row> {
			fixture.operations.execute.mockImplementationOnce(async (operationId: string) => ({
				operation: fixture.operations.operations.find((operation) => operation.id === operationId) as Row,
				executedSteps: [],
				finished: false
			}));

			await fixture.service.start({}, { now: NOW });

			return fixture.operations.operations[0];
		}

		/** Makes the caller one whose request resolved this tenant and organization. */
		function callerIn(tenantId: string | null, organizationId: string | null): void {
			(RequestContext.currentTenantId as jest.Mock).mockReturnValue(tenantId);
			(RequestContext.currentOrganizationId as jest.Mock).mockReturnValue(organizationId);
		}

		/** @param fixture The run's fixture. Nothing was read, billed, stamped or appended. */
		function expectNothingBilled(fixture: ReturnType<typeof runFixture>): void {
			expect(fixture.subscriptionService.recoverAbandonedChanges).not.toHaveBeenCalled();
			expect(fixture.subscriptionService.findDueForRun).not.toHaveBeenCalled();
			expect(fixture.subscriptionService.findOneScoped).not.toHaveBeenCalled();
			expect(fixture.subscriptionService.billCycle).not.toHaveBeenCalled();
			expect(fixture.outbox.append).not.toHaveBeenCalled();
		}

		it.each([
			['another organization of its tenant', TENANT, OTHER_ORG],
			['no organization', TENANT, null],
			['another tenant', OTHER_TENANT, ORG]
		])('bills nothing when a caller in %s retries it, and fails it', async (_case, tenantId, organizationId) => {
			const fixture = runFixture({ subscriptions: [subscriptionRow('subscription-1'), subscriptionRow('subscription-2')] });
			const stalled = await stalledRun(fixture);

			callerIn(tenantId, organizationId);

			const { operation } = await fixture.operations.execute(stalled.id);

			expect(operation).toMatchObject({
				status: OperationStatus.COMPENSATED,
				lastError: expect.stringMatching(/^SUBSCRIPTION_BILLING_RUN_SCOPE_MISMATCH:/)
			});
			expectNothingBilled(fixture);
		});

		it.each(['select', 'bill', 'report'])(
			'refuses its %s step to a caller of another organization, before it reads or writes anything, and not for a retry',
			async (name) => {
				const fixture = runFixture();
				const stalled = await stalledRun(fixture);
				const step = fixture.registry
					.require(SUBSCRIPTION_BILLING_RUN_OPERATION)
					.steps.find((candidate) => candidate.name === name);
				const outputs = { select: { subscriptionIds: ['subscription-1'], held: [], refusals: [] }, bill: { outcomes: [] } };

				callerIn(TENANT, OTHER_ORG);

				await expect(
					step?.invoke({ ...stalled.input, outputs }, { operationId: stalled.id, cancelRequested: async () => false } as never)
				).rejects.toMatchObject({ code: 'SUBSCRIPTION_BILLING_RUN_SCOPE_MISMATCH', retryable: false });
				expectNothingBilled(fixture);
			}
		);

		it('fails a run opened before runs recorded their scope, rather than bill in the caller’s', async () => {
			const fixture = runFixture();
			const stalled = await stalledRun(fixture);

			delete stalled.input.tenantId;
			delete stalled.input.organizationId;

			const { operation } = await fixture.operations.execute(stalled.id);

			expect(operation.lastError).toMatch(/^SUBSCRIPTION_BILLING_RUN_SCOPE_UNRECORDED:/);
			expectNothingBilled(fixture);
		});

		it('bills as it always has when a caller of its own organization retries it', async () => {
			const fixture = runFixture();
			const stalled = await stalledRun(fixture);

			const { operation } = await fixture.operations.execute(stalled.id);

			expect(operation).toMatchObject({ status: OperationStatus.COMPLETED, result: { output: { billed: 1 } } });
			expect(fixture.outbox.append.mock.calls[0][1]).toMatchObject({ tenantId: TENANT, organizationId: ORG });
		});
	});

	describe('started in the background', () => {
		it('answers with the operation at once, and the run reaches its end after the answer', async () => {
			const fixture = runFixture();

			const operation = await fixture.service.start({ planId: PLAN }, { now: NOW });

			expect(operation).toMatchObject({ id: 'operation-1', type: SUBSCRIPTION_BILLING_RUN_OPERATION });
			expect(fixture.operations.execute).toHaveBeenCalledWith('operation-1', { leaseMs: 60 * 60 * 1000 });

			await settle();

			expect(fixture.operations.operations[0]).toMatchObject({
				status: OperationStatus.COMPLETED,
				result: { output: { examined: 1, billed: 1 } }
			});
		});

		it('refuses a second live run of the organization, and answers a repeated key with the run it started', async () => {
			const fixture = runFixture();

			fixture.operations.execute.mockImplementation(async (operationId: string) => ({
				operation: fixture.operations.operations.find((operation) => operation.id === operationId),
				executedSteps: [],
				finished: false
			}));

			const first = await fixture.service.start({ planId: PLAN }, { now: NOW, idempotencyKey: 'acme-november' });

			await expect(fixture.service.start({ customerId: CUSTOMER }, { now: NOW })).rejects.toThrow(
				/^SUBSCRIPTION_BILLING_RUN_IN_PROGRESS:/
			);
			await expect(fixture.service.run({ customerId: CUSTOMER }, { now: NOW })).rejects.toBeInstanceOf(ConflictException);
			expect(await fixture.service.start({ planId: PLAN }, { now: NOW, idempotencyKey: 'acme-november' })).toBe(first);
			expect(fixture.operations.operations).toHaveLength(1);
		});

		it.each([
			['an organization', RequestContext.currentOrganizationId],
			['a tenant', RequestContext.currentTenantId]
		])('is refused without %s, before anything is started', async (_case, current) => {
			const fixture = runFixture();

			(current as jest.Mock).mockReturnValue(undefined);

			await expect(fixture.service.start({ planId: PLAN }, { now: NOW })).rejects.toThrow(
				/^SUBSCRIPTION_BILLING_RUN_ORGANIZATION_REQUIRED:/
			);
			expect(fixture.operations.start).not.toHaveBeenCalled();
		});
	});

	it.each([
		['previewed', (service: SubscriptionBillingRunService, asOf: Date) => service.preview({ asOf }, NOW)],
		['started', (service: SubscriptionBillingRunService, asOf: Date) => service.start({ asOf }, { now: NOW })],
		['run', (service: SubscriptionBillingRunService, asOf: Date) => service.run({ asOf }, { now: NOW })]
	])('refuses a future date when %s, starting nothing', async (_case, call) => {
		const fixture = runFixture();
		const tomorrow = new Date('2026-11-27T00:00:00.000Z');

		await expect(call(fixture.service, tomorrow)).rejects.toBeInstanceOf(BadRequestException);
		await expect(call(fixture.service, tomorrow)).rejects.toThrow(/^SUBSCRIPTION_BILLING_RUN_FUTURE_DATE:/);
		expect(fixture.operations.start).not.toHaveBeenCalled();
		expect(fixture.subscriptionService.findDueForRun).not.toHaveBeenCalled();
	});

	describe('named subscriptions (FR-59)', () => {
		const subscriptions = [
			subscriptionRow('due-today'),
			subscriptionRow('written-after-the-run', { createdAt: new Date(NOW), nextBillingAt: new Date(NOVEMBER_26) }),
			subscriptionRow('due-in-december', { nextBillingAt: new Date(DECEMBER_1) }),
			subscriptionRow('another-plan', { planId: '00000000-0000-4000-8000-000000000041' })
		];

		it('bills exactly the named ones that are due, refusing a later billing date and the rest by name', async () => {
			const fixture = runFixture({ subscriptions });
			const unknown = '00000000-0000-4000-8000-000000000999';

			const outcome = await fixture.service.run(
				{
					asOf: NOVEMBER_26,
					planId: PLAN,
					subscriptionIds: ['due-today', 'written-after-the-run', 'due-in-december', 'another-plan', unknown]
				},
				{ now: NOW }
			);

			expect(fixture.subscriptionService.findDueForRun).not.toHaveBeenCalled();
			expect(fixture.subscriptionService.recoverAbandonedChanges).not.toHaveBeenCalled();
			// The row written after the run's instant is due at it, and today's pass bills it: its `createdAt` is not a start.
			expect(fixture.subscriptionService.billCycle.mock.calls).toEqual([
				['due-today', { asOf: NOVEMBER_26, dueOnly: true, run: { operationId: 'operation-1', periodStart: NOVEMBER_26 } }],
				['written-after-the-run', { asOf: NOVEMBER_26, dueOnly: true, run: { operationId: 'operation-1', periodStart: NOVEMBER_26 } }]
			]);
			expect(outcome).toMatchObject({ examined: 5, billed: 2, refused: 3 });
			expect(outcome.refusals?.map((line) => [line.subscriptionId, line.reason])).toEqual([
				['another-plan', 'SUBSCRIPTION_NOT_SELECTED'],
				[unknown, 'SUBSCRIPTION_NOT_FOUND'],
				['due-in-december', 'SUBSCRIPTION_NOT_DUE']
			]);
			expect(outcome.refusals?.[2]).toMatchObject({ decision: SubscriptionBillingRunDecision.REFUSE, billingDate: DECEMBER_1.toISOString() });
		});

		it('holds a named subscription whose calendar waits on an open invoice, as its preview lists it', async () => {
			const fixture = runFixture({ subscriptions, invoiceOpen: ['due-today'] });
			const request = { asOf: NOVEMBER_26, subscriptionIds: ['due-today'] };

			const preview = await fixture.service.preview(request, NOW);
			const outcome = await fixture.service.run(request, { now: NOW });

			expect(preview.lines).toEqual([
				expect.objectContaining({
					subscriptionId: 'due-today',
					decision: SubscriptionBillingRunDecision.HOLD,
					reason: 'SUBSCRIPTION_INVOICE_OPEN'
				})
			]);
			expect(fixture.subscriptionService.explainCycleAt).not.toHaveBeenCalled();
			expect(fixture.subscriptionService.billCycle).not.toHaveBeenCalled();
			expect(outcome).toMatchObject({ examined: 1, billed: 0, held: 1 });
		});

		it('takes the single subscription the route has always taken together with the list', async () => {
			const fixture = runFixture({ subscriptions });

			await fixture.service.run({ subscriptionId: 'due-today', subscriptionIds: ['due-today'] }, { now: NOW });

			expect(fixture.subscriptionService.billCycle).toHaveBeenCalledTimes(1);
		});
	});

	describe('preview', () => {
		it('lists what each subscription would be billed, the held and the refused ones, and the totals, writing nothing', async () => {
			const fixture = runFixture({
				subscriptions: [
					subscriptionRow('on-a-scheduled-plan'),
					subscriptionRow('paused-until-today', { status: SubscriptionStatus.PAUSED, pausedUntil: new Date(NOVEMBER_26) })
				],
				held: [subscriptionRow('invoice-open')],
				explain: async (subscription) => {
					if (subscription.id === 'on-a-scheduled-plan') {
						return {
							subscriptionId: subscription.id,
							decision: SubscriptionBillingRunDecision.BILL,
							planId: 'plan-2',
							planChange: { planId: 'plan-2', applies: true },
							amount: '540.000000',
							currency: 'USD'
						};
					}

					return {
						subscriptionId: subscription.id,
						decision: SubscriptionBillingRunDecision.BILL,
						resumes: true,
						planId: PLAN,
						amount: '120.000000',
						currency: 'USD'
					};
				}
			});

			const preview = await fixture.service.preview({ planId: PLAN }, NOW);

			expect(preview).toEqual({
				preview: true,
				asOf: NOW,
				examined: 3,
				totals: [{ currency: 'USD', amount: '660.000000', cycles: 2 }],
				lines: [
					expect.objectContaining({ subscriptionId: 'on-a-scheduled-plan', planChange: { planId: 'plan-2', applies: true } }),
					expect.objectContaining({ subscriptionId: 'paused-until-today', resumes: true }),
					expect.objectContaining({
						subscriptionId: 'invoice-open',
						decision: SubscriptionBillingRunDecision.HOLD,
						reason: 'SUBSCRIPTION_INVOICE_OPEN'
					})
				]
			});
			expect(fixture.operations.start).not.toHaveBeenCalled();
			expect(fixture.subscriptionService.billCycle).not.toHaveBeenCalled();
			expect(fixture.subscriptionService.recoverAbandonedChanges).not.toHaveBeenCalled();
			expect(fixture.outbox.append).not.toHaveBeenCalled();
		});

		it('previews the subscriptions a run named, then the run bills exactly those, and nothing that fell due in between', async () => {
			const subscriptions = [subscriptionRow('subscription-1'), subscriptionRow('subscription-2')];
			const fixture = runFixture({ subscriptions });

			const preview = await fixture.service.preview({}, NOW);
			const listed = preview.lines.map((line) => line.subscriptionId);

			subscriptions.push(subscriptionRow('fell-due-meanwhile'));

			const outcome = await fixture.service.run({ subscriptionIds: listed }, { now: NOW });

			expect(listed).toEqual(['subscription-1', 'subscription-2']);
			expect(outcome.results.map((result) => result.subscriptionId)).toEqual(listed);
		});

		it('fails the line of a subscription whose cycle cannot be read, and previews the others', async () => {
			const fixture = runFixture({
				subscriptions: [subscriptionRow('subscription-1'), subscriptionRow('plan-gone')],
				explain: async (subscription) => {
					if (subscription.id === 'plan-gone') {
						throw new NotFoundException('The plan was not found.');
					}

					return { subscriptionId: subscription.id, decision: SubscriptionBillingRunDecision.BILL, amount: '120', currency: 'USD' };
				}
			});

			const preview = await fixture.service.preview({}, NOW);

			expect(preview.lines.map((line) => [line.subscriptionId, line.decision, line.reason])).toEqual([
				['subscription-1', SubscriptionBillingRunDecision.BILL, undefined],
				['plan-gone', SubscriptionBillingRunDecision.FAIL, 'SUBSCRIPTION_BILL_FAILED']
			]);
		});

		it('lists a cycle the run could not charge as a failed line with its code, outside the totals', async () => {
			const uncharged = {
				decision: SubscriptionBillingRunDecision.FAIL,
				reason: 'SUBSCRIPTION_PAYMENT_METHOD_MISSING',
				message: 'No payment instrument is remembered for this subscription, so the cycle cannot be charged.'
			};
			const fixture = runFixture({
				subscriptions: [subscriptionRow('subscription-1'), subscriptionRow('no-payer')],
				explain: async (subscription) =>
					subscription.id === 'no-payer'
						? { subscriptionId: subscription.id, ...uncharged }
						: { subscriptionId: subscription.id, decision: SubscriptionBillingRunDecision.BILL, amount: '120', currency: 'USD' }
			});

			const preview = await fixture.service.preview({}, NOW);

			expect(preview.examined).toBe(2);
			expect(preview.lines[1]).toEqual({ subscriptionId: 'no-payer', ...uncharged });
			expect(preview.totals).toEqual([{ currency: 'USD', amount: '120.000000', cycles: 1 }]);
			expect(fixture.subscriptionService.billCycle).not.toHaveBeenCalled();
			expect(fixture.operations.start).not.toHaveBeenCalled();
		});
	});
});

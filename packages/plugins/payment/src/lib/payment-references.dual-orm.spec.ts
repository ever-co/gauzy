/**
 * The rows a payment row points at, held to the caller's tenant on both ORMs.
 *
 * The payment services extend the kernel's plain `CrudService`, which checks nothing a payload points at: a caller could
 * store the order, the cart, the return or the saved instrument of another tenant on a row of its own. The check sits in
 * their shared base, so it is asserted through the services' own `create` and `update`.
 *
 * The services, the kernel's CRUD base, the two ownership checks and both databases are real. The row is one fixture
 * table shared by the services, for the reason `payment-scoped-crud.service.spec.ts` gives.
 */
const mockCaller = { tenantId: null as string | null };

jest.mock('@gauzy/core', () => {
	const decorator = () => () => undefined;

	class BaseEntity {}

	return {
		CrudService: jest.requireActual('@gauzy/core/src/lib/core/crud/crud.service').CrudService,
		assertCriteriaHasPredicate: jest.requireActual('@gauzy/core/src/lib/core/crud/criteria.helper')
			.assertCriteriaHasPredicate,
		assertGraphNotForeign: jest.requireActual('@gauzy/core/src/lib/core/crud/nested-graph-ownership.helper')
			.assertGraphNotForeign,
		assertPlainReferencesNotForeign: jest.requireActual(
			'@gauzy/core/src/lib/core/crud/plain-reference-ownership.helper'
		).assertPlainReferencesNotForeign,
		MikroOrmBaseEntityRepository: jest.requireActual(
			'@gauzy/core/src/lib/core/repository/mikro-orm-base-entity.repository'
		).MikroOrmBaseEntityRepository,
		RequestContext: {
			currentTenantId: () => mockCaller.tenantId,
			currentOrganizationId: () => null,
			currentUser: () => null,
			currentUserId: () => null,
			hasPermission: () => false
		},
		BaseEntity,
		TenantBaseEntity: BaseEntity,
		TenantOrganizationBaseEntity: BaseEntity,
		ColumnIndex: decorator,
		ExportRedacted: decorator,
		MultiORMColumn: decorator,
		MultiORMEntity: decorator,
		MultiORMOneToMany: decorator,
		MultiORMManyToOne: decorator,
		JsonColumn: decorator,
		JsonArrayColumn: decorator,
		ColumnNumericTransformerPipe: class {},
		Money: jest.requireActual('@gauzy/core/src/lib/money/money').Money,
		BaseEvent: class {},
		EventBus: class {},
		Payment: class Payment {},
		Integration: class Integration {},
		readAffectedRows: () => 0
	};
});

import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { ForbiddenException } from '@nestjs/common';
import { Column, DataSource, Entity, EntitySchema, JoinColumn, ManyToOne, PrimaryColumn } from 'typeorm';
import { Entity as MikroEntity, MikroORM, PrimaryKey, Property } from '@mikro-orm/core';
import { BetterSqliteDriver } from '@mikro-orm/better-sqlite';
import { CrudService, MikroOrmBaseEntityRepository } from '@gauzy/core';
import { PaymentCollectionService } from './payment-collection/payment-collection.service';
import { PaymentScopedCrudService } from './payment-scoped-crud.service';
import { PaymentSessionService } from './payment-session/payment-session.service';
import { RefundLineService } from './refund-line/refund-line.service';
import { RefundReasonService } from './refund-reason/refund-reason.service';
import { RefundService } from './refund/refund.service';

/** One plain id column, for both ORMs. */
function IdColumn(): PropertyDecorator {
	return (prototype, name) => {
		Column({ type: 'varchar', nullable: true })(prototype, name);
		Property({ type: 'string', nullable: true })(prototype, name as string);
	};
}

/** The one table every service writes here: every id a payment row holds, and one relation (a reason's parent). */
@Entity('payment_reference_fixture')
@MikroEntity({ tableName: 'payment_reference_fixture' })
class ReferencingRow {
	@PrimaryColumn({ type: 'varchar' })
	@PrimaryKey({ type: 'string' })
	id!: string;

	@IdColumn()
	tenantId?: string | null;

	@IdColumn()
	cartId?: string | null;

	@IdColumn()
	claimId?: string | null;

	@IdColumn()
	fxRateId?: string | null;

	@IdColumn()
	orderId?: string | null;

	@IdColumn()
	orderLineId?: string | null;

	@IdColumn()
	paymentMethodTokenId?: string | null;

	@IdColumn()
	returnId?: string | null;

	@IdColumn()
	parentId?: string | null;

	@ManyToOne(() => ReferencingRow)
	@JoinColumn({ name: 'parentId' })
	parent?: ReferencingRow;
}

const target = (tableName: string) =>
	new EntitySchema<any>({
		name: tableName,
		tableName,
		columns: { id: { type: 'varchar', primary: true }, tenantId: { type: 'varchar', nullable: true } }
	});

const targets = [
	'commerce_cart',
	'exchange_rate',
	'order',
	'order_claim',
	'order_line',
	'order_return',
	'payment_method_token'
].map(target);

type Service = PaymentScopedCrudService<any>;
type Build = (typeOrm: any, mikroOrm: any) => Service;

const none = {} as never;
const collections: Build = (typeOrm, mikroOrm) => new PaymentCollectionService(typeOrm, mikroOrm);
const sessions: Build = (typeOrm, mikroOrm) => new PaymentSessionService(typeOrm, mikroOrm, none, none, none);
const refunds: Build = (typeOrm, mikroOrm) => new RefundService(typeOrm, mikroOrm, none, none, none, none, none);
const refundLines: Build = (typeOrm, mikroOrm) => new RefundLineService(typeOrm, mikroOrm);
const refundReasons: Build = (typeOrm, mikroOrm) => new RefundReasonService(typeOrm, mikroOrm);

const REFERENCES = [
	{ row: 'a collection', build: collections, member: 'orderId', table: 'order' },
	{ row: 'a collection', build: collections, member: 'cartId', table: 'commerce_cart' },
	{ row: 'a collection', build: collections, member: 'fxRateId', table: 'exchange_rate' },
	{ row: 'a session', build: sessions, member: 'paymentMethodTokenId', table: 'payment_method_token' },
	{ row: 'a refund', build: refunds, member: 'orderId', table: 'order' },
	{ row: 'a refund', build: refunds, member: 'returnId', table: 'order_return' },
	{ row: 'a refund', build: refunds, member: 'claimId', table: 'order_claim' },
	{ row: 'a refund line', build: refundLines, member: 'orderLineId', table: 'order_line' },
	{ row: 'a refund reason', build: refundReasons, member: 'parentId', table: 'payment_reference_fixture' }
];

describe.each(['typeorm', 'mikro-orm'] as const)('What a payment row points at, on the %s branch', (ormType) => {
	let dataSource: DataSource;
	let orm: MikroORM<BetterSqliteDriver>;

	beforeAll(async () => {
		dataSource = new DataSource({
			type: 'better-sqlite3',
			database: ':memory:',
			entities: [ReferencingRow, ...targets],
			synchronize: true
		});
		await dataSource.initialize();
		orm = await MikroORM.init<BetterSqliteDriver>({
			driver: BetterSqliteDriver,
			dbName: ':memory:',
			entities: [ReferencingRow],
			allowGlobalContext: true
		});
		await orm.schema.createSchema();
	});

	afterAll(async () => {
		await dataSource?.destroy();
		await orm?.close(true);
	});

	beforeEach(() => {
		mockCaller.tenantId = 'tenant-a';
		jest.spyOn(CrudService.prototype, 'ormType', 'get').mockReturnValue(ormType as never);
		// The kernel logs a refused write before it answers it.
		jest.spyOn(console, 'error').mockImplementation(() => undefined);
	});

	afterEach(() => jest.restoreAllMocks());

	const serviceOf = (build: Build) =>
		build(
			dataSource.getRepository(ReferencingRow),
			new MikroOrmBaseEntityRepository<ReferencingRow>(orm.em.fork() as never, ReferencingRow)
		);

	/** A row of a tenant, or of none, where the checks read it: on TypeORM, under either ORM. */
	const rowOf = async (table: string, tenantId: string | null) => {
		const id = randomUUID();
		await dataSource.getRepository<any>(table).insert({ id, tenantId });

		return id;
	};

	const stored = async (id: string): Promise<any> => {
		if (ormType === 'typeorm') {
			return dataSource.getRepository(ReferencingRow).findOneBy({ id });
		}
		return orm.em.fork().findOne(ReferencingRow, { id });
	};

	/** The two ways an id reaches a row: with the row itself, or as a change to one that stands. */
	const writes: Array<{ verb: string; write: (service: Service, id: string, values: object) => Promise<unknown> }> = [
		{
			verb: 'created',
			write: (service, id, values) => service.create({ id, tenantId: 'tenant-a', ...values })
		},
		{
			verb: 'updated',
			write: async (service, id, values) => {
				await service.create({ id, tenantId: 'tenant-a' });
				await service.update(id, values);
			}
		}
	];

	describe.each(writes)('$verb', ({ write }) => {
		let id: string;

		beforeEach(() => {
			id = randomUUID();
		});

		it.each(REFERENCES)('refuses $member of another tenant on $row', async ({ build, member, table }) => {
			const foreign = await rowOf(table, 'tenant-b');

			await expect(write(serviceOf(build), id, { [member]: foreign })).rejects.toBeInstanceOf(ForbiddenException);

			expect((await stored(id))?.[member] ?? null).toBeNull();
		});

		it.each(
			REFERENCES.flatMap((reference) => [
				{ ...reference, tenantId: 'tenant-a' },
				{ ...reference, tenantId: null }
			])
		)('stores $member of a row of $tenantId on $row', async ({ build, member, table, tenantId }) => {
			const referenceId = await rowOf(table, tenantId);

			await write(serviceOf(build), id, { [member]: referenceId });

			expect((await stored(id))[member]).toBe(referenceId);
		});

		it('stores a row that points at nothing', async () => {
			await write(serviceOf(collections), id, { orderId: null });

			expect(await stored(id)).toMatchObject({ tenantId: 'tenant-a', orderId: null });
		});

		it('checks nothing with no signed-in user', async () => {
			const foreign = await rowOf('order', 'tenant-b');
			mockCaller.tenantId = null;

			await write(serviceOf(collections), id, { orderId: foreign });

			expect((await stored(id)).orderId).toBe(foreign);
		});
	});
});

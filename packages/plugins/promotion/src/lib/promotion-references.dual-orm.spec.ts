/**
 * The rows a promotion row points at, held to the caller's tenant on both ORMs.
 *
 * The promotion services extend the kernel's plain `CrudService`, which checks nothing a payload points at: a caller
 * could store the channel, the customer, the order or the promotion of another tenant on a row of its own. The check
 * sits in their shared base, so it is asserted through the services' own `create` and `update`; a movement of a gift
 * card is written on its transaction's manager, past that base, and is asserted through `append`.
 *
 * The services, the kernel's CRUD base, the two ownership checks and both databases are real. The row is one fixture
 * table shared by the services: the production entities reach the whole application graph and cannot be mapped here.
 */
const mockCaller = { tenantId: null as string | null };

jest.mock('@gauzy/core', () => {
	const decorator = () => () => undefined;

	class BaseEntity {}

	return {
		...jest.requireActual('@gauzy/core/src/lib/money/decimal'),
		CrudService: jest.requireActual('@gauzy/core/src/lib/core/crud/crud.service').CrudService,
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
		MultiORMOneToOne: decorator,
		MultiORMOneToMany: decorator,
		MultiORMManyToOne: decorator,
		VersionedColumn: decorator,
		JsonColumn: decorator,
		JsonArrayColumn: decorator,
		IsSecret: decorator,
		ColumnNumericTransformerPipe: class {},
		Money: jest.requireActual('@gauzy/core/src/lib/money/money').Money,
		BaseEvent: class {},
		EventBus: class {},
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
import { GiftCardTransaction } from './gift-card-transaction/gift-card-transaction.entity';
import { GiftCardTransactionService } from './gift-card-transaction/gift-card-transaction.service';
import { TenantScopedCrudService } from './shared/tenant-scoped-crud.service';

/** One plain id column, for both ORMs. */
function IdColumn(): PropertyDecorator {
	return (prototype, name) => {
		Column({ type: 'varchar', nullable: true })(prototype, name);
		Property({ type: 'string', nullable: true })(prototype, name as string);
	};
}

/** The one table written here: every plain id a promotion row holds, and one relation (the promotion of a coupon). */
@Entity('promotion_reference_fixture')
@MikroEntity({ tableName: 'promotion_reference_fixture' })
class ReferencingRow {
	@PrimaryColumn({ type: 'varchar' })
	@PrimaryKey({ type: 'string' })
	id!: string;

	@IdColumn()
	tenantId?: string | null;

	@IdColumn()
	cartId?: string | null;

	@IdColumn()
	channelId?: string | null;

	@IdColumn()
	customerGroupId?: string | null;

	@IdColumn()
	customerId?: string | null;

	@IdColumn()
	orderId?: string | null;

	@IdColumn()
	sellerId?: string | null;

	@IdColumn()
	promotionId?: string | null;

	@ManyToOne(() => ReferencingRow)
	@JoinColumn({ name: 'promotionId' })
	promotion?: ReferencingRow;
}

const target = (tableName: string) =>
	new EntitySchema<any>({
		name: tableName,
		tableName,
		columns: { id: { type: 'varchar', primary: true }, tenantId: { type: 'varchar', nullable: true } }
	});

const targets = ['channel', 'commerce_cart', 'contact_group', 'order', 'organization_contact', 'seller'].map(target);

const Movement = new EntitySchema<any>({
	name: 'GiftCardTransaction',
	target: GiftCardTransaction,
	tableName: 'gift_card_transaction',
	columns: {
		id: { type: 'varchar', primary: true, generated: 'uuid' },
		tenantId: { type: 'varchar', nullable: true },
		giftCardId: { type: 'varchar', nullable: true },
		orderId: { type: 'varchar', nullable: true },
		amount: { type: 'varchar', nullable: true }
	}
});

/** The base every service of the package extends, over the fixture row. */
class ReferencingRowService extends TenantScopedCrudService<any> {}

const REFERENCES = [
	{ member: 'cartId', table: 'commerce_cart' },
	{ member: 'channelId', table: 'channel' },
	{ member: 'customerGroupId', table: 'contact_group' },
	{ member: 'customerId', table: 'organization_contact' },
	{ member: 'orderId', table: 'order' },
	{ member: 'sellerId', table: 'seller' },
	{ member: 'promotionId', table: 'promotion_reference_fixture' }
];

describe.each(['typeorm', 'mikro-orm'] as const)('What a promotion row points at, on the %s branch', (ormType) => {
	let dataSource: DataSource;
	let orm: MikroORM<BetterSqliteDriver>;

	beforeAll(async () => {
		dataSource = new DataSource({
			type: 'better-sqlite3',
			database: ':memory:',
			entities: [ReferencingRow, Movement, ...targets],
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

	const rows = () =>
		new ReferencingRowService(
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
	const writes: Array<{
		verb: string;
		write: (service: ReferencingRowService, id: string, values: object) => Promise<unknown>;
	}> = [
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

		it.each(REFERENCES)('refuses $member of another tenant on a row', async ({ member, table }) => {
			const foreign = await rowOf(table, 'tenant-b');

			await expect(write(rows(), id, { [member]: foreign })).rejects.toBeInstanceOf(ForbiddenException);

			expect((await stored(id))?.[member] ?? null).toBeNull();
		});

		it.each(
			REFERENCES.flatMap((reference) => [
				{ ...reference, tenantId: 'tenant-a' },
				{ ...reference, tenantId: null }
			])
		)('stores $member of a row of $tenantId on a row', async ({ member, table, tenantId }) => {
			const referenceId = await rowOf(table, tenantId);

			await write(rows(), id, { [member]: referenceId });

			expect((await stored(id))[member]).toBe(referenceId);
		});

		it('stores a row that points at nothing', async () => {
			await write(rows(), id, { orderId: null });

			expect(await stored(id)).toMatchObject({ tenantId: 'tenant-a', orderId: null });
		});

		it('checks nothing with no signed-in user', async () => {
			const foreign = await rowOf('order', 'tenant-b');
			mockCaller.tenantId = null;

			await write(rows(), id, { orderId: foreign });

			expect((await stored(id)).orderId).toBe(foreign);
		});
	});

	describe('a movement of a gift card, on the transaction of its card', () => {
		const append = (orderId: string | null) => {
			const ledger = new GiftCardTransactionService(
				dataSource.getRepository(GiftCardTransaction) as never,
				undefined as never
			);
			const movement: any = { giftCardId: 'card-1', orderId, amount: '-5', balanceAfter: '5', type: 'REDEEM' };

			return dataSource.manager.transaction((manager) => ledger.append(movement, manager));
		};
		const movements = () => dataSource.getRepository<any>(GiftCardTransaction).find();

		beforeEach(() => dataSource.getRepository(GiftCardTransaction).clear());

		it('is refused when its order is of another tenant', async () => {
			const foreign = await rowOf('order', 'tenant-b');

			await expect(append(foreign)).rejects.toBeInstanceOf(ForbiddenException);

			expect(await movements()).toEqual([]);
		});

		it.each(['tenant-a', null])('is written when its order is of %s', async (tenantId) => {
			const orderId = await rowOf('order', tenantId);

			await append(orderId);

			expect(await movements()).toMatchObject([{ orderId, tenantId: 'tenant-a' }]);
		});

		it('is written with no order', async () => {
			await append(null);

			expect(await movements()).toMatchObject([{ orderId: null, amount: '-5' }]);
		});
	});
});

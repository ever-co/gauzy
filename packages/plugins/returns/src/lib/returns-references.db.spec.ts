/**
 * What a claim, an exchange and a return point at, against a real database holding two tenants.
 *
 * The order of a claim and of an exchange, the order line of a replacement and the shipping option of a return are no
 * relations, so no check of the platform saw them. A claim or an exchange was stored before its lines were matched
 * against the order, so a refused request still left a row that held the order of another tenant.
 *
 * The services, the ownership check and the SQLite database are real; `@gauzy/core` is doubled at the module boundary
 * for the reason the package's other suites give.
 */
const mockCaller = { tenantId: 'tenant-a' as string | null };

jest.mock('@gauzy/core', () => {
	const { assertPlainReferencesNotForeign } = jest.requireActual(
		'@gauzy/core/src/lib/core/crud/plain-reference-ownership.helper'
	);
	const decorator = () => () => undefined;

	class BaseEntity {}

	class TenantAwareCrudService {
		constructor(protected readonly typeOrmRepository: any) {}

		async create(entity: any): Promise<any> {
			return this.typeOrmRepository.save(this.typeOrmRepository.create(entity));
		}

		async update(id: any, partial: any): Promise<any> {
			return this.typeOrmRepository.update(id, partial);
		}

		async findOneByIdString(id: any): Promise<any> {
			return this.typeOrmRepository.findOneByOrFail({ id });
		}
	}

	return {
		assertPlainReferencesNotForeign,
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
		ColumnNumericTransformerPipe: class {},
		MultiORMEnum: { TypeORM: 'typeorm', MikroORM: 'mikro-orm' },
		ApiErrorCode: {},
		ApiException: class {},
		BaseEvent: class {},
		EventBus: class {},
		EventOutboxService: class {},
		SequenceService: class {},
		Warehouse: class {},
		commitVersionedUpdate: async () => undefined,
		Money: jest.requireActual('@gauzy/core/src/lib/money/money').Money,
		RequestContext: {
			currentTenantId: () => mockCaller.tenantId,
			currentOrganizationId: () => 'organization-a'
		}
	};
});

import { DataSource, EntitySchema, EntitySchemaColumnOptions } from 'typeorm';
import { OrderClaim } from './order-claim/order-claim.entity';
import { OrderClaimService } from './order-claim/order-claim.service';
import { OrderExchangeLine } from './order-exchange-line/order-exchange-line.entity';
import { OrderExchangeLineService } from './order-exchange-line/order-exchange-line.service';
import { OrderExchange } from './order-exchange/order-exchange.entity';
import { OrderExchangeService } from './order-exchange/order-exchange.service';
import { OrderReturn } from './order-return/order-return.entity';
import { OrderReturnService } from './order-return/order-return.service';

const id: EntitySchemaColumnOptions = { primary: true, type: 'varchar', generated: 'uuid' };
const text: EntitySchemaColumnOptions = { type: 'varchar', nullable: true };
const flag: EntitySchemaColumnOptions = { type: 'boolean', nullable: true };
const scope = { tenantId: text, organizationId: text };

const schema = (
	name: string,
	tableName: string,
	columns: Record<string, EntitySchemaColumnOptions> = {},
	target?: new () => unknown
) => new EntitySchema<any>({ name, target, tableName, columns: { id, ...scope, ...columns } });

const request = { number: text, status: text, currency: text, orderId: text, returnId: text };

const schemas = [
	schema('Order', 'order'),
	schema('OrderLine', 'order_line'),
	schema('ShippingOption', 'shipping_option'),
	schema('OrderClaim', 'order_claim', { ...request, type: text }, OrderClaim),
	schema('OrderExchange', 'order_exchange', { ...request, allowBackorder: flag }, OrderExchange),
	schema('OrderReturn', 'order_return', { ...request, shippingOptionId: text }, OrderReturn),
	schema(
		'OrderExchangeLine',
		'order_exchange_line',
		{
			exchangeId: text,
			orderLineId: text,
			variantId: text,
			quantity: text,
			unitPrice: text,
			note: text,
			deletedAt: { type: 'datetime', nullable: true, deleteDate: true }
		},
		OrderExchangeLine
	)
];

describe('A claim, an exchange and a return point only at rows the tenant may use', () => {
	let dataSource: DataSource;
	let claims: OrderClaimService;
	let exchanges: OrderExchangeService;
	let exchangeLines: OrderExchangeLineService;
	let returns: OrderReturnService;
	let allocateNumber: jest.Mock;

	const rows = (name: string) => dataSource.getRepository<any>(name) as any;
	const replacement = { variantId: 'variant-1', quantity: '1', unitPrice: '5' };
	const storedExchange = () =>
		rows('OrderExchange').save({
			tenantId: 'tenant-a',
			organizationId: 'organization-a',
			status: 'OPEN',
			currency: 'USD',
			orderId: 'order-1'
		});
	const storedLine = async () =>
		rows('OrderExchangeLine').save({
			...replacement,
			tenantId: 'tenant-a',
			organizationId: 'organization-a',
			exchangeId: (await storedExchange()).id
		});

	const writes = [
		{
			name: 'the order of a claim',
			table: 'OrderClaim',
			column: 'orderId',
			names: 'Order',
			write: async (value: string) =>
				claims.create({ orderId: value, currency: 'USD', lines: [{ variantId: 'variant-1' }] } as any)
		},
		{
			name: 'the order of an exchange',
			table: 'OrderExchange',
			column: 'orderId',
			names: 'Order',
			write: async (value: string) =>
				exchanges.create({ orderId: value, currency: 'USD', lines: [replacement] } as any)
		},
		{
			name: 'the shipping option of a return',
			table: 'OrderReturn',
			column: 'shippingOptionId',
			names: 'ShippingOption',
			write: async (value: string) =>
				returns.create({
					orderId: 'order-1',
					shippingOptionId: value,
					currency: 'USD',
					lines: [{ orderLineId: 'line-1', quantity: '1' }]
				} as any)
		},
		{
			name: 'the order line of a replaced line set',
			table: 'OrderExchangeLine',
			column: 'orderLineId',
			names: 'OrderLine',
			write: async (value: string) =>
				exchangeLines.replaceLines((await storedExchange()).id, [{ ...replacement, orderLineId: value }] as any)
		},
		{
			name: 'the order line of an added line',
			table: 'OrderExchangeLine',
			column: 'orderLineId',
			names: 'OrderLine',
			write: async (value: string) =>
				exchangeLines.create({
					...replacement,
					exchangeId: (await storedExchange()).id,
					orderLineId: value
				} as any)
		},
		{
			name: 'the order line of a changed line',
			table: 'OrderExchangeLine',
			column: 'orderLineId',
			names: 'OrderLine',
			write: async (value: string) => exchangeLines.update((await storedLine()).id, { orderLineId: value })
		}
	];

	const stored = async (table: string, column: string) =>
		(await rows(table).find())
			.map((row: any) => row[column])
			.filter((value: unknown) => value && value !== 'order-1');

	beforeEach(async () => {
		mockCaller.tenantId = 'tenant-a';
		dataSource = new DataSource({
			type: 'better-sqlite3',
			database: ':memory:',
			entities: schemas,
			synchronize: true
		});
		await dataSource.initialize();

		allocateNumber = jest.fn(async () => ({ value: 1, formatted: '1' }));
		const sequence: any = { allocate: allocateNumber, next: allocateNumber };
		const orders: any = { getFulfilledLines: async () => [] };
		const lines: any = { replaceLines: async () => [], assertReturnable: async () => undefined };
		const outbox: any = { append: async () => undefined, write: async () => undefined };

		claims = new OrderClaimService(rows('OrderClaim'), undefined as any, undefined as any, lines, sequence);
		exchangeLines = new OrderExchangeLineService(
			rows('OrderExchangeLine'),
			undefined as any,
			rows('OrderExchange'),
			orders
		);
		exchanges = new OrderExchangeService(
			rows('OrderExchange'),
			undefined as any,
			lines,
			undefined as any,
			sequence
		);
		returns = new OrderReturnService(rows('OrderReturn'), undefined as any, lines, sequence, outbox);
		jest.spyOn(returns as any, 'announce').mockResolvedValue(undefined);
	});

	afterEach(async () => {
		if (dataSource?.isInitialized) {
			await dataSource.destroy();
		}
	});

	it.each(writes)('refuses a row of another tenant as $name', async ({ table, column, names, write }) => {
		const foreign = await rows(names).save({ tenantId: 'tenant-b' });

		await expect(write(foreign.id)).rejects.toThrow('A related record belongs to another tenant');

		expect(allocateNumber).not.toHaveBeenCalled();
		expect(await stored(table, column)).toEqual([]);
	});

	it.each(
		writes.flatMap((write) => [
			{ ...write, tenantId: 'tenant-a' },
			{ ...write, tenantId: null }
		])
	)('stores a row of $tenantId as $name', async ({ table, column, names, tenantId, write }) => {
		const row = await rows(names).save({ tenantId });

		await write(row.id);

		expect(await stored(table, column)).toEqual([row.id]);
	});

	it.each(writes)('checks nothing for $name when no tenant is calling', async ({ table, column, names, write }) => {
		const foreign = await rows(names).save({ tenantId: 'tenant-b' });
		const readsTheTenant = jest.spyOn(rows('OrderExchange'), 'findOne');
		mockCaller.tenantId = null;
		readsTheTenant.mockImplementation(async () => ({ id: 'exchange-1', status: 'OPEN', currency: 'USD' }));

		await write(foreign.id);

		expect(await stored(table, column)).toEqual([foreign.id]);
	});
});

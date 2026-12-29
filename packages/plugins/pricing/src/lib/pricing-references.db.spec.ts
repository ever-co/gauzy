/**
 * What a price list and a price point at, against a real database holding two tenants.
 *
 * The channel, the region and the contact group of a list and the unit of a price are no relations, so no check of the
 * platform saw them: a caller could store the row of another tenant in one.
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
		ProductVariantPrice: class {},
		ColumnIndex: decorator,
		MultiORMColumn: decorator,
		MultiORMEntity: decorator,
		MultiORMManyToOne: decorator,
		MultiORMOneToMany: decorator,
		VersionedColumn: decorator,
		JsonColumn: decorator,
		ColumnNumericTransformerPipe: class {},
		MultiORMEnum: { TypeORM: 'typeorm', MikroORM: 'mikro-orm' },
		Money: jest.requireActual('@gauzy/core/src/lib/money/money').Money,
		RequestContext: {
			currentTenantId: () => mockCaller.tenantId,
			currentOrganizationId: () => 'organization-a',
			hasRoles: () => false
		}
	};
});

import { ForbiddenException } from '@nestjs/common';
import { DataSource, EntitySchema, EntitySchemaColumnOptions } from 'typeorm';
import { PriceList } from './price-list/price-list.entity';
import { PriceListService } from './price-list/price-list.service';
import { ProductPrice } from './product-price/product-price.entity';
import { ProductPriceService } from './product-price/product-price.service';

const id: EntitySchemaColumnOptions = { primary: true, type: 'varchar', generated: 'uuid' };
const text: EntitySchemaColumnOptions = { type: 'varchar', nullable: true };
const moment: EntitySchemaColumnOptions = { type: 'datetime', nullable: true };
const scope = { tenantId: text, organizationId: text };

const named = (name: string, tableName: string) =>
	new EntitySchema<any>({ name, tableName, columns: { id, ...scope } });

const schemas = [
	named('Channel', 'channel'),
	named('Region', 'region'),
	named('ContactGroup', 'contact_group'),
	named('Unit', 'unit'),
	new EntitySchema<any>({
		name: 'PriceList',
		target: PriceList,
		tableName: 'price_list',
		columns: {
			id,
			...scope,
			name: text,
			code: text,
			type: text,
			status: text,
			currency: text,
			priority: { type: 'int', nullable: true },
			channelId: text,
			customerGroupId: text,
			regionId: text,
			startsAt: moment,
			endsAt: moment
		}
	}),
	new EntitySchema<any>({
		name: 'ProductPrice',
		target: ProductPrice,
		tableName: 'product_price',
		columns: {
			id,
			...scope,
			variantId: text,
			priceListId: text,
			currency: text,
			amount: text,
			computeMode: text,
			percent: text,
			baseSource: text,
			basePriceListId: text,
			roundTo: text,
			unitId: text,
			minQuantity: text,
			maxQuantity: text,
			costAmount: text,
			minMarginPercent: text,
			status: text,
			startsAt: moment,
			endsAt: moment
		}
	})
];

describe('Pricing rows point only at rows the tenant may use', () => {
	let dataSource: DataSource;
	let lists: PriceListService;
	let prices: ProductPriceService;

	const rows = (name: string) => dataSource.getRepository<any>(name) as any;
	const price = (unitId: string | null) => ({ variantId: 'variant-1', currency: 'USD', amount: '10', unitId }) as any;
	const storedList = () => rows('PriceList').save({ ...ownScope, name: 'Retail', code: 'RETAIL', status: 'DRAFT' });
	const storedPrice = () => rows('ProductPrice').save({ ...ownScope, ...price(null), computeMode: 'AMOUNT' });
	const ownScope = { tenantId: 'tenant-a', organizationId: 'organization-a' };

	const listWrites = [
		{ column: 'channelId', names: 'Channel' },
		{ column: 'regionId', names: 'Region' },
		{ column: 'customerGroupId', names: 'ContactGroup' }
	].flatMap(({ column, names }) => [
		{
			name: `the ${column} of a new list`,
			table: 'PriceList',
			column,
			names,
			write: async (value: string | null) =>
				lists.createOne({ name: 'Retail', code: 'RETAIL', type: 'SALE', [column]: value } as any)
		},
		{
			name: `the ${column} of a changed list`,
			table: 'PriceList',
			column,
			names,
			write: async (value: string | null) => lists.updateOne((await storedList()).id, { [column]: value } as any)
		}
	]);

	const priceWrites = [
		{
			name: 'the unit of a new price',
			write: async (value: string | null) => prices.createOne(price(value))
		},
		{
			name: 'the unit of a changed price',
			write: async (value: string | null) =>
				prices.updateOne((await storedPrice()).id, { unitId: value, amount: '11' } as any)
		},
		{
			name: 'the unit of a price of an atomic batch',
			write: async (value: string | null) => prices.bulkUpsert({ items: [price(value)], atomic: true })
		}
	].map((write) => ({ ...write, table: 'ProductPrice', column: 'unitId', names: 'Unit' }));

	const writes = [...listWrites, ...priceWrites];
	const stored = async (table: string, column: string) =>
		(await rows(table).find()).map((row: any) => row[column]).filter(Boolean);

	beforeEach(async () => {
		mockCaller.tenantId = 'tenant-a';
		dataSource = new DataSource({
			type: 'better-sqlite3',
			database: ':memory:',
			entities: schemas,
			synchronize: true
		});
		await dataSource.initialize();
		prices = new ProductPriceService(rows('ProductPrice'), undefined as any, undefined as any, undefined as any);
		lists = new PriceListService(rows('PriceList'), undefined as any, prices);
	});

	afterEach(async () => {
		if (dataSource?.isInitialized) {
			await dataSource.destroy();
		}
	});

	it.each(writes)('refuses a row of another tenant as $name', async ({ table, column, names, write }) => {
		const foreign = await rows(names).save({ tenantId: 'tenant-b' });

		await expect(write(foreign.id)).rejects.toThrow('A related record belongs to another tenant');

		expect(await stored(table, column)).toEqual([]);
	});

	it('reports a row of a batch whose unit belongs to another tenant, and writes the others', async () => {
		const foreign = await rows('Unit').save({ tenantId: 'tenant-b' });
		const own = await rows('Unit').save({ tenantId: 'tenant-a' });

		const result = await prices.bulkUpsert({
			items: [price(foreign.id), { ...price(own.id), variantId: 'variant-2' }]
		});

		expect(result.failed).toMatchObject([
			{ index: 0, message: expect.stringContaining('A related record belongs to another tenant') }
		]);
		expect(await stored('ProductPrice', 'unitId')).toEqual([own.id]);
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

	it.each(writes)('stores no reference as $name', async ({ table, column, write }) => {
		await write(null);

		expect(await stored(table, column)).toEqual([]);
	});

	it('leaves a stored unit alone when a batch row does not state it', async () => {
		const foreign = await rows('Unit').save({ tenantId: 'tenant-b' });
		const row = await rows('ProductPrice').save({ ...ownScope, ...price(foreign.id), computeMode: 'AMOUNT' });

		const result = await prices.bulkUpsert({ items: [{ id: row.id, currency: 'USD', amount: '12' } as any] });

		expect(result.failed).toEqual([]);
		expect(await rows('ProductPrice').findOneBy({ id: row.id })).toMatchObject({
			amount: '12.000000',
			unitId: foreign.id
		});
	});

	it('checks nothing when no tenant is calling', async () => {
		const foreign = await rows('Channel').save({ tenantId: 'tenant-b' });
		mockCaller.tenantId = null;

		const list = await lists.createOne({
			name: 'Retail',
			code: 'RETAIL',
			type: 'SALE',
			channelId: foreign.id
		} as any);

		expect(list.channelId).toBe(foreign.id);
	});

	it('answers a foreign channel as the platform answers a foreign relation', async () => {
		const foreign = await rows('Channel').save({ tenantId: 'tenant-b' });

		await expect(
			lists.createOne({ name: 'Retail', code: 'RETAIL', type: 'SALE', channelId: foreign.id } as any)
		).rejects.toBeInstanceOf(ForbiddenException);
	});
});

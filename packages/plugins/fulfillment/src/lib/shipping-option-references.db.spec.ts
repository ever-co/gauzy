/**
 * What a shipping option points at without a relation, against a real database holding two tenants.
 *
 * The channel and the region an option is offered in, and its tax class, are no relations, so no check of the platform
 * saw them: `/shipping-options` and its GraphQL twins stored a row of another tenant in one as given.
 *
 * The service, the ownership check, the conditional write and the SQLite database are real; `@gauzy/core` is doubled
 * at the module boundary for the reason the package's other suites give.
 */
const mockCaller = { tenantId: 'tenant-a' as string | null };

jest.mock('@gauzy/core', () => {
	const { assertPlainReferencesNotForeign } = jest.requireActual(
		'@gauzy/core/src/lib/core/crud/plain-reference-ownership.helper'
	);
	const { commitVersionedUpdate } = jest.requireActual('@gauzy/core/src/lib/concurrency/versioned-write');
	const decorator = () => () => undefined;

	class BaseEntity {}

	class TenantAwareCrudService {
		constructor(protected readonly typeOrmRepository: any) {}

		async create(entity: any): Promise<any> {
			return this.typeOrmRepository.save(this.typeOrmRepository.create(entity));
		}

		async update(criteria: any, partial: any): Promise<any> {
			return this.typeOrmRepository.update(criteria, partial);
		}

		async find(options: any): Promise<any[]> {
			return this.typeOrmRepository.find(options);
		}

		async findAll(options: any): Promise<any> {
			const items = await this.typeOrmRepository.find(options);

			return { items, total: items.length };
		}

		async findOneByIdString(id: string): Promise<any> {
			return this.typeOrmRepository.findOneBy({ id });
		}

		async findOneOrFailByWhereOptions(): Promise<any> {
			return { success: false };
		}
	}

	return {
		assertPlainReferencesNotForeign,
		commitVersionedUpdate,
		TenantAwareCrudService,
		BaseEntity,
		TenantBaseEntity: BaseEntity,
		TenantOrganizationBaseEntity: BaseEntity,
		MikroOrmBaseEntityRepository: class {},
		ColumnIndex: decorator,
		MultiORMColumn: decorator,
		MultiORMEntity: decorator,
		MultiORMOneToMany: decorator,
		MultiORMManyToOne: decorator,
		JsonColumn: decorator,
		VersionedColumn: decorator,
		ColumnNumericTransformerPipe: class {},
		RequestContext: {
			currentTenantId: () => mockCaller.tenantId,
			currentOrganizationId: () => 'organization-a'
		}
	};
});

import { ShippingPriceType } from '@gauzy/contracts';
import { DataSource, EntitySchema, EntitySchemaColumnOptions } from 'typeorm';
import { ShippingOptionService } from './shipping-option/shipping-option.service';

const id: EntitySchemaColumnOptions = { primary: true, type: 'varchar', generated: 'uuid' };
const text: EntitySchemaColumnOptions = { type: 'varchar', nullable: true };
const references = [
	{ column: 'channelId', names: 'Channel' },
	{ column: 'regionId', names: 'Region' },
	{ column: 'taxCategoryId', names: 'TaxCategory' }
];

const schema = (name: string, tableName: string, columns: Record<string, EntitySchemaColumnOptions> = {}) =>
	new EntitySchema<any>({
		name,
		tableName,
		columns: { id, tenantId: text, organizationId: text, ...columns }
	});

const schemas = [
	schema('Channel', 'channel'),
	schema('Region', 'region'),
	schema('TaxCategory', 'tax_category'),
	schema('ShippingOption', 'shipping_option', {
		code: text,
		name: text,
		priceType: text,
		amount: text,
		currency: text,
		version: { type: 'int', default: 1 },
		...Object.fromEntries(references.map(({ column }) => [column, text]))
	})
];

describe('A shipping option points only at rows the tenant may use', () => {
	let dataSource: DataSource;
	let options: ShippingOptionService;

	const rows = (name: string) => dataSource.getRepository<any>(name) as any;
	const flat = {
		code: 'STANDARD',
		name: 'Standard',
		priceType: ShippingPriceType.FLAT,
		amount: '5',
		currency: 'USD'
	};

	const writes = references.flatMap(({ column, names }) => [
		{
			name: `the ${column} of a new option`,
			column,
			names,
			write: async (value: string) => options.create({ ...flat, [column]: value } as any)
		},
		{
			name: `the changed ${column} of an option`,
			column,
			names,
			write: async (value: string) => {
				const option = await rows('ShippingOption').save({ ...flat, tenantId: 'tenant-a' });

				return options.update(option.id, { [column]: value });
			}
		}
	]);

	const stored = async (column: string) =>
		(await rows('ShippingOption').find()).map((row: any) => row[column]).filter(Boolean);

	beforeEach(async () => {
		mockCaller.tenantId = 'tenant-a';
		dataSource = new DataSource({
			type: 'better-sqlite3',
			database: ':memory:',
			entities: schemas,
			synchronize: true
		});
		await dataSource.initialize();
		options = new ShippingOptionService(rows('ShippingOption'), undefined as any);
	});

	afterEach(async () => {
		if (dataSource?.isInitialized) {
			await dataSource.destroy();
		}
	});

	it.each(writes)('refuses a row of another tenant as $name', async ({ column, names, write }) => {
		const foreign = await rows(names).save({ tenantId: 'tenant-b' });

		await expect(write(foreign.id)).rejects.toThrow('A related record belongs to another tenant');

		expect(await stored(column)).toEqual([]);
	});

	it.each(
		writes.flatMap((write) => [
			{ ...write, tenantId: 'tenant-a' },
			{ ...write, tenantId: null }
		])
	)('stores a row of $tenantId as $name', async ({ column, names, tenantId, write }) => {
		const row = await rows(names).save({ tenantId });

		await write(row.id);

		expect(await stored(column)).toEqual([row.id]);
	});

	it.each(writes)('checks nothing for $name when no tenant is calling', async ({ column, names, write }) => {
		const foreign = await rows(names).save({ tenantId: 'tenant-b' });
		mockCaller.tenantId = null;

		await write(foreign.id);

		expect(await stored(column)).toEqual([foreign.id]);
	});

	it('lets an option that already names a row of another tenant be renamed', async () => {
		const foreign = await rows('Channel').save({ tenantId: 'tenant-b' });
		const option = await rows('ShippingOption').save({ ...flat, tenantId: 'tenant-a', channelId: foreign.id });

		await options.update(option.id, { name: 'Express' });

		expect((await rows('ShippingOption').findOneBy({ id: option.id })).name).toBe('Express');
	});
});

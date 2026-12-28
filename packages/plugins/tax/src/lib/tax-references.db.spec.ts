/**
 * The region a tax rate and a tax regime apply in, against a real database holding two tenants.
 *
 * `regionId` is no relation on either row, so no check of the platform saw it: a caller could store the region of
 * another tenant in one.
 *
 * The services, the ownership check and the SQLite database are real; `@gauzy/core` is doubled at the module boundary,
 * because its barrel boots the whole application, with its CRUD base reduced to the members these calls use.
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

		async find(options: any): Promise<any> {
			return this.typeOrmRepository.find(options);
		}

		async findOneByIdString(id: string): Promise<any> {
			return this.typeOrmRepository.findOneOrFail({ where: { id } });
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
		JsonColumn: decorator,
		ColumnNumericTransformerPipe: class {},
		isUUID: () => true,
		RequestContext: {
			currentUser: () => ({ tenantId: mockCaller.tenantId }),
			currentTenantId: () => mockCaller.tenantId,
			currentOrganizationId: () => 'organization-a',
			hasRoles: () => false
		}
	};
});

import { DataSource, EntitySchema, EntitySchemaColumnOptions } from 'typeorm';
import { TaxRate } from './tax-rate/tax-rate.entity';
import { TaxRateService } from './tax-rate/tax-rate.service';
import { TaxRegime } from './tax-regime/tax-regime.entity';
import { TaxRegimeService } from './tax-regime/tax-regime.service';

const id: EntitySchemaColumnOptions = { primary: true, type: 'varchar', generated: 'uuid' };
const text: EntitySchemaColumnOptions = { type: 'varchar', nullable: true };
const moment: EntitySchemaColumnOptions = { type: 'datetime', nullable: true };
const scope = { tenantId: text, organizationId: text };
const zone = { name: text, code: text, regionId: text, startsAt: moment, endsAt: moment, deletedAt: moment };

const schemas = [
	new EntitySchema<any>({ name: 'Region', tableName: 'region', columns: { id, ...scope } }),
	new EntitySchema<any>({
		name: 'TaxRate',
		target: TaxRate,
		tableName: 'tax_rate',
		columns: { id, ...scope, ...zone, taxCategoryId: text, rate: text, direction: text, calculationBasis: text }
	}),
	new EntitySchema<any>({
		name: 'TaxRegime',
		target: TaxRegime,
		tableName: 'tax_regime',
		columns: { id, ...scope, ...zone }
	})
];

describe('A rate and a regime apply only in a region the tenant may use', () => {
	let dataSource: DataSource;
	let rates: TaxRateService;
	let regimes: TaxRegimeService;

	const rows = (name: string) => dataSource.getRepository<any>(name) as any;
	const owned = { tenantId: 'tenant-a', organizationId: 'organization-a', code: 'STANDARD' };

	const writes = [
		{
			name: 'a new rate',
			table: 'TaxRate',
			write: async (regionId: string | null) =>
				rates.create({ taxCategoryId: 'category-1', code: 'STANDARD', rate: 0.2, regionId } as any)
		},
		{
			name: 'a changed rate',
			table: 'TaxRate',
			write: async (regionId: string | null) =>
				rates.update((await rows('TaxRate').save(owned)).id, { regionId } as any)
		},
		{
			name: 'a new regime',
			table: 'TaxRegime',
			write: async (regionId: string | null) =>
				regimes.create({ name: 'Export', code: 'EXPORT', regionId } as any)
		},
		{
			name: 'a changed regime',
			table: 'TaxRegime',
			write: async (regionId: string | null) =>
				regimes.update((await rows('TaxRegime').save(owned)).id, { regionId } as any)
		}
	];

	const stored = async (table: string) =>
		(await rows(table).find()).map((row: any) => row.regionId).filter((regionId: string) => !!regionId);

	beforeEach(async () => {
		mockCaller.tenantId = 'tenant-a';
		dataSource = new DataSource({
			type: 'better-sqlite3',
			database: ':memory:',
			entities: schemas,
			synchronize: true,
			invalidWhereValuesBehavior: { null: 'sql-null', undefined: 'ignore' }
		});
		await dataSource.initialize();
		const categories: any = { findOneByIdString: async () => ({ id: 'category-1' }) };
		regimes = new TaxRegimeService(rows('TaxRegime'), undefined as any, undefined as any, rows('TaxRate'));
		rates = new TaxRateService(rows('TaxRate'), undefined as any, categories, undefined as any, regimes);
	});

	afterEach(async () => {
		if (dataSource?.isInitialized) {
			await dataSource.destroy();
		}
	});

	it.each(writes)('refuses the region of another tenant on $name', async ({ table, write }) => {
		const foreign = await rows('Region').save({ tenantId: 'tenant-b' });

		await expect(write(foreign.id)).rejects.toThrow('A related record belongs to another tenant');

		expect(await stored(table)).toEqual([]);
	});

	it.each(
		writes.flatMap((write) => [
			{ ...write, tenantId: 'tenant-a' },
			{ ...write, tenantId: null }
		])
	)('stores a region of $tenantId on $name', async ({ table, tenantId, write }) => {
		const region = await rows('Region').save({ tenantId });

		await write(region.id);

		expect(await stored(table)).toEqual([region.id]);
	});

	it.each(writes)('stores no region on $name', async ({ table, write }) => {
		await write(null);

		expect(await stored(table)).toEqual([]);
	});

	it.each(writes)('checks nothing on $name when no tenant is calling', async ({ table, write }) => {
		const foreign = await rows('Region').save({ tenantId: 'tenant-b' });
		mockCaller.tenantId = null;

		await write(foreign.id);

		expect(await stored(table)).toEqual([foreign.id]);
	});
});

/**
 * The rates a regime selects, against a real database holding two tenants.
 *
 * The membership rows are inserted on the transaction's manager. The rates were checked by organization alone, so a
 * caller whose token carries no organization could select a rate of another tenant that belongs to no organization.
 *
 * The services, the ownership check and the SQLite database are real; `@gauzy/core` is doubled at the module boundary,
 * because its barrel boots the whole application, with its CRUD base reduced to the members these calls use.
 */
jest.mock('@gauzy/core', () => {
	const { assertGraphNotForeign } = jest.requireActual('@gauzy/core/src/lib/core/crud/nested-graph-ownership.helper');
	const decorator = () => () => undefined;

	class BaseEntity {}

	class TenantAwareCrudService {
		constructor(protected readonly typeOrmRepository: any) {}

		async assertNestedGraphNotForeign(entities: any[], tenantId: any): Promise<void> {
			const { manager, metadata } = this.typeOrmRepository;
			await assertGraphNotForeign(manager, metadata, entities, tenantId);
		}

		async findOneByIdString(id: string): Promise<any> {
			return this.typeOrmRepository.findOneOrFail({ where: { id } });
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
		JsonColumn: decorator,
		ColumnNumericTransformerPipe: class {},
		isUUID: () => true,
		RequestContext: {
			currentUser: () => ({ tenantId: 'tenant-a' }),
			currentTenantId: () => 'tenant-a',
			currentOrganizationId: () => null,
			hasRole: () => false,
			hasRoles: () => false,
			hasPermission: () => false
		}
	};
});

import { ForbiddenException } from '@nestjs/common';
import { DataSource, EntitySchema, EntitySchemaColumnOptions } from 'typeorm';
import { TaxRate } from '../tax-rate/tax-rate.entity';
import { TaxRegime } from '../tax-regime/tax-regime.entity';
import { TaxRegimeService } from '../tax-regime/tax-regime.service';
import { TaxRegimeRate } from './tax-regime-rate.entity';
import { TaxRegimeRateService } from './tax-regime-rate.service';

const id: EntitySchemaColumnOptions = { primary: true, type: 'varchar', generated: 'uuid' };
const text: EntitySchemaColumnOptions = { type: 'varchar', nullable: true };
const scope = { tenantId: text, organizationId: text };

const schemas = [
	new EntitySchema<any>({ name: 'TaxRate', target: TaxRate, tableName: 'tax_rate', columns: { id, ...scope } }),
	new EntitySchema<any>({ name: 'TaxRegime', target: TaxRegime, tableName: 'tax_regime', columns: { id, ...scope } }),
	new EntitySchema<any>({
		name: 'TaxRegimeRate',
		target: TaxRegimeRate,
		tableName: 'tax_regime_rate',
		columns: { id, ...scope, taxRegimeId: text, taxRateId: text },
		relations: {
			taxRegime: { type: 'many-to-one', target: 'TaxRegime', joinColumn: { name: 'taxRegimeId' } },
			taxRate: { type: 'many-to-one', target: 'TaxRate', joinColumn: { name: 'taxRateId' } }
		}
	})
];

describe('A regime selects only rates the tenant may use', () => {
	let dataSource: DataSource;
	let service: TaxRegimeService;
	let regime: any;

	const rows = (name: string) => dataSource.getRepository<any>(name) as any;
	const selected = async () => (await rows('TaxRegimeRate').find()).map((row: any) => row.taxRateId).sort();

	beforeEach(async () => {
		dataSource = new DataSource({
			type: 'better-sqlite3',
			database: ':memory:',
			entities: schemas,
			synchronize: true,
			invalidWhereValuesBehavior: { null: 'sql-null', undefined: 'ignore' }
		});
		await dataSource.initialize();
		const memberships = new TaxRegimeRateService(rows('TaxRegimeRate'), undefined as any);
		service = new TaxRegimeService(rows('TaxRegime'), undefined as any, memberships, rows('TaxRate'));
		regime = await rows('TaxRegime').save({ tenantId: 'tenant-a' });
	});

	afterEach(async () => {
		if (dataSource?.isInitialized) {
			await dataSource.destroy();
		}
	});

	it('refuses a set that names a rate of another tenant, and leaves the set it had', async () => {
		const own = await rows('TaxRate').save({ tenantId: 'tenant-a' });
		const foreign = await rows('TaxRate').save({ tenantId: 'tenant-b' });
		await rows('TaxRegimeRate').save({ taxRegimeId: regime.id, taxRateId: own.id, tenantId: 'tenant-a' });

		await expect(service.setRates(regime.id, [foreign.id])).rejects.toBeInstanceOf(ForbiddenException);

		expect(await selected()).toEqual([own.id]);
	});

	it('selects a rate of the tenant and a rate of no tenant', async () => {
		const own = await rows('TaxRate').save({ tenantId: 'tenant-a' });
		const shared = await rows('TaxRate').save({ tenantId: null });

		await service.setRates(regime.id, [own.id, shared.id]);

		expect(await selected()).toEqual([own.id, shared.id].sort());
	});
});

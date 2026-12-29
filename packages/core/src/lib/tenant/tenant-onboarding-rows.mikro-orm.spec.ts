/**
 * 🛑 This import must stay FIRST, before any import that pulls a core service: the entity graph has to finish
 * initializing before the services (and the repositories they import) are evaluated.
 */
import '../core/entities/internal';
import { PrimaryGeneratedColumn, RelationId } from 'typeorm';
import { EntityCaseNamingStrategy, MikroORM, PrimaryKey } from '@mikro-orm/core';
import { BetterSqliteDriver } from '@mikro-orm/better-sqlite';
import { RolesEnum } from '@gauzy/contracts';
import { CrudService } from '../core/crud/crud.service';
import { MultiORMColumn, MultiORMEntity, MultiORMManyToOne } from '../core/decorators/entity';
import { MikroOrmBaseEntityRepository } from '../core/repository/mikro-orm-base-entity.repository';
import { MultiORMEnum } from '../core/utils';
import { ReportOrganizationService } from '../reports/report-organization.service';
import { RoleService } from '../role/role.service';
import { TenantSettingService } from './tenant-setting/tenant-setting.service';

/**
 * A company opened under `DB_ORM=mikro-orm` gets its roles, its settings and the reports of its organization. Each of
 * them is built with `new`, the tenant a plain row or a `tenantId` alone. MikroORM's unit of work refused such
 * instances, so nobody could open a company in this mode.
 */

const TENANT = '69000000-0000-4000-8000-00000000000a';
const ORGANIZATION = '69000000-0000-4000-8000-00000000000b';
const REPORT = '69000000-0000-4000-8000-00000000000c';

/** Decorators choose their ORM while they are applied, from `DB_ORM`. */
function mappedForMikroOrm<R>(define: () => R): R {
	const previous = process.env.DB_ORM;
	process.env.DB_ORM = MultiORMEnum.MikroORM;
	try {
		return define();
	} finally {
		if (previous === undefined) {
			delete process.env.DB_ORM;
		} else {
			process.env.DB_ORM = previous;
		}
	}
}

/** The tables with the columns these steps write, mapped as the platform maps them. */
const { Tenant, Report, Role, Setting, ReportSwitch } = mappedForMikroOrm(() => {
	abstract class Row {
		@PrimaryKey({ type: 'uuid', defaultRaw: 'gen_random_uuid()' })
		@PrimaryGeneratedColumn('uuid')
		id?: string;
	}

	@MultiORMEntity('opening_tenant')
	class OpeningTenant extends Row {}

	@MultiORMEntity('opening_report')
	class OpeningReport extends Row {}

	abstract class TenantRow extends Row {
		@MultiORMManyToOne(() => OpeningTenant, { nullable: true, onDelete: 'CASCADE' })
		tenant?: OpeningTenant;

		@RelationId((it: TenantRow) => it.tenant)
		@MultiORMColumn({ nullable: true, relationId: true })
		tenantId?: string;
	}

	@MultiORMEntity('opening_role')
	class OpeningRole extends TenantRow {
		@MultiORMColumn()
		name: string;

		@MultiORMColumn({ nullable: true })
		isSystem?: boolean;
	}

	@MultiORMEntity('opening_setting')
	class OpeningSetting extends TenantRow {
		@MultiORMColumn()
		name: string;

		@MultiORMColumn({ nullable: true })
		value?: string;

		@MultiORMColumn({ nullable: true })
		organizationId?: string;
	}

	@MultiORMEntity('opening_report_switch')
	class OpeningReportSwitch extends TenantRow {
		@MultiORMManyToOne(() => OpeningReport, { nullable: true, onDelete: 'CASCADE' })
		report?: OpeningReport;

		@MultiORMColumn({ nullable: true })
		isEnabled?: boolean;

		@MultiORMColumn({ nullable: true })
		organizationId?: string;
	}

	return {
		Tenant: OpeningTenant,
		Report: OpeningReport,
		Role: OpeningRole,
		Setting: OpeningSetting,
		ReportSwitch: OpeningReportSwitch
	};
});

describe('the rows of a new company under MikroORM', () => {
	let orm: MikroORM<BetterSqliteDriver>;

	const execute = <R>(sql: string, values: unknown[] = []): Promise<R> =>
		orm.em.getConnection().execute(sql, values as any[]) as Promise<R>;

	const repositoryOf = (entity: new () => object): any =>
		new MikroOrmBaseEntityRepository(orm.em.fork() as any, entity as any);

	const typeOrmRepository = { metadata: { tableName: 'opening' } } as any;

	beforeAll(async () => {
		orm = await MikroORM.init<BetterSqliteDriver>({
			driver: BetterSqliteDriver,
			dbName: ':memory:',
			entities: [Tenant, Report, Role, Setting, ReportSwitch],
			namingStrategy: EntityCaseNamingStrategy,
			allowGlobalContext: true
		});
		const key = 'id varchar PRIMARY KEY NOT NULL';
		const tenant = 'tenantId varchar NULL REFERENCES opening_tenant (id)';
		await execute(`CREATE TABLE opening_tenant (${key})`);
		await execute(`CREATE TABLE opening_report (${key})`);
		await execute(`CREATE TABLE opening_role (${key}, ${tenant}, name varchar NOT NULL, isSystem boolean)`);
		await execute(
			`CREATE TABLE opening_setting (${key}, ${tenant}, name varchar NOT NULL, value varchar, organizationId varchar)`
		);
		await execute(
			`CREATE TABLE opening_report_switch (
				${key}, ${tenant}, reportId varchar NULL REFERENCES opening_report (id), isEnabled boolean, organizationId varchar
			)`
		);
		await execute('INSERT INTO opening_tenant (id) VALUES (?)', [TENANT]);
		await execute('INSERT INTO opening_report (id) VALUES (?)', [REPORT]);
	});

	beforeEach(() => {
		jest.spyOn(CrudService.prototype, 'ormType', 'get').mockReturnValue(MultiORMEnum.MikroORM);
	});

	afterEach(() => jest.restoreAllMocks());

	afterAll(async () => {
		await orm?.close(true);
	});

	it('stores its roles, each with its tenant', async () => {
		const service = new RoleService(typeOrmRepository, repositoryOf(Role), {} as any);

		const roles = await service.createBulk([{ id: TENANT } as any], [RolesEnum.ADMIN, RolesEnum.EMPLOYEE]);

		expect(roles.map((role) => role.name)).toEqual([RolesEnum.ADMIN, RolesEnum.EMPLOYEE]);
		expect(() => JSON.stringify(roles)).not.toThrow();
		const stored = await execute('SELECT id, name, tenantId FROM opening_role ORDER BY name');
		expect(stored).toEqual([
			{ id: roles[0].id, name: RolesEnum.ADMIN, tenantId: TENANT },
			{ id: roles[1].id, name: RolesEnum.EMPLOYEE, tenantId: TENANT }
		]);
	});

	it('stores its settings under its own tenant, never as settings of the installation', async () => {
		const service = new TenantSettingService(typeOrmRepository, repositoryOf(Setting));

		await service.saveSettings({ fileStorageProvider: 'LOCAL' } as any, TENANT);

		const stored = await execute('SELECT name, value, tenantId FROM opening_setting');
		expect(stored).toEqual([{ name: 'fileStorageProvider', value: 'LOCAL', tenantId: TENANT }]);
	});

	it('stores the reports of its organization, each with its report and its tenant', async () => {
		const service = new ReportOrganizationService(
			{} as any,
			{ findAll: async () => [{ id: REPORT }] } as any,
			typeOrmRepository,
			repositoryOf(ReportSwitch)
		);

		await service.bulkCreateOrganizationReport({ id: ORGANIZATION, tenantId: TENANT } as any);

		const stored = await execute('SELECT reportId, tenantId, organizationId FROM opening_report_switch');
		expect(stored).toEqual([{ reportId: REPORT, tenantId: TENANT, organizationId: ORGANIZATION }]);
	});
});

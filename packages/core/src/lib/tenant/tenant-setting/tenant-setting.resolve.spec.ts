import '../../core/entities/internal';

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { randomUUID } from 'crypto';
import { BadRequestException, ForbiddenException, UnprocessableEntityException } from '@nestjs/common';
import { DataSource, EntitySchema as TypeOrmEntitySchema } from 'typeorm';
import { EntityCaseNamingStrategy, EntitySchema as MikroOrmEntitySchema, MikroORM } from '@mikro-orm/core';
import { BetterSqliteDriver } from '@mikro-orm/better-sqlite';
import { MySqlDriver } from '@mikro-orm/mysql';
import { PostgreSqlDriver } from '@mikro-orm/postgresql';
import { defineConfig, resetConfig } from '@gauzy/config';
import { GauzyCorePlugin } from '@gauzy/plugin';
import { CrudService } from '../../core/crud/crud.service';
import { MultiORMEnum } from '../../core/utils';
import { PluginSettingRegistry } from '../../plugin-contributions/plugin-contribution.registry';
import {
	IInheritedSetting,
	ISettingInheritance,
	ISettingOrganization,
	ORG_DEFAULT_ENFORCED
} from './setting-inheritance';
import { IResolvedSetting, SettingSource } from './setting-resolution';
import { TenantSetting } from './tenant-setting.entity';
import { TenantSettingService } from './tenant-setting.service';

/**
 * The organization level of the settings store (`TenantSettingService.resolve` and `saveOrganizationSettings`) on a
 * real database, through both ORMs: `tenant_setting` rows of every scope, read in the order channel, enforced by an
 * ancestor above all, organization, inherited from an ancestor, tenant, installation, environment, declared default.
 *
 * The table carries the columns the store reads, in the type each dialect stores a uuid in, under a name of its own
 * that the spec drops afterwards. SQLite runs by default; PostgreSQL and MySQL run when a database is given:
 *
 *   GAUZY_TENANT_SETTING_SPEC_POSTGRES_URL=postgres://user:password@host:port/database \
 *   GAUZY_TENANT_SETTING_SPEC_MYSQL_URL=mysql://user:password@host:port/database \
 *     node --experimental-vm-modules node_modules/jest/bin/jest.js -c packages/core/jest.config.ts <this file>
 */

const POSTGRES_URL = process.env.GAUZY_TENANT_SETTING_SPEC_POSTGRES_URL;
const MYSQL_URL = process.env.GAUZY_TENANT_SETTING_SPEC_MYSQL_URL;

const TIMEOUT = 5 * 60 * 1000;

const TABLE = `tenant_setting_resolve_spec_${process.pid}_${Date.now()}`;

const ACME = '11111111-1111-4111-8111-111111111111';
const GLOBEX = '22222222-2222-4222-8222-222222222222';
const ACME_GROUP = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa0';
const ACME_PARIS = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const ACME_LYON = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
const ACME_NANTES = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3';
const ACME_RENNES = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa4';
const PARIS_SHOP = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1';

/** The settings a plugin of the installation declares. */
const ACME_SETTINGS = [
	{ key: 'acme.overReceiptPercent', type: 'number', default: 0, scope: 'ORGANIZATION' },
	{ key: 'acme.tenantOnly', type: 'string', scope: 'TENANT' },
	{ key: 'acme.reminderDays', type: 'number', default: 3, scope: 'CHANNEL' },
	{ key: 'acme.orderLimits', type: 'json', default: { openOrders: 10 }, scope: 'ORGANIZATION' }
] as const;

@GauzyCorePlugin({ settings: [...ACME_SETTINGS] })
class AcmeSettingsPlugin {}

/** One stored row. */
interface SettingRow {
	id?: string;
	tenantId: string | null;
	organizationId?: string | null;
	channelId?: string | null;
	scope: string;
	name: string;
	value: string | null;
}

const installation = (name: string, value: string | null): SettingRow => ({
	tenantId: null,
	scope: 'TENANT',
	name,
	value
});
const tenant = (name: string, value: string | null, tenantId = ACME): SettingRow => ({
	tenantId,
	scope: 'TENANT',
	name,
	value
});
const organization = (organizationId: string, name: string, value: string | null): SettingRow => ({
	tenantId: ACME,
	organizationId,
	scope: 'ORGANIZATION',
	name,
	value
});
const channel = (name: string, value: string | null): SettingRow => ({
	tenantId: ACME,
	organizationId: ACME_PARIS,
	channelId: PARIS_SHOP,
	scope: 'CHANNEL',
	name,
	value
});

/** What every level stores for Acme, its organizations and Paris's shop. */
const ROWS: SettingRow[] = [
	channel('spec.channel', 'channel'),
	organization(ACME_PARIS, 'spec.channel', 'organization'),
	tenant('spec.channel', 'tenant'),
	installation('spec.channel', 'global'),
	organization(ACME_PARIS, 'spec.organization', 'organization'),
	tenant('spec.organization', 'tenant'),
	installation('spec.organization', 'global'),
	tenant('spec.tenant', 'tenant'),
	installation('spec.tenant', 'global'),
	installation('spec.global', 'global'),
	organization(ACME_PARIS, 'spec.nullValue', null),
	tenant('spec.nullValue', 'tenant'),
	organization(ACME_LYON, 'spec.otherOrganization', 'lyon'),
	tenant('spec.otherOrganization', 'tenant'),
	tenant('spec.otherTenant', 'globex', GLOBEX),
	channel('acme.tenantOnly', 'channel'),
	organization(ACME_PARIS, 'acme.tenantOnly', 'organization'),
	tenant('acme.tenantOnly', 'tenant'),
	channel('acme.overReceiptPercent', '9'),
	organization(ACME_PARIS, 'acme.overReceiptPercent', '5'),
	organization(ACME_LYON, 'acme.overReceiptPercent', '10'),
	organization(ACME_RENNES, 'acme.overReceiptPercent', ''),
	organization(ACME_LYON, 'acme.orderLimits', '{"openOrders":20}'),
	organization(ACME_RENNES, 'acme.orderLimits', '{"openOrders":'),
	tenant('acme.overReceiptPercent', '2'),
	channel('spec.enforced', 'channel'),
	organization(ACME_PARIS, 'spec.enforced', 'organization'),
	tenant('spec.inherited', 'tenant'),
	organization(ACME_PARIS, 'spec.inheritedOverridden', 'organization'),
	tenant('spec.inheritedOverridden', 'tenant')
];

/** What the group above Paris gives it, when an inheritance is bound. */
const GROUP_GIVES: IInheritedSetting[] = [
	{ name: 'spec.enforced', enforced: { value: 'enforced', organizationId: ACME_GROUP } },
	{ name: 'spec.inherited', inherited: { value: 'group', organizationId: ACME_GROUP } },
	{ name: 'spec.inheritedOverridden', inherited: { value: 'group', organizationId: ACME_GROUP } },
	{ name: 'acme.tenantOnly', enforced: { value: 'group', organizationId: ACME_GROUP } }
];

/** An inheritance that gives Paris what its group gives, and every other organization nothing. */
class GroupInheritance implements ISettingInheritance {
	readonly asked: Array<{ names: string[]; organization: ISettingOrganization }> = [];

	async inheritedSettings(names: string[], organization: ISettingOrganization): Promise<IInheritedSetting[]> {
		this.asked.push({ names, organization });
		if (organization.organizationId !== ACME_PARIS) {
			return [];
		}
		return GROUP_GIVES.filter((setting) => names.includes(setting.name));
	}
}

const ENVIRONMENT = { 'spec.environment': 'environment', 'spec.global': 'environment' };

const NAMES = [
	'spec.channel',
	'spec.organization',
	'spec.tenant',
	'spec.global',
	'spec.environment',
	'spec.nullValue',
	'spec.otherOrganization',
	'spec.otherTenant',
	'spec.unknown',
	'spec.enforced',
	'spec.inherited',
	'spec.inheritedOverridden',
	'acme.tenantOnly',
	'acme.overReceiptPercent',
	'acme.reminderDays'
];

/** Paris through its shop, with no inheritance bound: each setting, and what it resolves to (none: absent). */
const WITHOUT_INHERITANCE: Array<[string, IResolvedSetting | undefined]> = [
	['spec.channel', { value: 'channel', source: SettingSource.CHANNEL }],
	['spec.organization', { value: 'organization', source: SettingSource.ORGANIZATION }],
	['spec.tenant', { value: 'tenant', source: SettingSource.TENANT }],
	['spec.global', { value: 'global', source: SettingSource.GLOBAL }],
	['spec.environment', { value: 'environment', source: SettingSource.ENVIRONMENT }],
	['spec.nullValue', { value: 'tenant', source: SettingSource.TENANT }],
	['spec.otherOrganization', { value: 'tenant', source: SettingSource.TENANT }],
	['spec.otherTenant', undefined],
	['spec.unknown', undefined],
	['spec.enforced', { value: 'channel', source: SettingSource.CHANNEL }],
	['spec.inherited', { value: 'tenant', source: SettingSource.TENANT }],
	['spec.inheritedOverridden', { value: 'organization', source: SettingSource.ORGANIZATION }],
	['acme.tenantOnly', { value: 'tenant', source: SettingSource.TENANT }],
	['acme.overReceiptPercent', { value: 5, source: SettingSource.ORGANIZATION }],
	['acme.reminderDays', { value: 3, source: SettingSource.DEFAULT }]
];

/** The same call with the group's inheritance bound: the settings whose answer changes. */
const WITH_INHERITANCE: Array<[string, IResolvedSetting]> = [
	['spec.enforced', { value: 'enforced', source: SettingSource.ENFORCED, organizationId: ACME_GROUP }],
	['spec.inherited', { value: 'group', source: SettingSource.INHERITED, organizationId: ACME_GROUP }],
	['spec.inheritedOverridden', { value: 'organization', source: SettingSource.ORGANIZATION }],
	['acme.tenantOnly', { value: 'tenant', source: SettingSource.TENANT }],
	['spec.channel', { value: 'channel', source: SettingSource.CHANNEL }]
];

/** The two connections to one database, the column type a uuid takes there, and how to let it go. */
interface Database {
	dataSource: DataSource;
	orm: MikroORM;
	uuidType: string;
	idDefault: string;
	close: () => Promise<void>;
}

const TypeOrmRowSchema = new TypeOrmEntitySchema<SettingRow>({
	name: 'TenantSettingSpecRow',
	tableName: TABLE,
	columns: {
		id: { type: 'varchar', primary: true, generated: 'uuid' },
		tenantId: { type: 'varchar', nullable: true },
		organizationId: { type: 'varchar', nullable: true },
		channelId: { type: 'varchar', nullable: true },
		scope: { type: 'varchar' },
		name: { type: 'varchar' },
		value: { type: 'text', nullable: true }
	}
});

const MikroOrmRowSchema = new MikroOrmEntitySchema<SettingRow>({
	name: 'TenantSettingSpecRow',
	tableName: TABLE,
	properties: {
		id: { type: 'string', primary: true },
		tenantId: { type: 'string', nullable: true },
		organizationId: { type: 'string', nullable: true },
		channelId: { type: 'string', nullable: true },
		scope: { type: 'string' },
		name: { type: 'string' },
		value: { type: 'text', nullable: true }
	}
});

/** Runs each step even when the one before it fails, so the database is always let go. */
async function letGo(...steps: Array<() => Promise<unknown>>): Promise<void> {
	for (const step of steps) {
		await step().catch(() => undefined);
	}
}

async function sqlite(): Promise<Database> {
	const file = path.join(os.tmpdir(), `${TABLE}.sqlite3`);
	const dataSource = new DataSource({ type: 'better-sqlite3', database: file, entities: [TypeOrmRowSchema] });
	await dataSource.initialize();
	const orm = await MikroORM.init<BetterSqliteDriver>({
		driver: BetterSqliteDriver,
		dbName: file,
		entities: [MikroOrmRowSchema],
		allowGlobalContext: true,
		namingStrategy: EntityCaseNamingStrategy
	}).catch(async (error) => {
		await letGo(() => dataSource.destroy());
		fs.rmSync(file, { force: true });
		throw error;
	});
	return {
		dataSource,
		orm,
		uuidType: 'varchar(36)',
		idDefault: '',
		close: async () => {
			await letGo(
				() => orm.close(true),
				() => dataSource.destroy()
			);
			fs.rmSync(file, { force: true });
		}
	};
}

async function postgres(url: string): Promise<Database> {
	const dataSource = new DataSource({ type: 'postgres', url, entities: [TypeOrmRowSchema] });
	await dataSource.initialize();
	const orm = await MikroORM.init<PostgreSqlDriver>({
		driver: PostgreSqlDriver,
		clientUrl: url,
		entities: [MikroOrmRowSchema],
		allowGlobalContext: true,
		namingStrategy: EntityCaseNamingStrategy
	}).catch(async (error) => {
		await letGo(() => dataSource.destroy());
		throw error;
	});
	return {
		dataSource,
		orm,
		uuidType: 'uuid',
		idDefault: 'DEFAULT gen_random_uuid()',
		close: () =>
			letGo(
				() => orm.close(true),
				() => dataSource.query(`DROP TABLE IF EXISTS "${TABLE}"`),
				() => dataSource.destroy()
			)
	};
}

async function mysql(url: string): Promise<Database> {
	const dataSource = new DataSource({ type: 'mysql', url, entities: [TypeOrmRowSchema] });
	await dataSource.initialize();
	const orm = await MikroORM.init<MySqlDriver>({
		driver: MySqlDriver,
		clientUrl: url,
		entities: [MikroOrmRowSchema],
		allowGlobalContext: true,
		namingStrategy: EntityCaseNamingStrategy
	}).catch(async (error) => {
		await letGo(() => dataSource.destroy());
		throw error;
	});
	return {
		dataSource,
		orm,
		uuidType: 'varchar(36)',
		idDefault: '',
		close: () =>
			letGo(
				() => orm.close(true),
				() => dataSource.query(`DROP TABLE IF EXISTS \`${TABLE}\``),
				() => dataSource.destroy()
			)
	};
}

/** The table's statement, quoted for the dialect. */
function createTable({ dataSource, uuidType, idDefault }: Database): string {
	const quote = (name: string) => dataSource.driver.escape(name);
	const uuid = (name: string) => `${quote(name)} ${uuidType} NULL`;
	return (
		`CREATE TABLE ${quote(TABLE)} (` +
		`${quote('id')} ${uuidType} ${idDefault} PRIMARY KEY NOT NULL, ` +
		`${uuid('tenantId')}, ${uuid('organizationId')}, ${uuid('channelId')}, ` +
		`${quote('scope')} varchar(16) NOT NULL, ${quote('name')} varchar(255) NOT NULL, ${quote('value')} text NULL)`
	);
}

/** The registry of the settings the installation's plugins declare. */
async function declaredSettings(): Promise<PluginSettingRegistry> {
	await defineConfig({ plugins: [AcmeSettingsPlugin] });
	const registry = new PluginSettingRegistry();
	registry.onModuleInit();
	return registry;
}

function exercise(open: () => Promise<Database>): void {
	let database: Database;
	let registry: PluginSettingRegistry;

	beforeAll(async () => {
		jest.spyOn(console, 'log').mockImplementation(() => undefined);
		database = await open();
		await database.dataSource.query(createTable(database));
		await database.dataSource
			.getRepository(TypeOrmRowSchema)
			.insert(ROWS.map((row) => ({ organizationId: null, channelId: null, ...row, id: randomUUID() })));
		registry = await declaredSettings();
	}, TIMEOUT);

	afterAll(async () => {
		await database?.close();
		resetConfig();
		jest.restoreAllMocks();
	});

	/** The store over the table, through the ORM {@link runningOn} names. */
	const build = (inheritance?: ISettingInheritance): TenantSettingService =>
		new TenantSettingService(
			database.dataSource.getRepository(TypeOrmRowSchema) as never,
			database.orm.em.fork().getRepository(MikroOrmRowSchema) as never,
			registry,
			inheritance
		);

	/** Runs each test of the enclosing block through one ORM. */
	const runningOn = (orm: MultiORMEnum): void => {
		let ormType: jest.SpyInstance;
		beforeEach(() => {
			ormType = jest.spyOn(CrudService.prototype, 'ormType', 'get').mockReturnValue(orm);
		});
		afterEach(() => ormType.mockRestore());
	};

	describe.each([MultiORMEnum.TypeORM, MultiORMEnum.MikroORM])('through %s', (orm) => {
		runningOn(orm);

		const parisShop = {
			tenantId: ACME,
			organizationId: ACME_PARIS,
			channelId: PARIS_SHOP,
			envDefaults: ENVIRONMENT
		};

		it.each(WITHOUT_INHERITANCE)('resolves %s for Paris through its shop', async (name, expected) => {
			const resolved = await build().resolve(NAMES, parisShop);

			expect(resolved[name]).toEqual(expected);
		});

		it.each(WITH_INHERITANCE)('resolves %s for Paris with its group above it', async (name, expected) => {
			const inheritance = new GroupInheritance();

			const resolved = await build(inheritance).resolve(NAMES, parisShop);

			expect(resolved[name]).toEqual(expected);
			expect(inheritance.asked).toEqual([
				{ names: NAMES, organization: { tenantId: ACME, organizationId: ACME_PARIS } }
			]);
		});

		it('resolves a setting a plugin declares at the organization scope per organization', async () => {
			const service = build();
			const read = async (organizationId: string) => {
				const resolved = await service.resolve(['acme.overReceiptPercent'], { tenantId: ACME, organizationId });
				return resolved['acme.overReceiptPercent'];
			};

			expect(await read(ACME_PARIS)).toEqual({ value: 5, source: SettingSource.ORGANIZATION });
			expect(await read(ACME_LYON)).toEqual({ value: 10, source: SettingSource.ORGANIZATION });
			expect(await read(ACME_NANTES)).toEqual({ value: 2, source: SettingSource.TENANT });
		});

		it('reports the declared default as the source when the stored value does not decode', async () => {
			const resolved = await build().resolve(['acme.overReceiptPercent'], {
				tenantId: ACME,
				organizationId: ACME_RENNES
			});

			expect(resolved['acme.overReceiptPercent']).toEqual({ value: 0, source: SettingSource.DEFAULT });
		});

		it('falls back to the declared default for stored JSON that does not parse, and reads JSON that does', async () => {
			const service = build();
			const rennes = await service.resolve(['acme.orderLimits'], { tenantId: ACME, organizationId: ACME_RENNES });
			const lyon = await service.resolve(['acme.orderLimits'], { tenantId: ACME, organizationId: ACME_LYON });

			expect(rennes['acme.orderLimits']).toEqual({ value: { openOrders: 10 }, source: SettingSource.DEFAULT });
			expect(lyon['acme.orderLimits']).toEqual({ value: { openOrders: 20 }, source: SettingSource.ORGANIZATION });
		});

		it('reads only tenant-wide rows at the tenant level when no organization is named', async () => {
			const resolved = await build(new GroupInheritance()).resolve(NAMES, { tenantId: ACME });

			expect(resolved['spec.channel']).toEqual({ value: 'tenant', source: SettingSource.TENANT });
			expect(resolved['spec.organization']).toEqual({ value: 'tenant', source: SettingSource.TENANT });
			expect(resolved['spec.enforced']).toBeUndefined();
			expect(resolved['acme.overReceiptPercent']).toEqual({ value: 2, source: SettingSource.TENANT });
		});

		it('reads the installation, the environment and the defaults only, without a tenant', async () => {
			const resolved = await build().resolve(NAMES, { tenantId: undefined, envDefaults: ENVIRONMENT });

			expect(resolved).toEqual({
				'spec.channel': { value: 'global', source: SettingSource.GLOBAL },
				'spec.organization': { value: 'global', source: SettingSource.GLOBAL },
				'spec.tenant': { value: 'global', source: SettingSource.GLOBAL },
				'spec.global': { value: 'global', source: SettingSource.GLOBAL },
				'spec.environment': { value: 'environment', source: SettingSource.ENVIRONMENT },
				'acme.overReceiptPercent': { value: 0, source: SettingSource.DEFAULT },
				'acme.reminderDays': { value: 3, source: SettingSource.DEFAULT }
			});
		});

		it('answers nothing for no setting, without a read', async () => {
			const service = build(new GroupInheritance());
			const getSettings = jest.spyOn(service, 'getSettings');

			expect(await service.resolve([], parisShop)).toEqual({});
			expect(getSettings).not.toHaveBeenCalled();
		});
	});

	describe('saveOrganizationSettings (TypeORM)', () => {
		runningOn(MultiORMEnum.TypeORM);
		const rowsNamed = (name: string) => database.dataSource.getRepository(TypeOrmRowSchema).findBy({ name });

		it('writes the organization’s own row, then updates it, and leaves the tenant-wide row alone', async () => {
			const service = build();

			await service.saveOrganizationSettings(ACME_NANTES, { 'spec.tenant': 'nantes' }, ACME);
			const saved = await service.saveOrganizationSettings(ACME_NANTES, { 'spec.tenant': 'nantes again' }, ACME);

			expect(saved).toEqual({ 'spec.tenant': 'nantes again' });
			const rows = await rowsNamed('spec.tenant');
			expect(rows.filter((row) => row.organizationId === ACME_NANTES)).toEqual([
				expect.objectContaining({
					tenantId: ACME,
					scope: 'ORGANIZATION',
					channelId: null,
					value: 'nantes again'
				})
			]);
			expect(rows.find((row) => row.tenantId === ACME && row.scope === 'TENANT').value).toBe('tenant');
			const nantes = await service.resolve(['spec.tenant'], { tenantId: ACME, organizationId: ACME_NANTES });
			expect(nantes['spec.tenant']).toEqual({ value: 'nantes again', source: SettingSource.ORGANIZATION });
			const lyon = await service.resolve(['spec.tenant'], { tenantId: ACME, organizationId: ACME_LYON });
			expect(lyon['spec.tenant']).toEqual({ value: 'tenant', source: SettingSource.TENANT });
		});

		it('leaves an organization’s own row alone when the tenant-wide value is saved after it', async () => {
			// The organization's row is stored after the tenant-wide one, so it is the one a lookup by tenant finds last.
			await database.dataSource
				.getRepository(TypeOrmRowSchema)
				.insert([
					{ ...tenant('spec.saveTarget', 'tenant'), organizationId: null, channelId: null, id: randomUUID() },
					{ ...organization(ACME_LYON, 'spec.saveTarget', 'lyon'), channelId: null, id: randomUUID() }
				]);

			await build().saveSettings({ 'spec.saveTarget': 'acme' } as never, ACME);

			const rows = await rowsNamed('spec.saveTarget');
			expect(rows.find((row) => row.organizationId === ACME_LYON).value).toBe('lyon');
			const tenantWide = rows.filter((row) => !row.organizationId);
			expect(tenantWide.map((row) => row.value)).toEqual(['acme']);
		});

		it('refuses, with 422 and the ancestor, a setting an ancestor enforces, and writes nothing', async () => {
			const error = await build(new GroupInheritance())
				.saveOrganizationSettings(ACME_PARIS, { 'spec.enforced': 'paris' }, ACME)
				.catch((caught) => caught);

			expect(error).toBeInstanceOf(UnprocessableEntityException);
			expect(error.getStatus()).toBe(422);
			expect(error.getResponse()).toMatchObject({
				code: ORG_DEFAULT_ENFORCED,
				name: 'spec.enforced',
				organizationId: ACME_GROUP
			});
			const paris = (await rowsNamed('spec.enforced')).filter((row) => row.scope === 'ORGANIZATION');
			expect(paris.map((row) => row.value)).toEqual(['organization']);
		});

		it('saves a setting the ancestors only give a default for', async () => {
			await build(new GroupInheritance()).saveOrganizationSettings(
				ACME_PARIS,
				{ 'spec.inherited': 'paris' },
				ACME
			);

			const rows = await rowsNamed('spec.inherited');
			expect(rows.find((row) => row.organizationId === ACME_PARIS).value).toBe('paris');
		});

		it('refuses an operator-only setting to a caller who does not operate the installation', async () => {
			const quota = `docs.${ACME_PARIS}.quotaBytes`;

			await expect(build().saveOrganizationSettings(ACME_PARIS, { [quota]: '0' }, ACME)).rejects.toBeInstanceOf(
				ForbiddenException
			);
			expect(await rowsNamed(quota)).toEqual([]);
		});

		it('refuses a save that names no organization or no tenant', async () => {
			await expect(
				build().saveOrganizationSettings(undefined, { 'spec.tenant': 'x' }, ACME)
			).rejects.toBeInstanceOf(BadRequestException);
			await expect(build().saveOrganizationSettings(ACME_PARIS, { 'spec.tenant': 'x' })).rejects.toBeInstanceOf(
				BadRequestException
			);
		});
	});
}

/** A block that runs only when its database is given. */
function describeWhenGiven(url: string | undefined): jest.Describe {
	if (url) {
		return describe;
	}
	return describe.skip;
}

describe('TenantSettingService.resolve on SQLite', () => {
	exercise(sqlite);
});

describeWhenGiven(POSTGRES_URL)('TenantSettingService.resolve on PostgreSQL', () => {
	exercise(() => postgres(POSTGRES_URL));
});

describeWhenGiven(MYSQL_URL)('TenantSettingService.resolve on MySQL', () => {
	exercise(() => mysql(MYSQL_URL));
});

describe('TenantSettingService.saveOrganizationSettings (MikroORM)', () => {
	afterEach(() => jest.restoreAllMocks());

	it('writes a new managed row at the organization scope, read under the organization’s criteria', async () => {
		const persistAndFlush = jest.fn();
		const find = jest.fn().mockResolvedValue([]);
		jest.spyOn(CrudService.prototype, 'ormType', 'get').mockReturnValue(MultiORMEnum.MikroORM);
		const service = new TenantSettingService(
			{ metadata: { tableName: 'tenant_setting' } } as never,
			{ find, getEntityManager: () => ({ persistAndFlush }) } as never
		);

		await service.saveOrganizationSettings(ACME_LYON, { 'acme.overReceiptPercent': '12' }, ACME);

		expect(find.mock.calls[0][0]).toEqual({
			name: { $in: ['acme.overReceiptPercent'] },
			tenantId: ACME,
			organizationId: ACME_LYON,
			scope: 'ORGANIZATION',
			channelId: null
		});
		const [written] = persistAndFlush.mock.calls[0][0];
		expect(written).toBeInstanceOf(TenantSetting);
		expect(written).toMatchObject({
			name: 'acme.overReceiptPercent',
			value: '12',
			tenantId: ACME,
			organizationId: ACME_LYON,
			scope: 'ORGANIZATION'
		});
	});
});

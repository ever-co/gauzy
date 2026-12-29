import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { MikroORM } from '@mikro-orm/core';
import type { DataSource, DataSourceOptions, MigrationInterface } from 'typeorm';
import { IActivityLog, ID, IUser, RolesEnum } from '@gauzy/contracts';
import type { BusinessDocumentTypeRegistry } from '../registry/business-document-type.registry';
import type { BusinessDocumentIndexService } from '../index/business-document-index.service';
import type { DocumentHistoryReader } from '../history/document-history.reader';
import type { DocumentHistoryWriter } from '../history/document-history.writer';
import type { DocumentManager } from '../persistence/document-manager';

/**
 * The engine's services on a SQLite database of the whole platform: the core tables as TypeORM's mapping creates them,
 * the engine's as its migrations do. Both ORMs open the same file with the settings, the subscribers and the entities
 * of a running application, so a spec runs one case on each of them and reads the rows either wrote.
 */

export type OrmName = 'TypeORM' | 'MikroORM';

export const ORMS: readonly OrmName[] = ['TypeORM', 'MikroORM'];

/** Loading every platform entity takes longer than a hook's default time. */
export const DATABASE_TIMEOUT = 10 * 60 * 1000;

export type Row = Record<string, unknown>;

export const TENANT_ID = '6d000000-0000-4000-8000-000000000001';
export const OTHER_TENANT_ID = '6d000000-0000-4000-8000-000000000011';
export const ORGANIZATION_ID = '6d000000-0000-4000-8000-000000000002';
export const OTHER_ORGANIZATION_ID = '6d000000-0000-4000-8000-000000000012';
/** Another organization of the first tenant. */
export const SISTER_ORGANIZATION_ID = '6d000000-0000-4000-8000-000000000022';
export const USER_ID = '6d000000-0000-4000-8000-000000000003';
export const OTHER_USER_ID = '6d000000-0000-4000-8000-000000000013';
export const EMPLOYEE_ID = '6d000000-0000-4000-8000-000000000004';

/** Somebody signed in to the organization, which is the only one the platform lets them reach. */
export const MEMBER: Partial<IUser> = { id: USER_ID, tenantId: TENANT_ID, lastOrganizationId: ORGANIZATION_ID };
/** Somebody who reaches every organization of the tenant. */
export const TENANT_ADMIN: Partial<IUser> = { ...MEMBER, role: { name: RolesEnum.ADMIN, isSystem: true } };

export interface IEngineDatabase {
	readonly dataSource: DataSource;
	readonly mikroOrm: MikroORM;
	readonly registry: BusinessDocumentTypeRegistry;
	readonly index: BusinessDocumentIndexService;
	readonly writer: DocumentHistoryWriter;
	readonly reader: DocumentHistoryReader;
	/** Runs work in a transaction of one ORM, on a manager of its own, as an owner's service does. */
	transaction<T>(orm: OrmName, work: (manager: DocumentManager) => Promise<T>): Promise<T>;
	/** What the platform's activity log answers about a record to anybody in its organization, read by one ORM. */
	generalActivity(orm: OrmName, organizationId: ID, entityId: ID): Promise<IActivityLog[]>;
	/** Makes `user` the signed-in user of what follows; null for work outside a request. */
	signIn(user: Partial<IUser> | null): void;
	/** The rows of a table as SQLite holds them. */
	rows(table: string, where?: Row): Promise<Row[]>;
	insert(table: string, row: Row): Promise<string>;
	close(): Promise<void>;
}

/** The modules of the platform the engine reaches through `@gauzy/core`, whose own barrel boots the whole application. */
function corePersistence() {
	return {
		...jest.requireActual('@gauzy/core/src/lib/core/entities/internal'),
		...jest.requireActual('@gauzy/core/src/lib/core/decorators/entity'),
		...jest.requireActual('@gauzy/core/src/lib/core/repository/mikro-orm-base-entity.repository'),
		...jest.requireActual('@gauzy/core/src/lib/core/context/request-context'),
		...jest.requireActual('@gauzy/core/src/lib/core/crud/organization-boundary'),
		...jest.requireActual('@gauzy/core/src/lib/shared/pipes/column-decimal-string-transformer.pipe'),
		...jest.requireActual('@gauzy/core/src/lib/shared/pipes/column-numeric-transformer.pipe'),
		...jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'),
		...jest.requireActual('@gauzy/core/src/lib/recurrence/recurrence.rules')
	};
}

/**
 * Loads both ORMs' mappings. The decorators read `DB_ORM` as a class is defined, and under MikroORM they register the
 * TypeORM mapping beside its own, so this runs before anything has loaded an entity: a spec imports only types of the engine.
 */
function loadModules(databasePath: string) {
	process.env['DB_ORM'] = 'mikro-orm';
	process.env['DB_TYPE'] = 'better-sqlite3';
	process.env['DB_PATH'] = databasePath;
	// The migrations create the engine's tables, whatever the environment of the run says.
	process.env['DB_SYNCHRONIZE'] = 'false';
	jest.doMock('@gauzy/core', corePersistence);

	const core = require('@gauzy/core');
	const { coreEntities } = require('@gauzy/core/src/lib/core/entities');
	const { coreSubscribers } = require('@gauzy/core/src/lib/core/entities/subscribers');
	const { BUSINESS_DOCUMENTS_ENTITIES } = require('../entities');
	const activityLog = '@gauzy/core/src/lib/activity-log';
	return {
		requestContext: core.RequestContext,
		config: require('@gauzy/config'),
		coreEntities,
		entities: [...coreEntities, ...BUSINESS_DOCUMENTS_ENTITIES],
		coreSubscribers,
		typeOrm: require('typeorm') as typeof import('typeorm'),
		mikroOrm: require('@mikro-orm/core') as typeof import('@mikro-orm/core'),
		tableMigrations: Object.values(require('../database/migrations')).filter(createsTables),
		registry: require('../registry/business-document-type.registry').BusinessDocumentTypeRegistry,
		index: require('../index/business-document-index.service').BusinessDocumentIndexService,
		writer: require('../history/document-history.writer').DocumentHistoryWriter,
		reader: require('../history/document-history.reader').DocumentHistoryReader,
		activityLog: {
			...require(`${activityLog}/activity-log.entity`),
			...require(`${activityLog}/activity-log.service`),
			...require(`${activityLog}/repository/type-orm-activity-log.repository`),
			...require(`${activityLog}/repository/mikro-orm-activity-log.repository`)
		}
	};
}

type EngineModules = ReturnType<typeof loadModules>;

/** The migrations that create the engine's tables; the others seed its feature and its role permissions. */
function createsTables(migration: unknown): migration is new () => MigrationInterface {
	return typeof migration === 'function' && migration.name.startsWith('CreateBusinessDocument');
}

/** Creates the platform's tables from its entities, then the engine's with its migrations. */
async function createTables({
	typeOrm,
	config,
	coreEntities,
	entities,
	tableMigrations,
	coreSubscribers
}: EngineModules) {
	const settings: DataSourceOptions = { ...config.dbTypeOrmConnectionConfig, logging: false };
	const platform = new typeOrm.DataSource({
		...settings,
		entities: coreEntities,
		synchronize: true
	} as DataSourceOptions);
	await platform.initialize();
	await platform.destroy();

	const options = { ...settings, entities, subscribers: coreSubscribers } as DataSourceOptions;
	const dataSource = await new typeOrm.DataSource(options).initialize();
	const queryRunner = dataSource.createQueryRunner();
	for (const migration of tableMigrations) {
		await new migration().up(queryRunner);
	}
	await queryRunner.release();
	return dataSource;
}

function openMikroOrm({ mikroOrm, config, entities, coreSubscribers }: EngineModules): Promise<MikroORM> {
	return mikroOrm.MikroORM.init({
		...config.dbMikroOrmConnectionConfig,
		entities,
		subscribers: coreSubscribers.map((subscriber: new () => object) => new subscriber()),
		allowGlobalContext: false,
		discovery: { warnWhenNoEntities: false }
	});
}

/** The platform's activity log service, working through one ORM. */
function activityLogServiceOf(
	{ activityLog }: EngineModules,
	dataSource: DataSource,
	mikroOrm: MikroORM,
	orm: OrmName
) {
	const { ActivityLog, ActivityLogService, TypeOrmActivityLogRepository, MikroOrmActivityLogRepository } =
		activityLog;
	const service = new ActivityLogService(
		new TypeOrmActivityLogRepository(dataSource.getRepository(ActivityLog)),
		new MikroOrmActivityLogRepository(mikroOrm.em, ActivityLog),
		{ publish: () => undefined }
	);
	Object.defineProperty(service, 'ormType', { get: () => (orm === 'TypeORM' ? 'typeorm' : 'mikro-orm') });
	return service;
}

/** The tenants, organizations and people the rows of a spec refer to. */
async function insertPlatformRows(insert: IEngineDatabase['insert']): Promise<void> {
	for (const [tenantId, organizationId] of [
		[TENANT_ID, ORGANIZATION_ID],
		[OTHER_TENANT_ID, OTHER_ORGANIZATION_ID]
	]) {
		await insert('tenant', { id: tenantId, name: 'Acme' });
		await insert('organization', { id: organizationId, tenantId, name: 'Acme', currency: 'EUR' });
	}
	await insert('organization', { id: SISTER_ORGANIZATION_ID, tenantId: TENANT_ID, name: 'Sister', currency: 'EUR' });
	await insert('user', { id: USER_ID, tenantId: TENANT_ID });
	await insert('user', { id: OTHER_USER_ID, tenantId: TENANT_ID });
	await insert('employee', {
		id: EMPLOYEE_ID,
		tenantId: TENANT_ID,
		organizationId: ORGANIZATION_ID,
		userId: USER_ID
	});
}

export async function openEngineDatabase(): Promise<IEngineDatabase> {
	jest.spyOn(console, 'log').mockImplementation(() => undefined);
	const dir = mkdtempSync(join(tmpdir(), 'gauzy-business-documents-'));
	const modules = loadModules(join(dir, 'gauzy.sqlite3'));
	const dataSource = await createTables(modules);
	const mikroOrm = await openMikroOrm(modules);

	const insert = async (table: string, values: Row): Promise<string> => {
		const row: Row = { id: randomUUID(), ...values };
		const names = Object.keys(row).map((name) => `"${name}"`);
		const placeholders = names.map(() => '?').join(', ');
		const statement = `INSERT INTO "${table}" (${names.join(', ')}) VALUES (${placeholders})`;
		await dataSource.query(statement, Object.values(row));
		return String(row['id']);
	};
	await insertPlatformRows(insert);

	const registry = new modules.registry();
	const index = new modules.index(registry);
	return {
		dataSource,
		mikroOrm,
		registry,
		index,
		writer: new modules.writer(),
		reader: new modules.reader(registry, index),
		transaction: (orm, work) =>
			orm === 'TypeORM' ? dataSource.transaction(work) : mikroOrm.em.fork().transactional(work),
		generalActivity: (orm, organizationId, entityId) =>
			modules.mikroOrm.RequestContext.create(mikroOrm.em, async () => {
				const service = activityLogServiceOf(modules, dataSource, mikroOrm, orm);
				const { items } = await service.findActivityLogs({ organizationId, entityId });
				return items;
			}),
		signIn: (user) => {
			jest.spyOn(modules.requestContext, 'currentUser').mockReturnValue(user);
		},
		rows: (table, where = {}) => {
			const names = Object.keys(where);
			const condition = names.length > 0 ? ` WHERE ${names.map((name) => `"${name}" = ?`).join(' AND ')}` : '';
			return dataSource.query(`SELECT * FROM "${table}"${condition}`, Object.values(where));
		},
		insert,
		close: async () => {
			await mikroOrm.close(true);
			await dataSource.destroy();
			rmSync(dir, { recursive: true, force: true });
		}
	};
}

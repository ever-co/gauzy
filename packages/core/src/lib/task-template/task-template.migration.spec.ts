/**
 * 🛑 This import must stay FIRST, before any import that pulls a core service: an entity decorator is undefined when
 * the entity applies it if the graph is entered through anything but the entities.
 */
import '../core/entities/internal';

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DynamicModule, Module, Provider, Type } from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { Test } from '@nestjs/testing';
import type { EntityProperty } from '@mikro-orm/core';
import { DataSource, MigrationInterface, QueryRunner } from 'typeorm';
import { TaskTemplateDependencyKindEnum, TaskTemplateKindEnum } from '@gauzy/contracts';
import { coreEntities } from '../core/entities';
import { TaskTemplate, TaskTemplateDependency, TaskTemplateTask } from '../core/entities/internal';
import {
	CreateTaskTemplateTables1791000094000,
	TASK_TEMPLATE_TABLES
} from '../database/migrations/1791000094000-CreateTaskTemplateTables';
import { TaskTemplateModule } from './task-template.module';

const TIMEOUT = 10 * 60 * 1000;

const TABLES = ['task_template', 'task_template_task', 'task_template_dependency'];

/** The tables the three reference, reduced to their key, as an empty database before the kernel's chain has them. */
const REFERENCED_TABLES = ['tenant', 'organization', 'user', 'issue_type', 'role'];

const TENANT = '94000000-0000-4000-8000-00000000000a';
const ORGANIZATION = '94000000-0000-4000-8000-0000000000a1';
const ISSUE_TYPE = '94000000-0000-4000-8000-0000000000b1';
const ROLE = '94000000-0000-4000-8000-0000000000c1';
const TEMPLATE = '94000000-0000-4000-8000-0000000000d1';

function temporaryDatabasePath(name: string): string {
	return path.join(os.tmpdir(), `gauzy-${name}-${process.pid}-${Date.now()}-${Math.random()}.sqlite3`);
}

async function createReferencedTables(dataSource: DataSource): Promise<void> {
	for (const table of REFERENCED_TABLES) {
		await dataSource.query(`CREATE TABLE "${table}" ("id" varchar PRIMARY KEY NOT NULL)`);
	}
	await dataSource.query(`INSERT INTO "tenant" ("id") VALUES (?)`, [TENANT]);
	await dataSource.query(`INSERT INTO "organization" ("id") VALUES (?)`, [ORGANIZATION]);
	await dataSource.query(`INSERT INTO "issue_type" ("id") VALUES (?)`, [ISSUE_TYPE]);
	await dataSource.query(`INSERT INTO "role" ("id") VALUES (?)`, [ROLE]);
}

async function columnsOf(dataSource: DataSource, table: string): Promise<string[]> {
	const rows: Array<{ name: string }> = await dataSource.query(`PRAGMA table_info("${table}")`);
	return rows.map((row) => row.name);
}

async function schemaObjectCount(dataSource: DataSource): Promise<number> {
	const [row] = await dataSource.query(`SELECT COUNT(*) AS "count" FROM sqlite_master`);
	return Number(row.count);
}

async function runMigration(dataSource: DataSource, direction: 'up' | 'down'): Promise<void> {
	const queryRunner = dataSource.createQueryRunner();
	try {
		await queryRunner.startTransaction();
		await new CreateTaskTemplateTables1791000094000()[direction](queryRunner);
		await queryRunner.commitTransaction();
	} catch (error) {
		if (queryRunner.isTransactionActive) {
			await queryRunner.rollbackTransaction();
		}
		throw error;
	} finally {
		await queryRunner.release();
	}
}

function insertTemplate(dataSource: DataSource, id: string): Promise<unknown> {
	return dataSource.query(
		`INSERT INTO "task_template" ("id", "tenantId", "organizationId", "kind", "name") VALUES (?, ?, ?, 'PROJECT', 'Website build')`,
		[id, TENANT, ORGANIZATION]
	);
}

function insertTemplateTask(dataSource: DataSource, id: string, key: string): Promise<unknown> {
	return dataSource.query(
		`INSERT INTO "task_template_task" ("id", "tenantId", "organizationId", "templateId", "key", "title", "issueTypeId", "assigneeRoleId") VALUES (?, ?, ?, ?, ?, 'Design', ?, ?)`,
		[id, TENANT, ORGANIZATION, TEMPLATE, key, ISSUE_TYPE, ROLE]
	);
}

function insertDependency(dataSource: DataSource, id: string): Promise<unknown> {
	return dataSource.query(
		`INSERT INTO "task_template_dependency" ("id", "tenantId", "organizationId", "templateId", "fromKey", "toKey") VALUES (?, ?, ?, ?, 'design', 'build')`,
		[id, TENANT, ORGANIZATION, TEMPLATE]
	);
}

describe('CreateTaskTemplateTables1791000094000 on SQLite', () => {
	let dataSource: DataSource;
	let databasePath: string;

	beforeEach(async () => {
		jest.spyOn(console, 'log').mockImplementation(() => undefined);
		databasePath = temporaryDatabasePath('task-template');
		dataSource = new DataSource({
			type: 'better-sqlite3',
			database: databasePath,
			synchronize: false,
			logging: false
		});
		await dataSource.initialize();
		await dataSource.query('PRAGMA foreign_keys = ON');
		await createReferencedTables(dataSource);
	});

	afterEach(async () => {
		jest.restoreAllMocks();
		if (dataSource?.isInitialized) {
			await dataSource.destroy();
		}
		fs.rmSync(databasePath, { force: true });
	});

	it('creates the three tables with their columns and keys, and a second up changes nothing', async () => {
		await runMigration(dataSource, 'up');

		expect(await columnsOf(dataSource, 'task_template')).toEqual(
			expect.arrayContaining([
				'id',
				'tenantId',
				'organizationId',
				'isActive',
				'kind',
				'name',
				'description',
				'version'
			])
		);
		expect(await columnsOf(dataSource, 'task_template_task')).toEqual(
			expect.arrayContaining([
				'templateId',
				'key',
				'parentKey',
				'moduleKey',
				'title',
				'description',
				'issueTypeId',
				'offsetDays',
				'durationDays',
				'estimate',
				'weight',
				'isMilestone',
				'assigneeRoleId',
				'sortOrder'
			])
		);
		expect(await columnsOf(dataSource, 'task_template_dependency')).toEqual(
			expect.arrayContaining(['templateId', 'fromKey', 'toKey', 'kind', 'lagDays'])
		);
		const indexes: Array<{ name: string; unique: number }> = await dataSource.query(
			`PRAGMA index_list("task_template_task")`
		);
		expect(indexes.find((index) => index.name === 'UQ_task_template_task_template_key')?.unique).toBe(1);

		const objects = await schemaObjectCount(dataSource);
		await runMigration(dataSource, 'up');
		expect(await schemaObjectCount(dataSource)).toBe(objects);
	});

	it('keeps one task per key in a template, and lets tasks and dependencies go with their template', async () => {
		await runMigration(dataSource, 'up');
		await insertTemplate(dataSource, TEMPLATE);
		await insertTemplateTask(dataSource, 'task-1', 'design');
		await insertDependency(dataSource, 'dependency-1');

		await expect(insertTemplateTask(dataSource, 'task-2', 'design')).rejects.toThrow();
		await expect(insertDependency(dataSource, 'dependency-2')).rejects.toThrow();
		const [dependency] = await dataSource.query(`SELECT "kind", "lagDays" FROM "task_template_dependency"`);
		expect(dependency).toEqual({ kind: 'FS', lagDays: 0 });

		await dataSource.query(`DELETE FROM "task_template" WHERE "id" = ?`, [TEMPLATE]);

		expect(await dataSource.query(`SELECT "id" FROM "task_template_task"`)).toEqual([]);
		expect(await dataSource.query(`SELECT "id" FROM "task_template_dependency"`)).toEqual([]);
	});

	it('clears the issue type and the role of a template task when they are deleted', async () => {
		await runMigration(dataSource, 'up');
		await insertTemplate(dataSource, TEMPLATE);
		await insertTemplateTask(dataSource, 'task-1', 'design');

		await dataSource.query(`DELETE FROM "issue_type" WHERE "id" = ?`, [ISSUE_TYPE]);
		await dataSource.query(`DELETE FROM "role" WHERE "id" = ?`, [ROLE]);

		const [task] = await dataSource.query(`SELECT "issueTypeId", "assigneeRoleId" FROM "task_template_task"`);
		expect(task).toEqual({ issueTypeId: null, assigneeRoleId: null });
	});

	it('drops the three tables on down, and builds them again on up', async () => {
		await runMigration(dataSource, 'up');
		await runMigration(dataSource, 'down');

		for (const table of TABLES) {
			expect(await columnsOf(dataSource, table)).toEqual([]);
		}

		await runMigration(dataSource, 'up');
		for (const table of TABLES) {
			expect(await columnsOf(dataSource, table)).toContain('id');
		}
	});
});

/** A query runner that remembers the tables, indexes and foreign keys its DDL created, and answers the probes. */
function recordingRunner(type: 'postgres' | 'mysql') {
	const statements: string[] = [];
	const tables = new Set<string>();
	const indexes = new Set<string>();
	const constraints = new Set<string>();

	const remember = (text: string) => {
		const table = /^CREATE TABLE IF NOT EXISTS [`"](\w+)[`"]/.exec(text);
		const index = /^CREATE (?:UNIQUE )?INDEX [`"](\w+)[`"]/.exec(text);
		const constraint = /ADD CONSTRAINT [`"](\w+)[`"]/.exec(text);
		const dropped = /^DROP TABLE IF EXISTS [`"](\w+)[`"]/.exec(text);
		if (table) tables.add(table[1]);
		if (index) indexes.add(index[1]);
		if (constraint) constraints.add(constraint[1]);
		if (dropped) tables.delete(dropped[1]);
	};

	const probeRows = (found: boolean) => {
		if (found) {
			return [{}];
		}
		return [];
	};

	const queryRunner = {
		connection: { options: { type } },
		isTransactionActive: true,
		hasTable: async (name: string) => tables.has(name),
		query: async (sql: string, params: unknown[] = []) => {
			const text = sql.replace(/\s+/g, ' ').trim();
			if (/pg_indexes|information_schema\.STATISTICS/.test(text)) {
				return probeRows(indexes.has(String(params[1])));
			}
			if (/pg_constraint|information_schema\.TABLE_CONSTRAINTS/.test(text)) {
				return probeRows(constraints.has(String(params[1])));
			}
			statements.push(text);
			remember(text);
			return [];
		}
	} as unknown as QueryRunner;

	const ddl = () => statements.filter((statement) => /^(CREATE|ALTER|DROP)/.test(statement));

	return { queryRunner, ddl, statements };
}

describe('CreateTaskTemplateTables1791000094000 on PostgreSQL and MySQL', () => {
	beforeEach(() => jest.spyOn(console, 'log').mockImplementation(() => undefined));
	afterEach(() => jest.restoreAllMocks());

	it('creates the tables, their indexes and their foreign keys on PostgreSQL under the migration lock', async () => {
		const { queryRunner, ddl, statements } = recordingRunner('postgres');

		await new CreateTaskTemplateTables1791000094000().up(queryRunner);

		expect(statements[0]).toContain('pg_advisory_xact_lock');
		const created = ddl();
		expect(created.filter((statement) => statement.startsWith('CREATE TABLE'))).toHaveLength(3);
		const template = created.find((statement) => statement.includes('"task_template" ('));
		expect(template).toContain('"tenantId" uuid, "organizationId" uuid, "kind" character varying(24) NOT NULL');
		expect(template).toContain('CONSTRAINT "PK_task_template_id" PRIMARY KEY ("id")');
		expect(created.find((statement) => statement.includes('"task_template_task" ('))).toContain(
			'"estimate" numeric(12,2)'
		);
		expect(created).toContain(
			'CREATE UNIQUE INDEX "UQ_task_template_task_template_key" ON "task_template_task" ("templateId", "key")'
		);
		expect(created).toContain(
			'ALTER TABLE "task_template_task" ADD CONSTRAINT "FK_task_template_task_template" FOREIGN KEY ("templateId") REFERENCES "task_template"("id") ON DELETE CASCADE ON UPDATE NO ACTION'
		);
		expect(created).toContain(
			'ALTER TABLE "task_template_task" ADD CONSTRAINT "FK_task_template_task_issue_type" FOREIGN KEY ("issueTypeId") REFERENCES "issue_type"("id") ON DELETE SET NULL ON UPDATE NO ACTION'
		);
	});

	it('creates the MySQL tables with their indexes and foreign keys', async () => {
		const { queryRunner, ddl } = recordingRunner('mysql');

		await new CreateTaskTemplateTables1791000094000().up(queryRunner);

		const created = ddl();
		expect(created.find((statement) => statement.includes('`task_template_task` ('))).toContain(
			'`isMilestone` tinyint NOT NULL DEFAULT 0'
		);
		expect(created).toContain(
			'CREATE UNIQUE INDEX `UQ_task_template_dependency_template_from_to` ON `task_template_dependency` (`templateId`, `fromKey`, `toKey`)'
		);
		expect(created).toContain(
			'ALTER TABLE `task_template_dependency` ADD CONSTRAINT `FK_task_template_dependency_template` FOREIGN KEY (`templateId`) REFERENCES `task_template`(`id`) ON DELETE CASCADE ON UPDATE NO ACTION'
		);
	});

	it.each(['postgres', 'mysql'] as const)('issues no DDL when up runs a second time on %s', async (type) => {
		const { queryRunner, ddl } = recordingRunner(type);
		const migration = new CreateTaskTemplateTables1791000094000();

		await migration.up(queryRunner);
		const first = ddl().length;
		await migration.up(queryRunner);

		expect(first).toBeGreaterThan(0);
		expect(ddl()).toHaveLength(first);
	});

	it.each(['postgres', 'mysql'] as const)('drops the dependent tables first on %s', async (type) => {
		const { queryRunner, ddl } = recordingRunner(type);

		await new CreateTaskTemplateTables1791000094000().down(queryRunner);

		const dropped = ddl().map((statement) => /DROP TABLE IF EXISTS [`"](\w+)[`"]/.exec(statement)?.[1]);
		expect(dropped).toEqual(['task_template_dependency', 'task_template_task', 'task_template']);
	});
});

describe('task templates mapped under both ORMs', () => {
	let dataSource: DataSource;
	let databasePath: string;
	const tableColumns = new Map<string, Set<string>>();

	beforeAll(async () => {
		jest.spyOn(console, 'log').mockImplementation(() => undefined);
		databasePath = temporaryDatabasePath('task-template-mapping');
		dataSource = new DataSource({
			type: 'better-sqlite3',
			database: databasePath,
			entities: coreEntities,
			synchronize: false,
			logging: false
		});
		await dataSource.initialize();
		await createReferencedTables(dataSource);
		await runMigration(dataSource, 'up');
		for (const table of TABLES) {
			tableColumns.set(table, new Set(await columnsOf(dataSource, table)));
		}
	}, TIMEOUT);

	afterAll(async () => {
		jest.restoreAllMocks();
		if (dataSource?.isInitialized) {
			await dataSource.destroy();
		}
		fs.rmSync(databasePath, { force: true });
	});

	it('maps every TypeORM column of the three entities onto the tables the migration created', () => {
		for (const entity of [TaskTemplate, TaskTemplateTask, TaskTemplateDependency]) {
			const metadata = dataSource.getMetadata(entity);
			const columns = tableColumns.get(metadata.tableName);
			const missing = metadata.columns.map((column) => column.databaseName).filter((name) => !columns?.has(name));
			expect({ table: metadata.tableName, missing }).toEqual({ table: metadata.tableName, missing: [] });
		}
	});

	it('writes and reads a template with its tasks and dependencies through TypeORM', async () => {
		const scope = { tenantId: TENANT, organizationId: ORGANIZATION };
		const template = await dataSource.getRepository(TaskTemplate).save({
			...scope,
			id: TEMPLATE,
			kind: TaskTemplateKindEnum.PROJECT,
			name: 'Website build'
		});
		await dataSource.getRepository(TaskTemplateTask).save([
			{
				...scope,
				templateId: template.id,
				key: 'design',
				title: 'Design',
				estimate: 7.5,
				weight: 0.25,
				sortOrder: 1
			},
			{
				...scope,
				templateId: template.id,
				key: 'build',
				title: 'Build',
				offsetDays: 5,
				durationDays: 10,
				sortOrder: 2
			}
		]);
		await dataSource.getRepository(TaskTemplateDependency).save({
			...scope,
			templateId: template.id,
			fromKey: 'design',
			toKey: 'build',
			kind: TaskTemplateDependencyKindEnum.START_TO_START,
			lagDays: 2
		});

		const stored = await dataSource.getRepository(TaskTemplate).findOne({
			where: { id: TEMPLATE },
			relations: { tasks: true, dependencies: true }
		});

		expect(stored).toMatchObject({ kind: 'PROJECT', name: 'Website build', version: 1, isActive: true });
		const design = stored?.tasks?.find((task) => task.key === 'design');
		expect(design).toMatchObject({
			estimate: 7.5,
			weight: 0.25,
			offsetDays: 0,
			durationDays: 1,
			isMilestone: false
		});
		expect(stored?.dependencies).toEqual([
			expect.objectContaining({ fromKey: 'design', toKey: 'build', kind: 'SS', lagDays: 2 })
		]);
	});

	it(
		'maps every MikroORM column of the three entities onto the tables the migration created',
		async () => {
			const previous = process.env.DB_ORM;
			process.env.DB_ORM = 'mikro-orm';
			const missing: string[] = [];
			try {
				await jest.isolateModulesAsync(async () => {
					const entities = require('../core/entities');
					const { MikroORM, EntityCaseNamingStrategy, ReferenceKind } = require('@mikro-orm/core');
					const { BetterSqliteDriver } = require('@mikro-orm/better-sqlite');
					const orm = await MikroORM.init({
						driver: BetterSqliteDriver,
						dbName: ':memory:',
						entities: entities.coreEntities,
						namingStrategy: EntityCaseNamingStrategy,
						connect: false,
						allowGlobalContext: true,
						discovery: { warnWhenNoEntities: false }
					});
					try {
						for (const name of ['TaskTemplate', 'TaskTemplateTask', 'TaskTemplateDependency']) {
							const metadata = orm.getMetadata().find(name);
							const columns = tableColumns.get(metadata.tableName);
							for (const property of Object.values(metadata.properties) as EntityProperty[]) {
								const writesColumns =
									(property.kind === ReferenceKind.SCALAR && property.persist !== false) ||
									property.kind === ReferenceKind.MANY_TO_ONE;
								if (!writesColumns) continue;
								for (const column of property.fieldNames ?? []) {
									if (!columns?.has(column)) missing.push(`${metadata.tableName}.${column}`);
								}
							}
						}
					} finally {
						await orm.close(true);
					}
				});
			} finally {
				process.env.DB_ORM = previous;
			}
			expect(missing).toEqual([]);
		},
		TIMEOUT
	);
});

/** The empty database's own tables, which the kernel's earlier migrations create in a real run. */
class CreateReferencedTables1000000000000 implements MigrationInterface {
	name = 'CreateReferencedTables1000000000000';

	async up(queryRunner: QueryRunner): Promise<void> {
		for (const table of REFERENCED_TABLES) {
			await queryRunner.query(`CREATE TABLE "${table}" ("id" varchar PRIMARY KEY NOT NULL)`);
		}
	}

	async down(): Promise<void> {
		return undefined;
	}
}

/** Refuses to run before the core task-template tables exist, as the plugin migrations of that range would fail. */
async function assertTaskTemplateTables(queryRunner: QueryRunner, migration: string): Promise<void> {
	for (const table of TABLES) {
		if (!(await queryRunner.hasTable(table))) {
			throw new Error(`${migration} ran before ${table} existed`);
		}
	}
}

/** Stands for the plugin migration of `1791000094100`: a table whose foreign key names `task_template`. */
class CreateProjectTypeProbe1791000094100 implements MigrationInterface {
	name = 'CreateProjectTypeProbe1791000094100';

	async up(queryRunner: QueryRunner): Promise<void> {
		await assertTaskTemplateTables(queryRunner, this.name);
		await queryRunner.query(
			`CREATE TABLE "project_type_probe" ("id" varchar PRIMARY KEY NOT NULL, "defaultTemplateId" varchar, CONSTRAINT "FK_project_type_probe_template" FOREIGN KEY ("defaultTemplateId") REFERENCES "task_template" ("id") ON DELETE SET NULL)`
		);
	}

	async down(): Promise<void> {
		return undefined;
	}
}

/** Stands for the plugin migration of `1791000094110`: one detail row per template, which goes with it. */
class CreateProjectTemplateDetailProbe1791000094110 implements MigrationInterface {
	name = 'CreateProjectTemplateDetailProbe1791000094110';

	async up(queryRunner: QueryRunner): Promise<void> {
		await assertTaskTemplateTables(queryRunner, this.name);
		await queryRunner.query(
			`CREATE TABLE "project_template_detail_probe" ("id" varchar PRIMARY KEY NOT NULL, "taskTemplateId" varchar NOT NULL UNIQUE, CONSTRAINT "FK_project_template_detail_probe_template" FOREIGN KEY ("taskTemplateId") REFERENCES "task_template" ("id") ON DELETE CASCADE)`
		);
	}

	async down(): Promise<void> {
		return undefined;
	}
}

describe('the core task-template tables on a fresh database with every migration pending', () => {
	let dataSource: DataSource;
	let databasePath: string;

	beforeEach(() => jest.spyOn(console, 'log').mockImplementation(() => undefined));

	afterEach(async () => {
		jest.restoreAllMocks();
		if (dataSource?.isInitialized) {
			await dataSource.destroy();
		}
		fs.rmSync(databasePath, { force: true });
	});

	it('exist before the project-costing migrations of 1791000094100 and 1791000094110 reference them', async () => {
		databasePath = temporaryDatabasePath('task-template-order');
		// Listed as a run lists them, the kernel's directory first and the plugin classes after it, here reversed: the
		// order comes from the timestamps.
		dataSource = new DataSource({
			type: 'better-sqlite3',
			database: databasePath,
			migrations: [
				CreateProjectTemplateDetailProbe1791000094110,
				CreateProjectTypeProbe1791000094100,
				CreateTaskTemplateTables1791000094000,
				CreateReferencedTables1000000000000
			],
			synchronize: false,
			logging: false
		});
		await dataSource.initialize();

		const applied = await dataSource.runMigrations({ transaction: 'each' });

		expect(applied.map((migration) => migration.name)).toEqual([
			'CreateReferencedTables1000000000000',
			'CreateTaskTemplateTables1791000094000',
			'CreateProjectTypeProbe1791000094100',
			'CreateProjectTemplateDetailProbe1791000094110'
		]);
		await dataSource.query('PRAGMA foreign_keys = ON');
		await dataSource.query(`INSERT INTO "tenant" ("id") VALUES (?)`, [TENANT]);
		await dataSource.query(`INSERT INTO "organization" ("id") VALUES (?)`, [ORGANIZATION]);
		await insertTemplate(dataSource, TEMPLATE);
		await dataSource.query(
			`INSERT INTO "project_template_detail_probe" ("id", "taskTemplateId") VALUES ('detail-1', ?)`,
			[TEMPLATE]
		);
		await dataSource.query(`DELETE FROM "task_template" WHERE "id" = ?`, [TEMPLATE]);
		expect(await dataSource.query(`SELECT "id" FROM "project_template_detail_probe"`)).toEqual([]);
	});

	it('takes a timestamp of the core range, below every migration of the project-costing range', () => {
		const timestamp = Number(/(\d{13})$/.exec(new CreateTaskTemplateTables1791000094000().name)?.[1]);

		expect(timestamp).toBeGreaterThanOrEqual(1791000094000);
		expect(timestamp).toBeLessThan(1791000094100);
		expect(TASK_TEMPLATE_TABLES.map((spec) => spec.table)).toEqual(TABLES);
	});
});

/** The tokens a module hands to the modules that import it. */
function exportedTokens(module: DynamicModule | Type<unknown>): unknown[] {
	const isDynamic = typeof module === 'object';
	if (isDynamic) {
		return ((module as DynamicModule).exports ?? []).map(tokenOf);
	}
	return ((Reflect.getMetadata(MODULE_METADATA.EXPORTS, module) ?? []) as unknown[]).map(tokenOf);
}

function tokenOf(entry: unknown): unknown {
	const isProviderObject = typeof entry === 'object' && entry !== null && 'provide' in entry;
	if (isProviderObject) {
		return (entry as { provide: unknown }).provide;
	}
	return entry;
}

/** A module that exports the same tokens as `module`, each with an empty value, and imports nothing. */
function standIn(module: DynamicModule | Type<unknown>, index: number): DynamicModule {
	@Module({})
	class StandIn {}
	Object.defineProperty(StandIn, 'name', { value: `StandIn${index}` });
	const tokens = exportedTokens(module);
	const providers: Provider[] = tokens.map((token) => ({ provide: token as string, useValue: {} }));
	return { module: StandIn, providers, exports: tokens as string[] };
}

describe('TaskTemplateModule', () => {
	it('loads with no plugin: every provider it declares resolves through the core modules it imports', async () => {
		const imports = (Reflect.getMetadata(MODULE_METADATA.IMPORTS, TaskTemplateModule) ?? []) as Array<
			DynamicModule | Type<unknown>
		>;
		let builder = Test.createTestingModule({ imports: [TaskTemplateModule] });
		imports.forEach((imported, index) => {
			builder = builder.overrideModule(imported).useModule(standIn(imported, index));
		});

		const moduleRef = await builder.compile();

		const providers = (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, TaskTemplateModule) ?? []) as Array<
			Type<unknown>
		>;
		for (const provider of providers) {
			expect(moduleRef.select(TaskTemplateModule).get(provider, { strict: true })).toBeInstanceOf(provider);
		}
		await moduleRef.close();
	});

	it('imports nothing from a plugin, and its entities are core entities', () => {
		const sources = fs
			.readdirSync(__dirname, { recursive: true, encoding: 'utf8' })
			.filter((file) => file.endsWith('.ts') && !file.endsWith('.spec.ts'));
		const pluginImports = sources.filter((file) =>
			/from '(@gauzy\/plugin|.*\/plugins\/)/.test(fs.readFileSync(path.join(__dirname, file), 'utf8'))
		);

		expect(sources.length).toBeGreaterThan(0);
		expect(pluginImports).toEqual([]);
		expect(coreEntities).toEqual(expect.arrayContaining([TaskTemplate, TaskTemplateTask, TaskTemplateDependency]));
	});
});

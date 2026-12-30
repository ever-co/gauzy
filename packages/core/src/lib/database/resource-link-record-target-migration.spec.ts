import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { EntityMetadata as MikroOrmEntityMetadata } from '@mikro-orm/core';
import { DataSource, EntityMetadata, QueryRunner } from 'typeorm';
import { AddResourceLinkRecordTarget1791000201500 } from './migrations/1791000201500-AddResourceLinkRecordTarget';

/**
 * A resource link points to a URL or, since `AddResourceLinkRecordTarget`, to another record.
 *
 * The SQLite branch runs for real, against the `resource_link` table the migration chain leaves behind: its last
 * rebuild, read from that migration's source, so the fixture cannot drift from the shape an installation has. The
 * PostgreSQL and MySQL branches are checked by the statements they issue, against a stub that answers their catalogue
 * reads from what the statements before them left.
 */
const LAST_SQLITE_MIGRATION = '1740811220961-AlterBaseEntityAddDeletedByUserIdColumn.ts';
const TIMEOUT = 15 * 60 * 1000;

const NEW_COLUMNS = ['targetEntity', 'targetEntityId', 'role', 'linkedBy'];
const UNIQUE_KEY = 'UQ_resource_link_record_target';
const TARGET_INDEX = 'IDX_resource_link_tenant_target';

const TASK = '11111111-1111-4111-8111-111111111111';
const CONTACT = '22222222-2222-4222-8222-222222222222';

/** The `resource_link` CREATE TABLE and its indexes exactly as the migration chain leaves them. */
function currentSqliteSchema(): { table: string; indexes: string[] } {
	const source = fs.readFileSync(path.join(__dirname, 'migrations', LAST_SQLITE_MIGRATION), 'utf8');
	const up = source.slice(
		source.indexOf('public async sqliteUpQueryRunner'),
		source.indexOf('public async sqliteDownQueryRunner')
	);
	const tables = up.match(/CREATE TABLE "temporary_resource_link" \([^`]*\)/g) ?? [];
	const indexes = up.match(/CREATE INDEX "[^"]+" ON "resource_link" \([^)]*\)/g) ?? [];

	return {
		table: tables[tables.length - 1].replace('"temporary_resource_link"', '"resource_link"'),
		indexes: [...new Set(indexes)]
	};
}

/** Both ORMs' mapping of `resource_link`, built from the platform's entities. */
async function resourceLinkMappings(): Promise<{ typeOrm: EntityMetadata; mikroOrm: MikroOrmEntityMetadata }> {
	const { DB_ORM, DB_TYPE } = process.env;
	// The id columns are declared per database: these are the ones of the SQLite table below.
	Object.assign(process.env, { DB_ORM: 'mikro-orm', DB_TYPE: 'better-sqlite3' });
	let mappings: { typeOrm: EntityMetadata; mikroOrm: MikroOrmEntityMetadata };

	try {
		await jest.isolateModulesAsync(async () => {
			const { coreEntities } = require('../core/entities');
			const { DataSource } = require('typeorm');
			const { MikroORM, EntityCaseNamingStrategy } = require('@mikro-orm/core');
			const { BetterSqliteDriver } = require('@mikro-orm/better-sqlite');

			const dataSource = new DataSource({ type: 'better-sqlite3', database: ':memory:', entities: coreEntities });
			await dataSource.buildMetadatas();
			const orm = await MikroORM.init({
				driver: BetterSqliteDriver,
				dbName: ':memory:',
				entities: coreEntities,
				namingStrategy: EntityCaseNamingStrategy,
				connect: false,
				allowGlobalContext: true,
				discovery: { warnWhenNoEntities: false }
			});
			mappings = {
				typeOrm: dataSource.getMetadata('resource_link'),
				mikroOrm: orm.getMetadata().get('ResourceLink')
			};
			await orm.close(true);
		});
	} finally {
		for (const [name, value] of Object.entries({ DB_ORM, DB_TYPE })) {
			if (value === undefined) delete process.env[name];
			else process.env[name] = value;
		}
	}

	return mappings;
}

describe('AddResourceLinkRecordTarget on SQLite', () => {
	let dbPath: string;
	let dataSource: DataSource;

	const insert = (row: Record<string, unknown>) => {
		const columns = Object.keys(row);
		return dataSource.query(
			`INSERT INTO "resource_link" (${columns.map((column) => `"${column}"`).join(', ')}) VALUES (${columns
				.map(() => '?')
				.join(', ')})`,
			columns.map((column) => row[column])
		);
	};

	const webLink = (id: string, extra: Record<string, unknown> = {}) =>
		insert({ id, title: `Link ${id}`, url: `https://example.com/${id}`, entity: 'Task', entityId: TASK, ...extra });

	const recordLink = (id: string, extra: Record<string, unknown> = {}) =>
		insert({
			id,
			title: '',
			entity: 'Task',
			entityId: TASK,
			targetEntity: 'OrganizationContact',
			targetEntityId: CONTACT,
			role: 'RELATED',
			linkedBy: 'PERSON',
			...extra
		});

	const links = () => dataSource.query(`SELECT * FROM "resource_link" ORDER BY "id"`);
	const columns = (): Promise<Array<{ name: string; type: string; notnull: number }>> =>
		dataSource.query(`PRAGMA table_info("resource_link")`);
	const foreignKeys = () => dataSource.query(`PRAGMA foreign_key_list("resource_link")`);
	const indexNames = async (): Promise<string[]> =>
		(
			await dataSource.query(
				`SELECT "name" FROM "sqlite_master" WHERE "type" = 'index' AND "tbl_name" = 'resource_link' AND "sql" IS NOT NULL ORDER BY "name"`
			)
		).map((index: { name: string }) => index.name);

	/** Everything `sqlite_master` holds about the table, and its rows. */
	const wholeTable = async () => ({
		schema: await dataSource.query(
			`SELECT "name", "sql" FROM "sqlite_master" WHERE "tbl_name" = 'resource_link' ORDER BY "name"`
		),
		links: await links()
	});

	const up = () => dataSource.runMigrations({ transaction: 'each' });
	const down = () => dataSource.undoLastMigration({ transaction: 'each' });

	/** Runs `up` once more, past the record of what ran, and answers the statements that change something. */
	const upAgain = async (): Promise<string[]> => {
		const queryRunner = dataSource.createQueryRunner();
		const query = jest.spyOn(queryRunner, 'query');
		try {
			await new AddResourceLinkRecordTarget1791000201500().up(queryRunner);
			return query.mock.calls.map(([sql]) => sql).filter((sql) => !/^(SELECT|PRAGMA)/.test(sql));
		} finally {
			query.mockRestore();
			await queryRunner.release();
		}
	};

	beforeEach(async () => {
		jest.spyOn(console, 'log').mockImplementation(() => undefined);
		dbPath = path.join(os.tmpdir(), `gauzy-record-target-${process.pid}-${Date.now()}-${Math.random()}.sqlite3`);
		dataSource = new DataSource({
			type: 'better-sqlite3',
			database: dbPath,
			migrations: [AddResourceLinkRecordTarget1791000201500],
			synchronize: false,
			logging: false
		});
		await dataSource.initialize();

		const { table, indexes } = currentSqliteSchema();
		for (const name of new Set([...table.matchAll(/REFERENCES "([^"]+)"/g)].map(([, name]) => name))) {
			await dataSource.query(`CREATE TABLE "${name}" ("id" varchar PRIMARY KEY NOT NULL)`);
		}
		await dataSource.query(table);
		for (const index of indexes) {
			await dataSource.query(index);
		}
		await webLink('l-1', { metaData: '{"title":"Example"}' });
		await webLink('l-2', { deletedAt: '2026-01-01 00:00:00' });
	});

	afterEach(async () => {
		jest.restoreAllMocks();
		if (dataSource?.isInitialized) {
			await dataSource.destroy();
		}
		fs.rmSync(dbPath, { force: true });
	});

	it('control: before the migration a link needs a URL', async () => {
		await expect(insert({ id: 'l-3', title: '', entity: 'Task', entityId: TASK })).rejects.toThrow(
			/NOT NULL constraint failed: resource_link\.url/
		);
	});

	it('keeps every link, column, foreign key and index, and adds its own', async () => {
		const before = {
			links: await links(),
			columns: await columns(),
			foreignKeys: await foreignKeys(),
			indexes: await indexNames()
		};
		expect(before.links).toHaveLength(2);
		expect(before.foreignKeys.length).toBeGreaterThan(0);
		expect(before.indexes.length).toBeGreaterThan(0);

		await up();

		const empty = Object.fromEntries(NEW_COLUMNS.map((column) => [column, null]));
		expect(await links()).toEqual(before.links.map((link: object) => ({ ...link, ...empty })));
		const after = await columns();
		expect(after.slice(0, before.columns.length)).toEqual(
			before.columns.map((column) => (column.name === 'url' ? { ...column, notnull: 0 } : column))
		);
		expect(after.slice(before.columns.length).map(({ name }) => name)).toEqual(NEW_COLUMNS);
		expect(await foreignKeys()).toEqual(before.foreignKeys);
		expect(await indexNames()).toEqual([...before.indexes, TARGET_INDEX, UNIQUE_KEY].sort());
	});

	it('keeps a column added to the table since its last rebuild', async () => {
		await dataSource.query(`ALTER TABLE "resource_link" ADD COLUMN "position" integer`);
		await dataSource.query(`UPDATE "resource_link" SET "position" = 7 WHERE "id" = 'l-1'`);

		await up();

		expect((await links()).map((link: { position: number }) => link.position)).toEqual([7, null]);
	});

	it('changes nothing on a second run', async () => {
		await up();
		await recordLink('l-3');
		const before = await wholeTable();

		expect(await upAgain()).toEqual([]);
		expect(await wholeTable()).toEqual(before);
	});

	it('links two records once, and leaves the links to a URL out of the rule', async () => {
		await up();
		await recordLink('l-3');

		await expect(recordLink('l-4')).rejects.toThrow(/UNIQUE constraint failed/);
		await expect(recordLink('l-5', { targetEntityId: TASK })).resolves.toBeDefined();
		await expect(webLink('l-6', { url: 'https://example.com/l-1' })).resolves.toBeDefined();
	});

	it('is reverted while every link has a URL, and runs again', async () => {
		const before = { ...(await wholeTable()), columns: await columns(), indexes: await indexNames() };
		await up();
		await down();

		expect({ columns: await columns(), indexes: await indexNames(), links: await links() }).toEqual({
			columns: before.columns,
			indexes: before.indexes,
			links: before.links
		});

		await up();
		await expect(recordLink('l-3')).resolves.toBeDefined();
	});

	it('refuses to be reverted once a link points to a record, and changes nothing', async () => {
		await up();
		await recordLink('l-3', { deletedAt: '2026-01-01 00:00:00' });
		const before = await wholeTable();

		await expect(down()).rejects.toThrow(/1 link\(s\) between records exist/);

		expect(await wholeTable()).toEqual(before);
	});

	it(
		'gives the table both ORMs map',
		async () => {
			await up();
			const { typeOrm, mikroOrm } = await resourceLinkMappings();
			const migrated = await columns();
			const optional = migrated.filter(({ notnull }) => !notnull).map(({ name }) => name);

			expect(typeOrm.columns.map(({ databaseName }) => databaseName).sort()).toEqual(
				migrated.map(({ name }) => name).sort()
			);
			for (const name of [...NEW_COLUMNS, 'url']) {
				expect(optional).toContain(name);
				expect(typeOrm.findColumnWithPropertyName(name)).toMatchObject({ isNullable: true });
				expect(mikroOrm.properties[name as never]).toMatchObject({ nullable: true, fieldNames: [name] });
				const [{ type }] = migrated.filter((column) => column.name === name);
				const { length } = typeOrm.findColumnWithPropertyName(name);
				expect(type.match(/\((\d+)\)/)?.[1] ?? '').toBe(length);
			}

			// Read back from the index itself, so a schema diff finds nothing to change.
			const [unique] = typeOrm.indices.filter(({ name }) => name === UNIQUE_KEY);
			const [{ sql }] = await dataSource.query(`SELECT "sql" FROM "sqlite_master" WHERE "name" = ?`, [
				UNIQUE_KEY
			]);
			expect(unique.isUnique).toBe(true);
			expect(sql).toBe(
				`CREATE UNIQUE INDEX "${UNIQUE_KEY}" ON "resource_link" (${unique.columns
					.map(({ databaseName }) => `"${databaseName}"`)
					.join(', ')}) WHERE ${unique.where}`
			);
			expect(
				typeOrm.indices.find(({ name }) => name === TARGET_INDEX)?.columns.map((it) => it.databaseName)
			).toEqual(['tenantId', 'targetEntity', 'targetEntityId']);
			expect(mikroOrm.indexes.map(({ name }) => name)).toEqual(
				expect.arrayContaining([UNIQUE_KEY, TARGET_INDEX])
			);
			expect(mikroOrm.uniques.map(({ properties }) => properties)).toContainEqual([
				'entity',
				'entityId',
				'targetEntity',
				'targetEntityId'
			]);
		},
		TIMEOUT
	);
});

/**
 * A query runner that records the DDL it is given and keeps the columns, the indexes and the nullability of `url`, so
 * the catalogue reads answer what the statements before them left.
 */
function scriptedRunner(type: 'postgres' | 'mysql', recordLinks = 0) {
	const statements: string[] = [];
	const present = new Set<string>();
	let urlRequired = true;

	const query = async (sql: string, parameters: unknown[] = []) => {
		if (/is_nullable/i.test(sql)) {
			return urlRequired ? [{ found: 1 }] : [];
		}
		if (/COUNT\(\*\)/.test(sql)) {
			// Both drivers answer a count as text or a number; PostgreSQL's bigint is text.
			return [{ links: String(recordLinks) }];
		}
		if (/information_schema|pg_indexes/i.test(sql)) {
			return present.has(String(parameters[1])) ? [{ found: 1 }] : [];
		}
		if (!/^(CREATE|DROP|ALTER) /.test(sql)) {
			return [];
		}
		statements.push(sql);
		const [, added] = /(?:ADD COLUMN|INDEX) ["`](\w+)/.exec(sql) ?? [];
		const [, dropped] = /DROP (?:COLUMN|INDEX) ["`](\w+)/.exec(sql) ?? [];
		if (dropped) present.delete(dropped);
		else if (added) present.add(added);
		if (/COLUMN ["`]url["`]/.test(sql)) urlRequired = /SET NOT NULL|text NOT NULL/.test(sql);
		return [];
	};

	const queryRunner = { connection: { options: { type } }, isTransactionActive: false, query };
	return { queryRunner: queryRunner as unknown as QueryRunner, statements, present };
}

describe('AddResourceLinkRecordTarget on PostgreSQL and MySQL, by its statements', () => {
	const migration = new AddResourceLinkRecordTarget1791000201500();

	const UP = {
		postgres: [
			`ALTER TABLE "resource_link" ALTER COLUMN "url" DROP NOT NULL`,
			`ALTER TABLE "resource_link" ADD COLUMN "targetEntity" character varying(64)`,
			`ALTER TABLE "resource_link" ADD COLUMN "targetEntityId" uuid`,
			`ALTER TABLE "resource_link" ADD COLUMN "role" character varying(32)`,
			`ALTER TABLE "resource_link" ADD COLUMN "linkedBy" character varying(16)`,
			`CREATE UNIQUE INDEX "${UNIQUE_KEY}" ON "resource_link" ("entity", "entityId", "targetEntity", "targetEntityId") WHERE "targetEntityId" IS NOT NULL`,
			`CREATE INDEX "${TARGET_INDEX}" ON "resource_link" ("tenantId", "targetEntity", "targetEntityId")`
		],
		// No filtered index: the key stays unique, and the rows without a target hold NULL in it.
		mysql: [
			`ALTER TABLE \`resource_link\` MODIFY COLUMN \`url\` text NULL`,
			`ALTER TABLE \`resource_link\` ADD COLUMN \`targetEntity\` varchar(64) NULL`,
			`ALTER TABLE \`resource_link\` ADD COLUMN \`targetEntityId\` varchar(36) NULL`,
			`ALTER TABLE \`resource_link\` ADD COLUMN \`role\` varchar(32) NULL`,
			`ALTER TABLE \`resource_link\` ADD COLUMN \`linkedBy\` varchar(16) NULL`,
			`CREATE UNIQUE INDEX \`${UNIQUE_KEY}\` ON \`resource_link\` (\`entity\`, \`entityId\`, \`targetEntity\`, \`targetEntityId\`)`,
			`CREATE INDEX \`${TARGET_INDEX}\` ON \`resource_link\` (\`tenantId\`, \`targetEntity\`, \`targetEntityId\`)`
		]
	};

	const DOWN = {
		postgres: [
			`DROP INDEX "${TARGET_INDEX}"`,
			`DROP INDEX "${UNIQUE_KEY}"`,
			...[...NEW_COLUMNS].reverse().map((column) => `ALTER TABLE "resource_link" DROP COLUMN "${column}"`),
			`ALTER TABLE "resource_link" ALTER COLUMN "url" SET NOT NULL`
		],
		mysql: [
			`DROP INDEX \`${TARGET_INDEX}\` ON \`resource_link\``,
			`DROP INDEX \`${UNIQUE_KEY}\` ON \`resource_link\``,
			...[...NEW_COLUMNS].reverse().map((column) => `ALTER TABLE \`resource_link\` DROP COLUMN \`${column}\``),
			`ALTER TABLE \`resource_link\` MODIFY COLUMN \`url\` text NOT NULL`
		]
	};

	beforeEach(() => jest.spyOn(console, 'log').mockImplementation(() => undefined));
	afterEach(() => jest.restoreAllMocks());

	it.each(['postgres', 'mysql'] as const)(
		'adds the target on %s, nothing on a second run, and reverts',
		async (type) => {
			const { queryRunner, statements } = scriptedRunner(type);

			await migration.up(queryRunner);
			expect(statements.splice(0)).toEqual(UP[type]);

			await migration.up(queryRunner);
			expect(statements.splice(0)).toEqual([]);

			await migration.down(queryRunner);
			expect(statements.splice(0)).toEqual(DOWN[type]);

			await migration.down(queryRunner);
			expect(statements).toEqual([]);
		}
	);

	it('finishes on MySQL a run that stopped half way', async () => {
		const { queryRunner, statements, present } = scriptedRunner('mysql');
		await migration.up(queryRunner);
		statements.splice(0);
		present.delete('linkedBy');
		present.delete(TARGET_INDEX);

		await migration.up(queryRunner);

		expect(statements).toEqual([UP.mysql[4], UP.mysql[6]]);
	});

	it.each(['postgres', 'mysql'] as const)(
		'refuses to be reverted on %s while links between records exist, and changes nothing',
		async (type) => {
			const { queryRunner, statements } = scriptedRunner(type, 3);
			await migration.up(queryRunner);
			statements.splice(0);

			await expect(migration.down(queryRunner)).rejects.toThrow(/3 link\(s\) between records exist/);

			expect(statements).toEqual([]);
		}
	);
});

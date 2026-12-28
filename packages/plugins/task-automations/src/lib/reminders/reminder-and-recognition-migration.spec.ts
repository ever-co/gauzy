/**
 * The migration of the reminder and recognition tables on a real SQLite database (up, up again, down), the statements
 * it spells for PostgreSQL and MySQL, and the two entities against those tables: the same columns, with the same
 * nullability, on both ORMs.
 *
 * The kernel barrel boots the whole application graph; the entities read only the entity graph and the decorators, and
 * the migration only the migration helpers.
 */
jest.mock('@gauzy/core', () => ({
	...jest.requireActual('@gauzy/core/src/lib/core/entities/internal'),
	...jest.requireActual('@gauzy/core/src/lib/core/decorators/entity'),
	...jest.requireActual('@gauzy/core/src/lib/database/migration-helpers')
}));

import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DataSource, getMetadataArgsStorage, QueryRunner } from 'typeorm';

type EntityName = 'Reminder' | 'RecognitionEntry';
type EntityClass = abstract new (...args: never[]) => unknown;
type MigrationModule = typeof import('../database/migrations/1791000032130-CreateReminderAndRecognitionTables');

/** The two members of MikroORM's `MetadataStorage` this spec reads. */
interface IMikroOrmStorage {
	PATH_SYMBOL: symbol;
	getMetadata(className: string, path: string): { properties: Record<string, { nullable?: boolean }> };
}

interface ILoadedEntities {
	classes: Record<EntityName, EntityClass>;
	mikroOrmStorage: IMikroOrmStorage;
}

/** A column and whether it takes a null. */
type ColumnShape = [name: string, nullable: boolean];

const ENTITIES: Record<EntityName, { file: string; table: string }> = {
	Reminder: { file: './reminder.entity', table: 'reminder' },
	RecognitionEntry: { file: '../recognition/recognition-entry.entity', table: 'recognition_entry' }
};

const NAMES = Object.keys(ENTITIES) as EntityName[];

/** Loading the entity graph twice, once per ORM, takes longer than a test's default five seconds. */
const LOAD_TIMEOUT_MS = 180_000;

function sorted(columns: ColumnShape[]): ColumnShape[] {
	return [...columns].sort(([left], [right]) => left.localeCompare(right));
}

/**
 * The decorators register the active ORM's mapping when the class is defined, so each half loads the entities in a
 * fresh module registry under its own `DB_ORM`.
 */
async function loadEntities(orm: 'typeorm' | 'mikro-orm'): Promise<ILoadedEntities> {
	const previous = process.env['DB_ORM'];
	process.env['DB_ORM'] = orm;
	let loaded: ILoadedEntities | undefined;
	try {
		await jest.isolateModulesAsync(async () => {
			const classes = {} as Record<EntityName, EntityClass>;
			for (const name of NAMES) {
				classes[name] = require(ENTITIES[name].file)[name];
			}
			loaded = { classes, mikroOrmStorage: require('@mikro-orm/core').MetadataStorage };
		});
	} finally {
		if (previous === undefined) {
			delete process.env['DB_ORM'];
		} else {
			process.env['DB_ORM'] = previous;
		}
	}
	return loaded as ILoadedEntities;
}

/** The columns an entity declares itself, as TypeORM maps them. */
function typeOrmColumnsOf(entity: EntityClass): ColumnShape[] {
	const own = getMetadataArgsStorage().columns.filter((args) => args.target === entity);
	return sorted(own.map((args) => [args.propertyName, args.options.nullable === true]));
}

/** The indexes an entity declares itself, as TypeORM maps them: a unique one is marked. */
function typeOrmIndexesOf(entity: EntityClass): string[] {
	const own = getMetadataArgsStorage().indices.filter((args) => args.target === entity);
	return own.map((args) => `${args.name}${args.unique ? ' unique' : ''}`).sort();
}

/** The columns an entity declares itself, as MikroORM maps them. */
function mikroOrmColumnsOf(entity: EntityClass, storage: IMikroOrmStorage): ColumnShape[] {
	const metadata = storage.getMetadata(entity.name, Reflect.get(entity, storage.PATH_SYMBOL));
	const properties = Object.entries(metadata.properties);
	return sorted(properties.map(([name, property]) => [name, property.nullable === true]));
}

/** A runner of a dialect without a server here: every table and index is missing, and each statement is recorded. */
function recordingRunner(type: 'postgres' | 'mysql') {
	const statements: string[] = [];
	const queryRunner = {
		connection: { options: { type } },
		hasTable: async () => false,
		query: async (sql: string) => {
			statements.push(sql);
			return [];
		}
	} as unknown as QueryRunner;
	return { queryRunner, statements };
}

describe('the reminder and recognition tables', () => {
	let typeOrm: ILoadedEntities;
	let mikroOrm: ILoadedEntities;
	let migrations: MigrationModule;
	const migration = () => new migrations.CreateReminderAndRecognitionTables1791000032130();

	let directory: string;
	let dataSource: DataSource;
	let queryRunner: QueryRunner;

	const schemaObjects = async (): Promise<string[]> => {
		const rows: Array<{ name: string }> = await dataSource.query(
			`SELECT "name" FROM "sqlite_master" WHERE "tbl_name" IN ('reminder', 'recognition_entry') AND "name" NOT LIKE 'sqlite_%' ORDER BY "name"`
		);
		return rows.map((row) => row.name);
	};
	const addReminder = (columns: Record<string, unknown>) => {
		const row: Record<string, unknown> = {
			id: randomUUID(),
			tenantId: 'acme',
			recipientUserId: 'ada',
			remindAt: '2027-01-04 09:00:00.000',
			title: 'Renew the contract',
			category: 'reminder',
			source: 'FEATURE',
			...columns
		};
		const names = Object.keys(row).map((name) => `"${name}"`);
		const values = names.map(() => '?').join(', ');
		return dataSource.query(`INSERT INTO "reminder" (${names.join(', ')}) VALUES (${values})`, Object.values(row));
	};

	beforeAll(async () => {
		directory = mkdtempSync(join(tmpdir(), 'gauzy-reminder-tables-'));
		// Before the migration: once `@gauzy/core` is loaded outside, the isolated loads would share its one mapping.
		typeOrm = await loadEntities('typeorm');
		mikroOrm = await loadEntities('mikro-orm');
		migrations = jest.requireActual('../database/migrations/1791000032130-CreateReminderAndRecognitionTables');
	}, LOAD_TIMEOUT_MS);

	afterAll(() => rmSync(directory, { recursive: true, force: true }));

	beforeEach(async () => {
		dataSource = new DataSource({
			type: 'better-sqlite3',
			database: join(directory, `${randomUUID()}.sqlite3`),
			synchronize: false,
			logging: false
		});
		await dataSource.initialize();
		for (const table of ['tenant', 'organization', 'user', 'employee']) {
			await dataSource.query(`CREATE TABLE "${table}" ("id" varchar PRIMARY KEY NOT NULL)`);
		}
		await dataSource.query(`INSERT INTO "tenant" ("id") VALUES ('acme'), ('bluebird')`);
		await dataSource.query(`INSERT INTO "user" ("id") VALUES ('ada')`);
		await dataSource.query(`INSERT INTO "employee" ("id") VALUES ('giver'), ('receiver')`);
		queryRunner = dataSource.createQueryRunner();
		await migration().up(queryRunner);
	});

	afterEach(async () => {
		await queryRunner.release();
		await dataSource.destroy();
	});

	describe('on SQLite', () => {
		it('creates both tables with their indexes', async () => {
			const names = await schemaObjects();

			expect(names).toEqual(expect.arrayContaining(['reminder', 'recognition_entry']));
			expect(names).toEqual(
				expect.arrayContaining([
					'UQ_reminder_source_key',
					'IDX_reminder_status_remind_at',
					'IDX_reminder_recipient_status',
					'IDX_reminder_record',
					'IDX_recognition_entry_receiver_created',
					'IDX_recognition_entry_giver_period',
					'IDX_recognition_entry_organization_period'
				])
			);
		});

		it('changes no table and loses no row when it runs a second time', async () => {
			await addReminder({ sourceKey: 'contract:1:renewal' });
			const before = await schemaObjects();
			const query = jest.spyOn(queryRunner, 'query');

			await migration().up(queryRunner);

			const written = query.mock.calls.filter(([sql]) => /^\s*(CREATE|ALTER|DROP)/i.test(String(sql)));
			expect(written).toEqual([]);
			expect(await schemaObjects()).toEqual(before);
			expect(await dataSource.query(`SELECT "status" FROM "reminder"`)).toEqual([{ status: 'PENDING' }]);
		});

		it('keeps one reminder per source key of a tenant, and any number without one', async () => {
			await addReminder({ sourceKey: 'contract:1:renewal' });

			await expect(addReminder({ sourceKey: 'contract:1:renewal' })).rejects.toThrow(/UNIQUE/);
			await addReminder({ sourceKey: 'contract:1:renewal', tenantId: 'bluebird' });
			await addReminder({ sourceKey: null });
			await addReminder({ sourceKey: null });
			expect(await dataSource.query(`SELECT COUNT(*) AS "count" FROM "reminder"`)).toEqual([{ count: 4 }]);
		});

		it("deletes a person's reminders with their user, and keeps a recognition whose giver leaves", async () => {
			await addReminder({});
			await dataSource.query(
				`INSERT INTO "recognition_entry" ("id", "tenantId", "giverEmployeeId", "receiverEmployeeId", "message", "source", "period") VALUES ('r1', 'acme', 'giver', 'receiver', 'Thank you', 'PERSON', '2027-01')`
			);
			await dataSource.query('PRAGMA foreign_keys = ON');

			await dataSource.query(`DELETE FROM "user" WHERE "id" = 'ada'`);
			await dataSource.query(`DELETE FROM "employee" WHERE "id" = 'giver'`);

			expect(await dataSource.query(`SELECT * FROM "reminder"`)).toEqual([]);
			expect(
				await dataSource.query(`SELECT "giverEmployeeId", "points", "isPrivate" FROM "recognition_entry"`)
			).toEqual([{ giverEmployeeId: null, points: 0, isPrivate: 0 }]);
		});

		it('drops both tables on the way down, and creates them again', async () => {
			await migration().down(queryRunner);
			expect(await schemaObjects()).toEqual([]);

			await migration().up(queryRunner);
			expect(await schemaObjects()).toEqual(expect.arrayContaining(['reminder', 'recognition_entry']));
		});
	});

	it.each([
		['postgres', '"sourceKey" character varying(160) NULL', '"remindAt" TIMESTAMP NOT NULL'],
		['mysql', '`sourceKey` varchar(160) NULL', '`remindAt` datetime(6) NOT NULL']
	] as const)('spells both tables and the unique source key for %s', async (type, sourceKey, remindAt) => {
		const recording = recordingRunner(type);

		await migration().up(recording.queryRunner);

		const created = recording.statements.filter((sql) => sql.startsWith('CREATE TABLE'));
		expect(created).toHaveLength(2);
		expect(created[0]).toContain(sourceKey);
		expect(created[0]).toContain(remindAt);
		const unique = recording.statements.filter((sql) => sql.startsWith('CREATE UNIQUE INDEX'));
		expect(unique).toHaveLength(1);
		expect(unique[0]).toContain('UQ_reminder_source_key');
	});

	describe('as the entities map them', () => {
		/** The columns of a table, the tenant base columns aside. */
		async function ownColumnsOf(table: string): Promise<ColumnShape[]> {
			const { tenantOrganizationBaseColumns } = jest.requireActual(
				'@gauzy/core/src/lib/database/migration-helpers'
			);
			await dataSource.query(
				`CREATE TABLE IF NOT EXISTS "base_probe" (${tenantOrganizationBaseColumns('sqlite')})`
			);
			const base: Array<{ name: string }> = await dataSource.query(`PRAGMA table_info("base_probe")`);
			const baseNames = new Set(base.map((column) => column.name));
			const columns: Array<{ name: string; notnull: number }> = await dataSource.query(
				`PRAGMA table_info("${table}")`
			);
			const own = columns.filter((column) => !baseNames.has(column.name));
			return sorted(own.map((column) => [column.name, column.notnull === 0]));
		}

		it.each(NAMES)('%s maps every column of its table on TypeORM, nullable where the table is', async (name) => {
			const table = await ownColumnsOf(ENTITIES[name].table);

			expect(typeOrmColumnsOf(typeOrm.classes[name])).toEqual(table);
		});

		it.each(NAMES)('%s maps the same columns on MikroORM', async (name) => {
			const table = await ownColumnsOf(ENTITIES[name].table);

			expect(mikroOrmColumnsOf(mikroOrm.classes[name], mikroOrm.mikroOrmStorage)).toEqual(table);
		});

		it('names the indexes the migration creates', async () => {
			const created = await schemaObjects();

			for (const name of NAMES) {
				const mapped = typeOrmIndexesOf(typeOrm.classes[name]);
				const missing = mapped.filter((index) => !created.includes(index.replace(' unique', '')));
				expect(mapped.length).toBeGreaterThan(0);
				expect(missing).toEqual([]);
			}
			expect(typeOrmIndexesOf(typeOrm.classes.Reminder)).toContain('UQ_reminder_source_key unique');
		});
	});
});

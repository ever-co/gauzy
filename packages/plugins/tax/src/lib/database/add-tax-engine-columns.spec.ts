// cspell:ignore xinfo
/**
 * The kernel barrel boots the whole application graph; the migration reads only the dialect helpers, so the
 * barrel is the helpers' own module here.
 */
jest.mock('@gauzy/core', () => jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'));

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DataSource, MigrationInterface, QueryRunner } from 'typeorm';
import { CreateTaxLineTable1791000000070 } from '@gauzy/core/src/lib/database/migrations/1791000000070-CreateTaxLineTable';
import { CreateTaxTables1791000000140 } from './migrations/1791000000140-CreateTaxTables';
import { CreateTaxRatePartTable1791000000145 } from './migrations/1791000000145-CreateTaxRatePartTable';
import { CreateTaxRegimeTables1791000000146 } from './migrations/1791000000146-CreateTaxRegimeTables';
import { AddTaxEngineColumns1791000078110 } from './migrations/1791000078110-AddTaxEngineColumns';
import { calculationBasisOf } from '../tax-rate/calculation-basis';
import { TaxAmountType } from '../tax.types';
import { taxMysqlMigrationLockName } from './migration-support';
import { parameterMismatch } from './testing/bound-parameters';

type Row = Record<string, unknown>;

/** A column as SQLite describes it: its declared type, whether it is `NOT NULL`, and its default. */
type ColumnShape = [name: string, type: string, notNull: number, defaultValue: string | null];

const UPDATED_AT = '2026-01-01 00:00:00';
const ORGANIZATION = 'organization-acme';

/** What `PRAGMA table_xinfo` reports for every column the migration adds. */
const ADDED_COLUMNS: Record<string, ColumnShape[]> = {
	tax_rate: [
		['calculationBasis', 'varchar(24)', 1, "'NET'"],
		['basisRateCodes', 'TEXT', 0, null],
		['perUnitMeasure', 'varchar(16)', 0, null],
		['distributionKey', 'varchar(16)', 0, null],
		['costTreatment', 'varchar(24)', 1, "'PAYABLE'"],
		['zeroKind', 'varchar(24)', 0, null],
		['zeroReasonCode', 'varchar(64)', 0, null],
		['isEnabled', 'boolean', 1, '1'],
		['supersededById', 'varchar', 0, null],
		['sourcePackKey', 'varchar(64)', 0, null],
		['sourcePackVersion', 'varchar(32)', 0, null],
		['isLocallyModified', 'boolean', 1, '0']
	],
	tax_rate_part: [
		['recoverablePercent', 'numeric(9,6)', 1, '100'],
		['legKind', 'varchar(24)', 0, null]
	],
	tax_regime: [
		['kind', 'varchar(24)', 1, "'STANDARD'"],
		['taxPointBasis', 'varchar(16)', 1, "'DOCUMENT_DATE'"],
		['legalMention', 'TEXT', 0, null],
		['defaultForDirection', 'varchar(8)', 0, null],
		['channelIds', 'TEXT', 0, null],
		['isEnabled', 'boolean', 1, '1'],
		['sourcePackKey', 'varchar(64)', 0, null],
		['sourcePackVersion', 'varchar(32)', 0, null],
		['isLocallyModified', 'boolean', 1, '0']
	],
	tax_line: [
		['documentType', 'varchar(48)', 0, null],
		['documentId', 'varchar', 0, null],
		['lineKind', 'varchar(16)', 0, null],
		['zeroKind', 'varchar(24)', 0, null],
		['organizationCurrency', 'varchar(3)', 0, null],
		['organizationBaseAmount', 'numeric(20,6)', 0, null],
		['organizationAmount', 'numeric(20,6)', 0, null],
		['nonRecoverableAmount', 'numeric(20,6)', 0, null],
		['costAmount', 'numeric(20,6)', 0, null],
		['exchangeRate', 'numeric(20,10)', 0, null],
		['ledgerAccountId', 'varchar', 0, null],
		['isManual', 'boolean', 1, '0'],
		['overriddenById', 'varchar', 0, null],
		['overrideReason', 'TEXT', 0, null],
		['trace', 'TEXT', 0, null]
	]
};

const TABLES = Object.keys(ADDED_COLUMNS);

/** The rates Acme holds today, by what says how each is applied. */
const RATES: Array<{ id: string; isCompound: number; amountType: string; deletedAt: string | null }> = [
	{ id: 'rate-net', isCompound: 0, amountType: 'PERCENT', deletedAt: null },
	{ id: 'rate-compound', isCompound: 1, amountType: 'PERCENT', deletedAt: null },
	{ id: 'rate-fixed', isCompound: 0, amountType: 'FIXED', deletedAt: null },
	{ id: 'rate-compound-fixed', isCompound: 1, amountType: 'FIXED', deletedAt: null },
	{ id: 'rate-retired', isCompound: 1, amountType: 'PERCENT', deletedAt: UPDATED_AT }
];

/**
 * A throwaway SQLite database whose tax tables are the ones the earlier migrations create, holding the rows an
 * organization has before this migration runs.
 */
class TaxEngineDatabase {
	private constructor(
		readonly dataSource: DataSource,
		private readonly file: string
	) {}

	static async open(): Promise<TaxEngineDatabase> {
		const file = path.join(os.tmpdir(), `gauzy-tax-engine-${process.pid}-${Date.now()}-${Math.random()}.sqlite3`);
		const dataSource = new DataSource({
			type: 'better-sqlite3',
			database: file,
			synchronize: false,
			logging: false
		});
		await dataSource.initialize();
		const database = new TaxEngineDatabase(dataSource, file);
		// A fixture that failed to set up is never handed to the test, so its teardown cannot close it.
		try {
			await database.prepare();
		} catch (error) {
			await database.close();
			throw error;
		}
		return database;
	}

	async close(): Promise<void> {
		if (this.dataSource.isInitialized) {
			await this.dataSource.destroy();
		}
		fs.rmSync(this.file, { force: true });
	}

	async run(migration: MigrationInterface, direction: 'up' | 'down'): Promise<void> {
		const queryRunner = this.dataSource.createQueryRunner();
		try {
			await migration[direction](queryRunner);
		} finally {
			await queryRunner.release();
		}
	}

	async runTaxEngineColumns(direction: 'up' | 'down'): Promise<void> {
		await this.run(new AddTaxEngineColumns1791000078110(), direction);
	}

	/** Runs the migration up, with `write` changing the database right after the first backfill statement. */
	async runTaxEngineColumnsUpWith(write: () => Promise<void>): Promise<void> {
		const queryRunner = this.dataSource.createQueryRunner();
		const query = queryRunner.query.bind(queryRunner);
		let hasWritten = false;
		jest.spyOn(queryRunner, 'query').mockImplementation(async (sql, parameters) => {
			const result = await query(sql, parameters);
			const isBackfill = sql.startsWith('UPDATE "tax_rate"');
			const writesNow = isBackfill && !hasWritten;
			if (writesNow) {
				hasWritten = true;
				await write();
			}
			return result;
		});
		try {
			await new AddTaxEngineColumns1791000078110().up(queryRunner);
		} finally {
			await queryRunner.release();
		}
	}

	async query(sql: string, parameters: unknown[] = []): Promise<Row[]> {
		return await this.dataSource.query(sql, parameters);
	}

	async rows(table: string): Promise<Row[]> {
		return await this.query(`SELECT * FROM "${table}" ORDER BY "id"`);
	}

	async columns(table: string): Promise<ColumnShape[]> {
		const columns: Array<{ name: string; type: string; notnull: number; dflt_value: string | null }> =
			await this.dataSource.query(`PRAGMA table_xinfo("${table}")`);
		return columns.map((column) => [column.name, column.type, column.notnull, column.dflt_value]);
	}

	async indexNames(table: string): Promise<string[]> {
		const indexes = await this.query(`SELECT "name" FROM sqlite_master WHERE type = 'index' AND tbl_name = ?`, [
			table
		]);
		return indexes.map((index) => String(index.name));
	}

	async addRegime(id: string, defaultForDirection: string, deletedAt: string | null = null): Promise<void> {
		await this.query(
			`INSERT INTO "tax_regime" ("id", "organizationId", "name", "code", "defaultForDirection", "deletedAt") VALUES (?, ?, ?, ?, ?, ?)`,
			[id, ORGANIZATION, id, id, defaultForDirection, deletedAt]
		);
	}

	private async prepare(): Promise<void> {
		// The tenant, organization and region tables the earlier migrations point at are not part of this database.
		await this.dataSource.query('PRAGMA foreign_keys = OFF');
		for (const migration of [
			new CreateTaxLineTable1791000000070(),
			new CreateTaxTables1791000000140(),
			new CreateTaxRatePartTable1791000000145(),
			new CreateTaxRegimeTables1791000000146()
		]) {
			await this.run(migration, 'up');
		}
		await this.seed();
	}

	private async seed(): Promise<void> {
		await this.query(
			`INSERT INTO "tax_category" ("id", "organizationId", "name", "code") VALUES ('category-acme', ?, 'Standard', 'STANDARD')`,
			[ORGANIZATION]
		);
		for (const rate of RATES) {
			await this.query(
				`INSERT INTO "tax_rate" ("id", "organizationId", "taxCategoryId", "rate", "name", "isCompound", "amountType", "updatedAt", "deletedAt") VALUES (?, ?, 'category-acme', 0.2, ?, ?, ?, ?, ?)`,
				[rate.id, ORGANIZATION, rate.id, rate.isCompound, rate.amountType, UPDATED_AT, rate.deletedAt]
			);
		}
		await this.query(
			`INSERT INTO "tax_rate_part" ("id", "organizationId", "taxRateId", "factorPercent", "amountType", "fixedAmount", "fixedCurrency") VALUES ('part-acme', ?, 'rate-fixed', 100, 'FIXED', 0.5, 'EUR')`,
			[ORGANIZATION]
		);
		await this.query(
			`INSERT INTO "tax_regime" ("id", "organizationId", "name", "code", "updatedAt") VALUES ('regime-domestic', ?, 'Domestic', 'DOMESTIC', ?)`,
			[ORGANIZATION, UPDATED_AT]
		);
		await this.query(
			`INSERT INTO "tax_line" ("id", "organizationId", "ownerType", "ownerId", "taxRateId", "name", "rate", "baseAmount", "amount", "currency", "updatedAt") VALUES ('line-order', ?, 'ORDER_LINE', 'order-line-1', 'rate-net', 'VAT', 0.2, 100, 20, 'EUR', ?)`,
			[ORGANIZATION, UPDATED_AT]
		);
	}
}

/** Every row of the four tables, without the columns the migration adds, as the apps read them today. */
async function rowsWithoutAddedColumns(database: TaxEngineDatabase): Promise<Record<string, Row[]>> {
	const snapshot: Record<string, Row[]> = {};
	for (const table of TABLES) {
		const added = new Set(ADDED_COLUMNS[table].map(([name]) => name));
		const rows = await database.rows(table);
		snapshot[table] = rows.map((row) =>
			Object.fromEntries(Object.entries(row).filter(([name]) => !added.has(name)))
		);
	}
	return snapshot;
}

async function addedColumnsOf(database: TaxEngineDatabase, table: string): Promise<ColumnShape[]> {
	const added = new Set(ADDED_COLUMNS[table].map(([name]) => name));
	const columns = await database.columns(table);
	return columns.filter(([name]) => added.has(name));
}

async function calculationBases(database: TaxEngineDatabase): Promise<Record<string, unknown>> {
	const rows = await database.query(`SELECT "id", "calculationBasis" FROM "tax_rate"`);
	return Object.fromEntries(rows.map((row) => [row.id, row.calculationBasis]));
}

describe('AddTaxEngineColumns1791000078110 on SQLite', () => {
	let database: TaxEngineDatabase;

	beforeEach(async () => {
		database = await TaxEngineDatabase.open();
	});

	afterEach(async () => {
		await database?.close();
	});

	it.each(TABLES)('adds the columns of %s, each nullable or with a default', async (table) => {
		await database.runTaxEngineColumns('up');

		expect(await addedColumnsOf(database, table)).toEqual(ADDED_COLUMNS[table]);
	});

	it('gives every existing row the values that read as today', async () => {
		await database.runTaxEngineColumns('up');

		const [rate] = await database.query(
			`SELECT "costTreatment", "isEnabled", "isLocallyModified", "zeroKind", "supersededById", "basisRateCodes" FROM "tax_rate" WHERE "id" = 'rate-net'`
		);
		const [part] = await database.query(`SELECT "recoverablePercent", "legKind" FROM "tax_rate_part"`);
		const [regime] = await database.query(
			`SELECT "kind", "taxPointBasis", "isEnabled", "isLocallyModified", "defaultForDirection", "legalMention" FROM "tax_regime"`
		);
		const [line] = await database.query(
			`SELECT "isManual", "documentType", "documentId", "organizationAmount", "trace" FROM "tax_line"`
		);

		expect(rate).toEqual({
			costTreatment: 'PAYABLE',
			isEnabled: 1,
			isLocallyModified: 0,
			zeroKind: null,
			supersededById: null,
			basisRateCodes: null
		});
		expect(part).toEqual({ recoverablePercent: 100, legKind: null });
		expect(regime).toEqual({
			kind: 'STANDARD',
			taxPointBasis: 'DOCUMENT_DATE',
			isEnabled: 1,
			isLocallyModified: 0,
			defaultForDirection: null,
			legalMention: null
		});
		expect(line).toEqual({
			isManual: 0,
			documentType: null,
			documentId: null,
			organizationAmount: null,
			trace: null
		});
	});

	it('fills the basis of each rate from the columns that state it today, soft-deleted rates included', async () => {
		await database.runTaxEngineColumns('up');

		expect(await calculationBases(database)).toEqual({
			'rate-net': 'NET',
			'rate-compound': 'RUNNING_TOTAL',
			'rate-fixed': 'PER_UNIT',
			'rate-compound-fixed': 'PER_UNIT',
			'rate-retired': 'RUNNING_TOTAL'
		});
	});

	it('fills each rate with the basis the service writes for its columns', async () => {
		await database.runTaxEngineColumns('up');

		const bases = await calculationBases(database);
		for (const rate of RATES) {
			expect([rate.id, bases[rate.id]]).toEqual([
				rate.id,
				calculationBasisOf(rate.amountType as TaxAmountType, rate.isCompound === 1)
			]);
		}
	});

	it('gives a rate the running API changes during the backfill the basis of one of its two states', async () => {
		await database.runTaxEngineColumnsUpWith(async () => {
			await database.query(
				`UPDATE "tax_rate" SET "amountType" = 'FIXED', "isCompound" = 1 WHERE "id" = 'rate-net'`
			);
		});

		expect(['NET', 'PER_UNIT']).toContain((await calculationBases(database))['rate-net']);
	});

	it('writes no other column of an existing row, its update time included', async () => {
		const before = await rowsWithoutAddedColumns(database);

		await database.runTaxEngineColumns('up');

		expect(await rowsWithoutAddedColumns(database)).toEqual(before);
	});

	it('keeps one default regime per organization and direction among the live regimes', async () => {
		await database.runTaxEngineColumns('up');
		await database.addRegime('regime-sale-default', 'SALE');
		await database.addRegime('regime-sale-retired', 'SALE', UPDATED_AT);
		await database.addRegime('regime-purchase-default', 'PURCHASE');

		await expect(database.addRegime('regime-sale-second', 'SALE')).rejects.toThrow(/UNIQUE/);
	});

	it('indexes the tax lines of a document and the default regimes', async () => {
		await database.runTaxEngineColumns('up');

		expect(await database.indexNames('tax_line')).toContain('IDX_tax_line_document');
		expect(await database.indexNames('tax_regime')).toContain('UQ_tax_regime_org_default_direction');
	});

	it('changes nothing on a second run', async () => {
		await database.runTaxEngineColumns('up');
		const once: Record<string, Row[]> = {};
		for (const table of TABLES) {
			once[table] = await database.rows(table);
		}

		await database.runTaxEngineColumns('up');

		for (const table of TABLES) {
			expect(await database.rows(table)).toEqual(once[table]);
		}
	});

	it('removes its columns and indexes on the way down, and adds them again on the way up', async () => {
		await database.runTaxEngineColumns('up');
		await database.runTaxEngineColumns('down');

		for (const table of TABLES) {
			expect(await addedColumnsOf(database, table)).toEqual([]);
		}
		expect(await database.indexNames('tax_line')).not.toContain('IDX_tax_line_document');
		expect(await database.indexNames('tax_regime')).not.toContain('UQ_tax_regime_org_default_direction');

		await database.runTaxEngineColumns('up');

		expect(await addedColumnsOf(database, 'tax_rate')).toEqual(ADDED_COLUMNS.tax_rate);
		expect((await calculationBases(database))['rate-compound']).toBe('RUNNING_TOTAL');
	});
});

describe('the SQLite fixture of these specs', () => {
	const fixtureFiles = () =>
		fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith(`gauzy-tax-engine-${process.pid}-`));

	afterEach(() => {
		jest.restoreAllMocks();
	});

	it('closes its database and removes its file when its setup fails, and reports the failure', async () => {
		const before = fixtureFiles();
		const fixture = TaxEngineDatabase.prototype as unknown as { seed: () => Promise<void> };
		jest.spyOn(fixture, 'seed').mockRejectedValueOnce(new Error('seed failed'));
		const destroy = jest.spyOn(DataSource.prototype, 'destroy');

		await expect(TaxEngineDatabase.open()).rejects.toThrow('seed failed');

		expect(destroy).toHaveBeenCalledTimes(1);
		expect(fixtureFiles()).toEqual(before);
	});
});

/** What the recording runner below is told to answer besides recording. */
interface IRecordingOptions {
	/** The declared length of `tax_line.ownerType`, 16 as the kernel created it unless stated; null for none. */
	ownerTypeLength?: number | null;
	/** The `acquired` value the MySQL named lock answers with. */
	lockAcquired?: number;
	/** Whether every column and index probe finds what it looks for. */
	present?: boolean;
	/** The columns the column probes find, on any table. */
	presentColumns?: readonly string[];
	/** A statement prefix that fails, as the database would. */
	failingStatement?: string;
	/** The database `DATABASE()` names, `gauzy_acme` unless stated. */
	database?: string;
}

function declaredOwnerTypeLength(options: IRecordingOptions): number | null {
	if (options.ownerTypeLength === undefined) {
		return 16;
	}
	return options.ownerTypeLength;
}

/**
 * A query runner for one dialect that records every statement and refuses one whose placeholders do not match its
 * parameters, as node-postgres and mysql2 would.
 */
const recordingRunner = (type: string, options: IRecordingOptions = {}) => {
	const statements: Array<{ sql: string; parameters: unknown[] }> = [];
	const queryRunner = {
		connection: { options: { type } },
		query: async (sql: string, parameters: unknown[] = []) => {
			statements.push({ sql, parameters });
			const mismatch = parameterMismatch(type, sql, parameters);
			if (mismatch !== null) {
				throw new Error(`${mismatch} in: ${sql}`);
			}
			const failingStatement = options.failingStatement;
			const fails = failingStatement !== undefined && sql.startsWith(failingStatement);
			if (fails) {
				throw new Error(`${failingStatement} failed`);
			}
			const readsDatabase = sql.startsWith('SELECT DATABASE()');
			const takesLock = sql.includes('GET_LOCK');
			const readsLength = /character_maximum_length/i.test(sql);
			const probes = /information_schema|pg_indexes/i.test(sql);
			const findsColumn = (options.presentColumns ?? []).includes(String(parameters[1]));
			if (readsDatabase) return [{ database: options.database ?? 'gauzy_acme' }];
			if (takesLock) return [{ acquired: options.lockAcquired ?? 1 }];
			if (readsLength) return [{ length: declaredOwnerTypeLength(options) }];
			if (probes && options.present) return [{ found: 1 }];
			if (probes && findsColumn) return [{ found: 1 }];
			return [];
		}
	} as unknown as QueryRunner;
	return { queryRunner, statements };
};

const sqlOf = (statements: Array<{ sql: string }>) => statements.map((statement) => statement.sql);

describe('AddTaxEngineColumns1791000078110 on PostgreSQL', () => {
	it('widens the owner type of a tax line to 24 characters, keeping its values', async () => {
		const { queryRunner, statements } = recordingRunner('postgres');

		await new AddTaxEngineColumns1791000078110().up(queryRunner);

		expect(sqlOf(statements)).toContain(
			`ALTER TABLE "tax_line" ALTER COLUMN "ownerType" TYPE character varying(24)`
		);
	});

	it.each<[string, number | null]>([
		['already wide enough', 24],
		['wider', 64],
		['with no declared length', null]
	])('leaves an owner type %s as it is', async (_label, ownerTypeLength) => {
		const { queryRunner, statements } = recordingRunner('postgres', { ownerTypeLength });

		await new AddTaxEngineColumns1791000078110().up(queryRunner);

		expect(sqlOf(statements).some((sql) => sql.includes('ALTER COLUMN "ownerType"'))).toBe(false);
	});

	it('adds each column with its PostgreSQL type and fills the basis with bound parameters', async () => {
		const { queryRunner, statements } = recordingRunner('postgres');

		await new AddTaxEngineColumns1791000078110().up(queryRunner);

		const updates = statements.filter((statement) => statement.sql.startsWith('UPDATE'));
		const taxRate = sqlOf(statements).find((sql) => sql.startsWith('ALTER TABLE "tax_rate" ADD COLUMN'));
		const taxLine = sqlOf(statements).find((sql) => sql.startsWith('ALTER TABLE "tax_line" ADD COLUMN'));
		expect(taxRate).toContain(`ADD COLUMN "calculationBasis" character varying(24) NOT NULL DEFAULT 'NET'`);
		expect(taxLine).toContain(`ADD COLUMN "exchangeRate" numeric(20,10)`);
		expect(updates.map((update) => update.parameters)).toEqual([
			['FIXED', 'PER_UNIT', 'RUNNING_TOTAL', 'NET', 'FIXED']
		]);
	});
});

/** PostgreSQL and MySQL add several columns in one statement, so a fresh run alters each table once. */
describe.each([
	['postgres', '"'],
	['mysql', '`']
])('AddTaxEngineColumns1791000078110 adding its columns on %s', (type, quote) => {
	const alterTable = (table: string) => `ALTER TABLE ${quote}${table}${quote}`;
	const addsColumns = (sql: string) => sql.includes(' ADD COLUMN ');
	const tableOf = (sql: string) => sql.split(' ADD COLUMN ')[0];
	const clauseCount = (sql: string) => sql.split(' ADD COLUMN ').length - 1;
	const additionsOf = (statements: Array<{ sql: string }>) => sqlOf(statements).filter(addsColumns);

	it('adds the columns of each table in one statement', async () => {
		const { queryRunner, statements } = recordingRunner(type);

		await new AddTaxEngineColumns1791000078110().up(queryRunner);

		const additions = additionsOf(statements);
		const tables = ['tax_rate', 'tax_rate_part', 'tax_regime', 'tax_line'];
		expect(additions.map(tableOf)).toEqual(tables.map(alterTable));
		expect(additions.map(clauseCount)).toEqual([12, 2, 9, 15]);
	});

	it('adds only the columns a table is still missing when a run is retried', async () => {
		const { queryRunner, statements } = recordingRunner(type, {
			presentColumns: ['calculationBasis', 'basisRateCodes']
		});

		await new AddTaxEngineColumns1791000078110().up(queryRunner);

		const taxRate = String(additionsOf(statements).find((sql) => tableOf(sql) === alterTable('tax_rate')));
		expect(clauseCount(taxRate)).toBe(10);
		expect(taxRate).not.toContain(`${quote}calculationBasis${quote}`);
		expect(taxRate).not.toContain(`${quote}basisRateCodes${quote}`);
	});

	it('adds no column when every one is there', async () => {
		const { queryRunner, statements } = recordingRunner(type, { present: true });

		await new AddTaxEngineColumns1791000078110().up(queryRunner);

		expect(sqlOf(statements).some(addsColumns)).toBe(false);
	});
});

/**
 * MySQL has no transactional DDL and no transaction-scoped lock, so two processes starting together could both find
 * a column missing and both add it. The whole MySQL path runs under the package's named lock for that database.
 */
describe('AddTaxEngineColumns1791000078110 on MySQL', () => {
	const LOCK = taxMysqlMigrationLockName('gauzy_acme');
	const readsDatabase = (sql: string) => sql.startsWith('SELECT DATABASE()');
	const takesLock = (sql: string) => sql.includes('GET_LOCK');
	const releasesLock = (sql: string) => sql.includes('RELEASE_LOCK');
	const lockOf = (statements: Array<{ sql: string; parameters: unknown[] }>) =>
		statements.find((statement) => takesLock(statement.sql))?.parameters;

	it('restates the owner type as the kernel created it while widening it', async () => {
		const { queryRunner, statements } = recordingRunner('mysql');

		await new AddTaxEngineColumns1791000078110().up(queryRunner);

		expect(sqlOf(statements)).toContain(
			"ALTER TABLE `tax_line` MODIFY `ownerType` varchar(24) NOT NULL DEFAULT 'CART_LINE'"
		);
	});

	it('assigns each rate its own update time in the backfill, so MySQL does not refresh it', async () => {
		const { queryRunner, statements } = recordingRunner('mysql');

		await new AddTaxEngineColumns1791000078110().up(queryRunner);

		const updates = sqlOf(statements).filter((sql) => sql.startsWith('UPDATE'));
		expect(updates).toHaveLength(1);
		expect(updates[0]).toContain('`updatedAt` = `updatedAt`');
	});

	it('takes the lock before the first probe and releases it after the backfill', async () => {
		const { queryRunner, statements } = recordingRunner('mysql');

		await new AddTaxEngineColumns1791000078110().up(queryRunner);

		const [databaseRead, lock] = statements;
		const last = statements[statements.length - 1];
		const lastUpdate = sqlOf(statements)
			.map((sql) => sql.split(/\s/)[0])
			.lastIndexOf('UPDATE');

		expect(readsDatabase(databaseRead.sql)).toBe(true);
		expect(takesLock(lock.sql)).toBe(true);
		expect(lock.parameters).toEqual([LOCK]);
		expect(releasesLock(last.sql)).toBe(true);
		expect(last.parameters).toEqual([LOCK]);
		expect(lastUpdate).toBe(statements.length - 2);
		expect(statements.filter((statement) => takesLock(statement.sql))).toHaveLength(1);
	});

	it('takes the lock of its own database, so two databases on one server do not wait for each other', async () => {
		const acme = recordingRunner('mysql', { database: 'gauzy_acme' });
		const birch = recordingRunner('mysql', { database: 'gauzy_birch' });

		await new AddTaxEngineColumns1791000078110().up(acme.queryRunner);
		await new AddTaxEngineColumns1791000078110().up(birch.queryRunner);

		expect(lockOf(acme.statements)).toEqual([LOCK]);
		expect(lockOf(birch.statements)).toEqual([taxMysqlMigrationLockName('gauzy_birch')]);
		expect(lockOf(acme.statements)).not.toEqual(lockOf(birch.statements));
	});

	it('releases the lock when a statement fails, and reports the failure', async () => {
		const { queryRunner, statements } = recordingRunner('mysql', { failingStatement: 'UPDATE' });

		await expect(new AddTaxEngineColumns1791000078110().up(queryRunner)).rejects.toThrow('UPDATE failed');

		const last = statements[statements.length - 1];
		expect(releasesLock(last.sql)).toBe(true);
		expect(last.parameters).toEqual([LOCK]);
	});

	it('runs nothing when the lock cannot be taken', async () => {
		const { queryRunner, statements } = recordingRunner('mysql', { lockAcquired: 0 });

		await expect(new AddTaxEngineColumns1791000078110().up(queryRunner)).rejects.toThrow(
			`Could not acquire the MySQL migration lock ${LOCK}.`
		);

		expect(statements).toHaveLength(2);
		expect(readsDatabase(statements[0].sql)).toBe(true);
	});

	it('drops each index on its own table on the way down, under the lock', async () => {
		const { queryRunner, statements } = recordingRunner('mysql', { present: true });

		await new AddTaxEngineColumns1791000078110().down(queryRunner);

		expect(sqlOf(statements)).toContain('DROP INDEX `UQ_tax_regime_org_default_direction` ON `tax_regime`');
		expect(sqlOf(statements)).toContain('DROP INDEX `IDX_tax_line_document` ON `tax_line`');
		expect(sqlOf(statements)).toContain('ALTER TABLE `tax_line` DROP COLUMN `trace`');
		expect(sqlOf(statements).some((sql) => sql.includes('MODIFY'))).toBe(false);
		expect(takesLock(statements[1].sql)).toBe(true);
		expect(statements[1].parameters).toEqual([LOCK]);
		expect(releasesLock(statements[statements.length - 1].sql)).toBe(true);
	});
});

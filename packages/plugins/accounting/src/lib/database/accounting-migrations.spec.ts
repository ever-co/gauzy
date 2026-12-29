/**
 * The migrations of the plugin's tables, run on a real database: created, run again, reverted, and tried with rows
 * against each rule. The statements for PostgreSQL and MySQL are also read through a runner that records them.
 *
 * SQLite runs by default. PostgreSQL and MySQL run when an empty, throwaway database is given, which the spec leaves
 * empty:
 *
 *   GAUZY_MIGRATION_TEST_POSTGRES_URL=postgres://user:password@host:port/empty_database
 *   GAUZY_MIGRATION_TEST_MYSQL_URL=mysql://user:password@host:port/empty_database
 */
jest.mock('@gauzy/core', () => jest.requireActual('../testing/core-stand-in').CORE_MIGRATION_HELPERS);

import { randomUUID } from 'node:crypto';
import { QueryRunner } from 'typeorm';
import {
	ChartTemplateOrigin,
	ChartTemplateReviewStatus,
	FiscalPeriodPattern,
	FiscalYearState,
	LedgerAccountClass,
	LedgerAccountKind
} from '@gauzy/contracts';
import { AccountingDatabase } from '../testing/accounting-database';
import { ACCOUNTING_MIGRATION_LOCK } from './accounting-migration-start';
import { ACCOUNTING_MIGRATIONS, ACCOUNTING_TABLES } from './accounting-migrations';
import {
	CreateAccountingProfileAndChartTables1791000072100,
	CreateFiscalCalendarAndLedgerBookTables1791000072110
} from './migrations';

const TIMEOUT = 60_000;
const TABLE_MIGRATIONS = [
	CreateAccountingProfileAndChartTables1791000072100,
	CreateFiscalCalendarAndLedgerBookTables1791000072110
];
const TABLES = ACCOUNTING_TABLES.map(({ name }) => name);

/** What each database says when a unique rule or a foreign key refuses a statement. */
const DUPLICATE = /UNIQUE constraint failed|duplicate key value|Duplicate entry/;
const REFERENCED =
	/FOREIGN KEY constraint failed|violates (RESTRICT setting of )?foreign key|a foreign key constraint fails/;

type Row = Record<string, unknown>;

const root = (name: string, changes: Row = {}): Row => ({
	name,
	class: LedgerAccountClass.ASSET,
	kind: LedgerAccountKind.GROUP,
	isRoot: true,
	parentKey: '*',
	path: randomUUID(),
	depth: 0,
	position: 0,
	...changes
});
const account = (parentId: string, name: string, code: string | null, changes: Row = {}): Row => ({
	name,
	code,
	codeKey: code?.toLowerCase() ?? null,
	class: LedgerAccountClass.ASSET,
	kind: LedgerAccountKind.POSTING,
	isRoot: false,
	parentId,
	parentKey: parentId,
	path: `${parentId}/${randomUUID()}`,
	depth: 1,
	position: 0,
	...changes
});
const fiscalYear = (startDate: string, endDate: string): Row => ({
	name: startDate.slice(0, 4),
	startDate,
	endDate,
	pattern: FiscalPeriodPattern.MONTHS,
	state: FiscalYearState.OPEN
});
const fiscalPeriod = (fiscalYearId: string, number: number): Row => ({
	fiscalYearId,
	number,
	name: `Period ${number}`,
	startDate: '2027-01-01',
	endDate: '2027-01-31'
});
const book = (code: string, isPrimary: boolean): Row => ({ code, name: code, isPrimary });

/** `describe` when the condition holds, `describe.skip` otherwise. */
function describeWhen(condition: boolean): jest.Describe {
	return condition ? describe : describe.skip;
}

/** The tests every database runs, and what only one of them shows. */
function exercise(
	open: () => Promise<AccountingDatabase>,
	showAlso?: (current: () => AccountingDatabase) => void
): void {
	let database: AccountingDatabase;

	beforeEach(async () => {
		database = await open();
		await database.run('up', TABLE_MIGRATIONS);
	}, TIMEOUT);

	afterEach(async () => {
		await database?.close(TABLES);
	}, TIMEOUT);

	const definitions = () => Promise.all(TABLES.map((table) => database.definitionOf(table)));

	it(
		'creates every table, changes nothing when run again, and drops them all when reverted',
		async () => {
			const created = await definitions();
			expect(created.every(Boolean)).toBe(true);
			const assets = await database.insert('ledger_account', root('Assets'));
			await database.insert('ledger_account', account(assets, 'Cash', '1000'));

			await database.run('up', TABLE_MIGRATIONS);
			expect(await definitions()).toEqual(created);
			expect(await database.rows('ledger_account', ['id'])).toHaveLength(2);

			await database.run('down', TABLE_MIGRATIONS);
			expect((await definitions()).some(Boolean)).toBe(false);
			await database.run('down', TABLE_MIGRATIONS);

			await database.run('up', TABLE_MIGRATIONS);
			expect((await definitions()).every(Boolean)).toBe(true);
		},
		TIMEOUT
	);

	it(
		'fills the columns that have a default',
		async () => {
			await database.insert('accounting_profile', { setupState: '{}' });
			await database.insert('ledger_account', root('Assets'));
			await database.insert('fiscal_year', fiscalYear('2027-01-01', '2027-12-31'));
			await database.insert('ledger_book', { code: 'TAX', name: 'Tax' });

			expect(await database.rows('accounting_profile', ['state', 'version'])).toEqual([
				{ state: 'NOT_STARTED', version: 1 }
			]);
			const [{ isRestricted, version }] = await database.rows('ledger_account', ['isRestricted', 'version']);
			expect([Boolean(isRestricted), version]).toEqual([false, 1]);
			const [{ isIrregular }] = await database.rows('fiscal_year', ['isIrregular']);
			expect(Boolean(isIrregular)).toBe(false);
			const [{ isPrimary }] = await database.rows('ledger_book', ['isPrimary']);
			expect(Boolean(isPrimary)).toBe(false);
		},
		TIMEOUT
	);

	describe('the chart of accounts', () => {
		it(
			'refuses a code a live account of the organization has, whatever its case',
			async () => {
				const assets = await database.insert('ledger_account', root('Assets'));
				const cash = await database.insert('ledger_account', account(assets, 'Cash', '1000A'));

				await expect(database.insert('ledger_account', account(assets, 'Bank', '1000a'))).rejects.toThrow(
					DUPLICATE
				);

				await database.softDelete('ledger_account', cash);
				await expect(
					database.insert('ledger_account', account(assets, 'Bank', '1000a'))
				).resolves.toBeDefined();
			},
			TIMEOUT
		);

		it(
			'lets any number of accounts go without a code',
			async () => {
				const assets = await database.insert('ledger_account', root('Assets'));
				await database.insert('ledger_account', account(assets, 'Cash', null));

				await expect(database.insert('ledger_account', account(assets, 'Bank', null))).resolves.toBeDefined();
			},
			TIMEOUT
		);

		it(
			'refuses one name twice under a parent, and allows it under another',
			async () => {
				const assets = await database.insert('ledger_account', root('Assets'));
				const liabilities = await database.insert(
					'ledger_account',
					root('Liabilities', { class: LedgerAccountClass.LIABILITY })
				);
				await database.insert('ledger_account', account(assets, 'Taxes', '1200'));

				await expect(database.insert('ledger_account', account(assets, 'Taxes', '1201'))).rejects.toThrow(
					DUPLICATE
				);
				await expect(
					database.insert(
						'ledger_account',
						account(liabilities, 'Taxes', '2200', { class: LedgerAccountClass.LIABILITY })
					)
				).resolves.toBeDefined();
			},
			TIMEOUT
		);

		it(
			'refuses one name for two class roots, until the first one is deleted',
			async () => {
				const assets = await database.insert('ledger_account', root('Assets'));

				await expect(
					database.insert('ledger_account', root('Assets', { class: LedgerAccountClass.EQUITY }))
				).rejects.toThrow(DUPLICATE);

				await database.softDelete('ledger_account', assets);
				await expect(
					database.insert('ledger_account', root('Assets', { class: LedgerAccountClass.EQUITY }))
				).resolves.toBeDefined();
			},
			TIMEOUT
		);

		it(
			'lets one of two renames of class roots to one name through',
			async () => {
				const assets = await database.insert('ledger_account', root('Assets'));
				const equity = await database.insert(
					'ledger_account',
					root('Equity', { class: LedgerAccountClass.EQUITY })
				);
				const other = await database.connect();

				const outcomes = await Promise.allSettled([
					database.update('ledger_account', assets, 'name', 'Own funds'),
					database.update('ledger_account', equity, 'name', 'Own funds', other)
				]);

				expect(outcomes.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
				const refusal = outcomes.find((outcome) => outcome.status === 'rejected');
				expect(String(refusal?.reason)).toMatch(DUPLICATE);
				const names = await database.rows('ledger_account', ['name']);
				expect(names.filter(({ name }) => name === 'Own funds')).toHaveLength(1);
			},
			TIMEOUT
		);

		it(
			'keeps the charts of two organizations apart',
			async () => {
				const neighbor = await database.addOrganization();
				const assets = await database.insert('ledger_account', root('Assets'));
				await database.insert('ledger_account', account(assets, 'Cash', '1000'));

				const theirs = await database.insert('ledger_account', root('Assets', { organizationId: neighbor }));
				await expect(
					database.insert('ledger_account', account(theirs, 'Cash', '1000', { organizationId: neighbor }))
				).resolves.toBeDefined();
			},
			TIMEOUT
		);

		it(
			'refuses to delete an account that holds others, plays a role or took in another one',
			async () => {
				const assets = await database.insert('ledger_account', root('Assets'));
				const cash = await database.insert('ledger_account', account(assets, 'Cash', '1000'));
				const bank = await database.insert('ledger_account', account(assets, 'Bank', '1100'));
				await expect(database.remove('ledger_account', assets)).rejects.toThrow(REFERENCED);

				const role = await database.insert('ledger_account_designation', {
					role: 'PETTY_CASH',
					accountId: cash
				});
				await expect(database.remove('ledger_account', cash)).rejects.toThrow(REFERENCED);
				await database.remove('ledger_account_designation', role);

				await database.update('ledger_account', bank, 'mergedIntoId', cash);
				await expect(database.remove('ledger_account', cash)).rejects.toThrow(REFERENCED);

				await database.remove('ledger_account', bank);
				await expect(database.remove('ledger_account', cash)).resolves.toBeUndefined();
			},
			TIMEOUT
		);

		it(
			'empties the category and the origin of an account when either is deleted',
			async () => {
				const category = await database.insert('ledger_account_category', {
					name: 'Liquid funds',
					class: LedgerAccountClass.ASSET,
					position: 0
				});
				const assets = await database.insert('ledger_account', root('Assets'));
				const origin = await database.insert('ledger_account', account(assets, 'Cash', '1000'));
				const copy = await database.insert(
					'ledger_account',
					account(assets, 'Till', '1001', { categoryId: category, sourceAccountId: origin })
				);

				await database.remove('ledger_account', origin);
				await database.remove('ledger_account_category', category);

				const rows = await database.rows('ledger_account', ['id', 'categoryId', 'sourceAccountId']);
				expect(rows.find(({ id }) => id === copy)).toEqual({
					id: copy,
					categoryId: null,
					sourceAccountId: null
				});
			},
			TIMEOUT
		);

		it(
			'names a category once in its class, and a role once in the organization',
			async () => {
				const category = { name: 'Current', class: LedgerAccountClass.ASSET, position: 0 };
				await database.insert('ledger_account_category', category);
				await expect(database.insert('ledger_account_category', category)).rejects.toThrow(DUPLICATE);
				await expect(
					database.insert('ledger_account_category', { ...category, class: LedgerAccountClass.LIABILITY })
				).resolves.toBeDefined();

				const assets = await database.insert('ledger_account', root('Assets'));
				const accountId = await database.insert('ledger_account', account(assets, 'Cash', '1000'));
				const role = await database.insert('ledger_account_designation', { role: 'PETTY_CASH', accountId });
				await expect(
					database.insert('ledger_account_designation', { role: 'PETTY_CASH', accountId })
				).rejects.toThrow(DUPLICATE);
				await database.softDelete('ledger_account_designation', role);
				await expect(
					database.insert('ledger_account_designation', { role: 'PETTY_CASH', accountId })
				).resolves.toBeDefined();
			},
			TIMEOUT
		);
	});

	it(
		'keeps one profile per organization, and one live version of a tenant template',
		async () => {
			await database.insert('accounting_profile', { setupState: '{}' });
			await expect(database.insert('accounting_profile', { setupState: '{}' })).rejects.toThrow(DUPLICATE);

			const template = {
				organizationId: null,
				key: 'agency',
				version: '1',
				name: 'Agency',
				languages: '["en"]',
				reviewStatus: ChartTemplateReviewStatus.NOT_REVIEWED,
				origin: ChartTemplateOrigin.TENANT,
				document: '{"accounts":[]}'
			};
			const first = await database.insert('chart_template', template);
			await expect(database.insert('chart_template', template)).rejects.toThrow(DUPLICATE);
			await expect(database.insert('chart_template', { ...template, version: '2' })).resolves.toBeDefined();
			await database.softDelete('chart_template', first);
			await expect(database.insert('chart_template', template)).resolves.toBeDefined();
		},
		TIMEOUT
	);

	it(
		'starts one live fiscal year on a day, numbers a period once and deletes the periods with their year',
		async () => {
			const year = await database.insert('fiscal_year', fiscalYear('2027-01-01', '2027-12-31'));
			await expect(database.insert('fiscal_year', fiscalYear('2027-01-01', '2027-06-30'))).rejects.toThrow(
				DUPLICATE
			);
			await database.insert('fiscal_period', fiscalPeriod(year, 1));
			await database.insert('fiscal_period', fiscalPeriod(year, 2));
			await expect(database.insert('fiscal_period', fiscalPeriod(year, 2))).rejects.toThrow(DUPLICATE);

			await database.softDelete('fiscal_year', year);
			const next = await database.insert('fiscal_year', fiscalYear('2027-01-01', '2027-12-31'));
			const kept = await database.insert('fiscal_period', fiscalPeriod(next, 1));
			await database.remove('fiscal_year', year);

			expect(await database.rows('fiscal_period', ['id'])).toEqual([{ id: kept }]);
		},
		TIMEOUT
	);

	/** SQLite and MySQL look at a key that refuses a delete row by row, so there the chart may have to go first. */
	it(
		'deletes the books of an organization with it, or neither',
		async () => {
			await fillOrganization(database);
			const before = await rowsInAllTables(database);

			const outcome = await database.remove('organization', database.organizationId).then(
				() => 'deleted',
				(error) => String(error)
			);

			expect(outcome).toMatch(new RegExp(`^deleted$|${REFERENCED.source}`));
			expect(await rowsInAllTables(database)).toBe(outcome === 'deleted' ? 0 : before);
		},
		TIMEOUT
	);

	it(
		'has one live primary book per organization, beside any number of others',
		async () => {
			const main = await database.insert('ledger_book', book('MAIN', true));
			await database.insert('ledger_book', book('TAX', false));
			await database.insert('ledger_book', book('GROUP', false));
			await expect(database.insert('ledger_book', book('SECOND', true))).rejects.toThrow(DUPLICATE);
			await expect(database.insert('ledger_book', book('TAX', false))).rejects.toThrow(DUPLICATE);

			await database.softDelete('ledger_book', main);
			await expect(database.insert('ledger_book', book('MAIN', true))).resolves.toBeDefined();

			const neighbor = await database.addOrganization();
			await expect(
				database.insert('ledger_book', { ...book('MAIN', true), organizationId: neighbor })
			).resolves.toBeDefined();
		},
		TIMEOUT
	);

	showAlso?.(() => database);
}

/** An organization with a class root, an account under it that plays a role, a fiscal year and a book. */
async function fillOrganization(database: AccountingDatabase): Promise<void> {
	const assets = await database.insert('ledger_account', root('Assets'));
	const accountId = await database.insert('ledger_account', account(assets, 'Cash', '1000'));
	await database.insert('ledger_account_designation', { role: 'PETTY_CASH', accountId });
	const year = await database.insert('fiscal_year', fiscalYear('2027-01-01', '2027-12-31'));
	await database.insert('fiscal_period', fiscalPeriod(year, 1));
	await database.insert('ledger_book', book('MAIN', true));
}

async function rowsInAllTables(database: AccountingDatabase): Promise<number> {
	const rows = await Promise.all(TABLES.map((table) => database.rows(table, ['id'])));
	return rows.flat().length;
}

describe('the accounting tables on SQLite', () => {
	exercise(() => AccountingDatabase.onSqlite());
});

const postgresUrl = process.env['GAUZY_MIGRATION_TEST_POSTGRES_URL'] ?? '';
const mysqlUrl = process.env['GAUZY_MIGRATION_TEST_MYSQL_URL'] ?? '';

describeWhen(postgresUrl !== '')('the accounting tables on PostgreSQL', () => {
	const open = () => AccountingDatabase.onServer('postgres', postgresUrl);

	exercise(open, (current) => {
		it(
			'deletes the chart, the calendar and the books of an organization with it',
			async () => {
				await fillOrganization(current());

				await current().remove('organization', current().organizationId);

				expect(await rowsInAllTables(current())).toBe(0);
			},
			TIMEOUT
		);

		it(
			'refuses a root rename that waited for the transaction of another one to the same name',
			async () => {
				const assets = await current().insert('ledger_account', root('Assets'));
				const equity = await current().insert(
					'ledger_account',
					root('Equity', { class: LedgerAccountClass.EQUITY })
				);
				const other = await current().connect();

				const first = current().dataSource.createQueryRunner();
				let second: Promise<string> | undefined;
				try {
					await first.startTransaction();
					await first.query('UPDATE "ledger_account" SET "name" = $1 WHERE "id" = $2', ['Own funds', assets]);
					second = current()
						.update('ledger_account', equity, 'name', 'Own funds', other)
						.then(() => 'renamed', String);
					await waitForBlockedUpdate(current());
					await first.commitTransaction();
				} finally {
					await endTransaction(first);
					await second;
				}

				expect(await second).toMatch(DUPLICATE);
			},
			TIMEOUT
		);
	});
});

describeWhen(mysqlUrl !== '')('the accounting tables on MySQL', () => {
	exercise(() => AccountingDatabase.onServer('mysql', mysqlUrl));
});

/** Gives the connection back without a transaction, whose locks would hold up the tables' removal. */
async function endTransaction(queryRunner: QueryRunner): Promise<void> {
	if (queryRunner.isTransactionActive) {
		await queryRunner.rollbackTransaction();
	}
	await queryRunner.release();
}

/** Waits until a statement of another connection to the database is held up by a lock. */
async function waitForBlockedUpdate(database: AccountingDatabase): Promise<void> {
	for (let attempt = 0; attempt < 100; attempt++) {
		const waiting: unknown[] = await database.dataSource.query(
			`SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`
		);
		if (waiting.length > 0) {
			return;
		}
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
	throw new Error('No statement waited for the open transaction.');
}

/** The statements a migration runs, on a runner that answers every probe "not there yet" and grants every lock. */
async function statementsOf(type: 'postgres' | 'mysql', migration: (typeof TABLE_MIGRATIONS)[number]) {
	const statements: Array<{ sql: string; parameters?: unknown[] }> = [];
	const queryRunner = {
		connection: { options: { type } },
		isTransactionActive: true,
		query: async (sql: string, parameters?: unknown[]) => {
			statements.push({ sql, parameters });
			return /GET_LOCK/.test(sql) ? [{ acquired: 1 }] : [];
		}
	} as unknown as QueryRunner;
	await new migration().up(queryRunner);
	return statements;
}

describe('the accounting migrations', () => {
	it('stay in the range the feature numbers its migrations in, in run order', () => {
		const stamps = ACCOUNTING_MIGRATIONS.map(({ name }) => Number(/\d{13}$/.exec(name)?.[0]));

		expect(stamps).toEqual([...stamps].sort((left, right) => left - right));
		expect(stamps.every((stamp) => stamp >= 1791000072100 && stamp <= 1791000072199)).toBe(true);
		expect(ACCOUNTING_MIGRATIONS.map((migration) => new migration().name)).toEqual(
			ACCOUNTING_MIGRATIONS.map(({ name }) => name)
		);
	});

	it('take the lock of the set before anything else on PostgreSQL', async () => {
		for (const migration of TABLE_MIGRATIONS) {
			const [first] = await statementsOf('postgres', migration);

			expect(first.sql).toContain('pg_advisory_xact_lock');
			expect(first.parameters).toEqual([ACCOUNTING_MIGRATION_LOCK]);
		}
	});

	it('keep each name short enough for every database, and use it once', () => {
		const names = ACCOUNTING_TABLES.flatMap(({ indexes = [], partialUniques = [], foreignKeys = [] }) =>
			[...indexes, ...partialUniques, ...foreignKeys].map(({ name }) => name)
		);

		expect(names.filter((name) => name.length > 63)).toEqual([]);
		expect(new Set(names).size).toBe(names.length);
	});

	it('index every column a foreign key is on, first in the index', () => {
		for (const { name, indexes = [], foreignKeys = [] } of ACCOUNTING_TABLES) {
			const leading = indexes.map(({ columns }) => columns[0]);
			const bare = foreignKeys.filter(({ column }) => !leading.includes(column));

			expect({ table: name, bare: bare.map(({ column }) => column) }).toEqual({ table: name, bare: [] });
		}
	});

	it('write each live rule as a partial index on PostgreSQL', async () => {
		const statements = await Promise.all(TABLE_MIGRATIONS.map((migration) => statementsOf('postgres', migration)));
		const partial = statements
			.flat()
			.flatMap(({ sql }) => (/^CREATE UNIQUE INDEX .* WHERE /.test(sql) ? [sql] : []));

		expect(partial).toEqual([
			'CREATE UNIQUE INDEX "UQ_ledger_account_category_organization_class_name" ON "ledger_account_category" ("organizationId", "class", "name") WHERE "deletedAt" IS NULL',
			'CREATE UNIQUE INDEX "UQ_ledger_account_organization_code" ON "ledger_account" ("organizationId", "codeKey") WHERE "deletedAt" IS NULL',
			'CREATE UNIQUE INDEX "UQ_ledger_account_organization_parent_name" ON "ledger_account" ("organizationId", "parentKey", "name") WHERE "deletedAt" IS NULL',
			'CREATE UNIQUE INDEX "UQ_ledger_account_designation_role" ON "ledger_account_designation" ("organizationId", "role") WHERE "deletedAt" IS NULL',
			'CREATE UNIQUE INDEX "UQ_chart_template_tenant_key_version" ON "chart_template" ("tenantId", "key", "version") WHERE "deletedAt" IS NULL',
			'CREATE UNIQUE INDEX "UQ_fiscal_year_organization_start" ON "fiscal_year" ("organizationId", "startDate") WHERE "deletedAt" IS NULL',
			'CREATE UNIQUE INDEX "UQ_ledger_book_organization_code" ON "ledger_book" ("organizationId", "code") WHERE "deletedAt" IS NULL',
			'CREATE UNIQUE INDEX "UQ_ledger_book_organization_primary" ON "ledger_book" ("organizationId") WHERE "isPrimary" = true AND "deletedAt" IS NULL'
		]);
	});

	it('write each live rule over a generated column on MySQL', async () => {
		const statements = await Promise.all(TABLE_MIGRATIONS.map((migration) => statementsOf('mysql', migration)));
		const unique = statements.flat().flatMap(({ sql }) => (sql.startsWith('CREATE UNIQUE INDEX') ? [sql] : []));

		expect(unique).toEqual([
			'CREATE UNIQUE INDEX `UQ_accounting_profile_organization` ON `accounting_profile` (`tenantId`, `organizationId`)',
			'CREATE UNIQUE INDEX `UQ_ledger_account_category_organization_class_name` ON `ledger_account_category` (`organizationId`, `class`, `name`, `deletedKey`)',
			'CREATE UNIQUE INDEX `UQ_ledger_account_organization_code` ON `ledger_account` (`organizationId`, `codeKey`, `deletedKey`)',
			'CREATE UNIQUE INDEX `UQ_ledger_account_organization_parent_name` ON `ledger_account` (`organizationId`, `parentKey`, `name`, `deletedKey`)',
			'CREATE UNIQUE INDEX `UQ_ledger_account_designation_role` ON `ledger_account_designation` (`organizationId`, `role`, `deletedKey`)',
			'CREATE UNIQUE INDEX `UQ_chart_template_tenant_key_version` ON `chart_template` (`tenantId`, `key`, `version`, `deletedKey`)',
			'CREATE UNIQUE INDEX `UQ_fiscal_year_organization_start` ON `fiscal_year` (`organizationId`, `startDate`, `deletedKey`)',
			'CREATE UNIQUE INDEX `UQ_fiscal_period_year_number` ON `fiscal_period` (`fiscalYearId`, `number`)',
			'CREATE UNIQUE INDEX `UQ_ledger_book_organization_code` ON `ledger_book` (`organizationId`, `code`, `deletedKey`)',
			'CREATE UNIQUE INDEX `UQ_ledger_book_organization_primary` ON `ledger_book` (`organizationId`, `isPrimaryKey`)'
		]);
	});
});

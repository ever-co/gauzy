import { MigrationInterface, QueryRunner } from 'typeorm';
import {
	BOOLEAN,
	createTablesIfMissing,
	DATE,
	dropTables,
	FALSE_DEFAULT,
	IAccountingTable,
	INTEGER,
	LIVE_PRIMARY_ROWS,
	LIVE_ROWS,
	numberDefault,
	UUID,
	varchar
} from '../accounting-migration-builders';
import { startAccountingMigration } from '../accounting-migration-start';

export const FISCAL_YEAR_TABLE: IAccountingTable = {
	name: 'fiscal_year',
	columns: [
		{ name: 'name', type: varchar(64) },
		{ name: 'startDate', type: DATE },
		{ name: 'endDate', type: DATE },
		{ name: 'isIrregular', type: BOOLEAN, default: FALSE_DEFAULT },
		{ name: 'pattern', type: varchar(16) },
		{ name: 'state', type: varchar(8) },
		{ name: 'version', type: INTEGER, default: numberDefault(1) }
	],
	indexes: [{ name: 'IDX_fiscal_year_organization_state_end', columns: ['organizationId', 'state', 'endDate'] }],
	partialUniques: [
		{ name: 'UQ_fiscal_year_organization_start', columns: ['organizationId', 'startDate'], among: LIVE_ROWS }
	]
};

export const FISCAL_PERIOD_TABLE: IAccountingTable = {
	name: 'fiscal_period',
	columns: [
		{ name: 'number', type: INTEGER },
		{ name: 'name', type: varchar(64) },
		{ name: 'startDate', type: DATE },
		{ name: 'endDate', type: DATE },
		{ name: 'isAdjustment', type: BOOLEAN, default: FALSE_DEFAULT },
		{ name: 'fiscalYearId', type: UUID }
	],
	indexes: [
		{ name: 'UQ_fiscal_period_year_number', columns: ['fiscalYearId', 'number'], unique: true },
		{ name: 'IDX_fiscal_period_organization_dates', columns: ['organizationId', 'startDate', 'endDate'] }
	],
	foreignKeys: [
		{ name: 'FK_fiscal_period_year', column: 'fiscalYearId', references: 'fiscal_year', onDelete: 'CASCADE' }
	]
};

export const LEDGER_BOOK_TABLE: IAccountingTable = {
	name: 'ledger_book',
	columns: [
		{ name: 'code', type: varchar(24) },
		{ name: 'name', type: varchar(120) },
		{ name: 'purpose', type: varchar(255), nullable: true },
		{ name: 'isPrimary', type: BOOLEAN, default: FALSE_DEFAULT }
	],
	partialUniques: [
		{ name: 'UQ_ledger_book_organization_code', columns: ['organizationId', 'code'], among: LIVE_ROWS },
		{ name: 'UQ_ledger_book_organization_primary', columns: ['organizationId'], among: LIVE_PRIMARY_ROWS }
	]
};

/** In creation order: a table comes after the tables its foreign keys name. */
export const FISCAL_CALENDAR_AND_LEDGER_BOOK_TABLES: readonly IAccountingTable[] = [
	FISCAL_YEAR_TABLE,
	FISCAL_PERIOD_TABLE,
	LEDGER_BOOK_TABLE
];

/**
 * Creates the tables of the fiscal calendar, the fiscal years of an organization and their periods, and of its ledger
 * books, of which one is the primary book.
 *
 * Purely additive: three new, empty tables with their indexes and foreign keys; the fiscal dates of the organization
 * record stay as they are. Every statement is guarded, so running `up` again changes nothing. `down` drops the three
 * tables, the dependent ones first.
 */
export class CreateFiscalCalendarAndLedgerBookTables1791000072110 implements MigrationInterface {
	name = 'CreateFiscalCalendarAndLedgerBookTables1791000072110';

	public async up(queryRunner: QueryRunner): Promise<void> {
		await startAccountingMigration(queryRunner);
		await createTablesIfMissing(queryRunner, FISCAL_CALENDAR_AND_LEDGER_BOOK_TABLES);
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		await startAccountingMigration(queryRunner);
		await dropTables(queryRunner, FISCAL_CALENDAR_AND_LEDGER_BOOK_TABLES);
	}
}

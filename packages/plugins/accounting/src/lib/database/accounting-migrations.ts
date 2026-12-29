import { MigrationInterface } from 'typeorm';
import { IAccountingTable } from './accounting-migration-builders';
import {
	ACCOUNTING_PROFILE_AND_CHART_TABLES,
	CreateAccountingProfileAndChartTables1791000072100,
	CreateFiscalCalendarAndLedgerBookTables1791000072110,
	FISCAL_CALENDAR_AND_LEDGER_BOOK_TABLES,
	SeedAccountingFeature1791000072190
} from './migrations';

/** The migrations of the plugin, in run order; one that has shipped is never edited or removed. */
export const ACCOUNTING_MIGRATIONS: Array<new () => MigrationInterface> = [
	CreateAccountingProfileAndChartTables1791000072100,
	CreateFiscalCalendarAndLedgerBookTables1791000072110,
	SeedAccountingFeature1791000072190
];

/** Every table the migrations create, in creation order. */
export const ACCOUNTING_TABLES: readonly IAccountingTable[] = [
	...ACCOUNTING_PROFILE_AND_CHART_TABLES,
	...FISCAL_CALENDAR_AND_LEDGER_BOOK_TABLES
];

import { LedgerBook } from './book/ledger-book.entity';
import { FiscalPeriod } from './calendar/fiscal-period.entity';
import { FiscalYear } from './calendar/fiscal-year.entity';
import { LedgerAccountCategory } from './chart/ledger-account-category.entity';
import { LedgerAccountDesignation } from './chart/ledger-account-designation.entity';
import { LedgerAccount } from './chart/ledger-account.entity';
import { AccountingProfile } from './profile/accounting-profile.entity';
import { ChartTemplate } from './template/chart-template.entity';

/**
 * The entities of the plugin, a referenced one before the ones that name it: a tenant import writes their rows in
 * this order, and finds the row a reference names only when it was written before.
 */
export const ACCOUNTING_ENTITIES = [
	AccountingProfile,
	LedgerAccountCategory,
	LedgerAccount,
	LedgerAccountDesignation,
	ChartTemplate,
	FiscalYear,
	FiscalPeriod,
	LedgerBook
];

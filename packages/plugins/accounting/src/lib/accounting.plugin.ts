import { GauzyCorePlugin as Plugin } from '@gauzy/plugin';
import { ACCOUNTING_ENTITIES } from './accounting-entities';
import { ACCOUNTING_FEATURE_CONTRIBUTIONS } from './accounting.features';
import { AccountingModule } from './accounting.module';
import { ACCOUNTING_PERMISSION_CONTRIBUTIONS } from './accounting.permissions';
import { ACCOUNTING_SETTING_CONTRIBUTIONS } from './accounting.settings';
import { ACCOUNTING_MIGRATIONS } from './database/accounting-migrations';

/**
 * Accounting: the chart of accounts, the fiscal calendar, the ledger books, the analytic dimensions and the opening
 * balances an organization keeps its books on.
 *
 * Loaded only where `GAUZY_ACCOUNTING_ENABLED` is exactly `true`, and then with `FEATURE_ACCOUNTING` off for every
 * tenant. The organization's currency and fiscal dates, its invoices, expenses and payments, and the identifiers
 * handed to an outside accounting system stay as they are: nothing changes for a tenant until the feature is on.
 */
@Plugin({
	imports: [AccountingModule],
	entities: ACCOUNTING_ENTITIES,
	migrations: ACCOUNTING_MIGRATIONS,
	permissions: ACCOUNTING_PERMISSION_CONTRIBUTIONS,
	features: ACCOUNTING_FEATURE_CONTRIBUTIONS,
	settings: ACCOUNTING_SETTING_CONTRIBUTIONS
})
export class AccountingPlugin {}

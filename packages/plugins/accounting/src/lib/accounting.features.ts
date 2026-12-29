import { FeatureEnum } from '@gauzy/contracts';
import { PluginFeatureContribution } from '@gauzy/plugin';

/**
 * The feature as the catalogue holds it. A fresh installation writes this row from the core feature catalogue; the
 * plugin's seed migration writes it where the catalogue was seeded before the plugin existed.
 */
export const ACCOUNTING_FEATURE_ROW = {
	name: 'Accounting',
	code: 'FEATURE_ACCOUNTING',
	description:
		'Chart of accounts, fiscal calendar, ledger books, analytic dimensions and opening balances of an organization.',
	image: null,
	link: 'pages/accounting',
	status: 'info',
	icon: 'book-open-outline'
} as const;

/**
 * The feature code every accounting route, menu entry and tool is gated with. The compiled enum belongs to the
 * platform: a contributed code is unioned into the catalogue at bootstrap, so it is an ordinary string by the time a
 * guard reads it.
 */
export const AccountingFeatures = {
	ACCOUNTING: ACCOUNTING_FEATURE_ROW.code as unknown as FeatureEnum
} as const;

/**
 * The feature this plugin contributes, off by default: until a tenant switches it on, no route of the plugin answers
 * it, and invoices, expenses, payments and the hand-off to an outside accounting system work as before.
 */
export const ACCOUNTING_FEATURE_CONTRIBUTIONS: PluginFeatureContribution[] = [
	{
		code: AccountingFeatures.ACCOUNTING,
		name: ACCOUNTING_FEATURE_ROW.name,
		description: ACCOUNTING_FEATURE_ROW.description,
		icon: ACCOUNTING_FEATURE_ROW.icon,
		link: ACCOUNTING_FEATURE_ROW.link,
		defaultEnabled: false
	}
];

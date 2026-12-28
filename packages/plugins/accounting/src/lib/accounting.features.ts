import { FeatureEnum } from '@gauzy/contracts';
import { PluginFeatureContribution } from '@gauzy/plugin';

/**
 * The feature code as the platform feature enum. The compiled enum belongs to the platform: a contributed code is
 * unioned into the catalogue at bootstrap, so it is an ordinary string by the time a guard reads it.
 *
 * @param code The feature code.
 * @returns The code, typed as the platform feature enum.
 */
function feature(code: string): FeatureEnum {
	return code as unknown as FeatureEnum;
}

/** The feature code every accounting route, menu entry and tool is gated with. */
export const AccountingFeatures = {
	ACCOUNTING: feature('FEATURE_ACCOUNTING')
} as const;

/**
 * The feature this plugin contributes, off by default: until a tenant switches it on, no route of the plugin answers
 * it, and invoices, expenses, payments and the hand-off to an outside accounting system work as before.
 */
export const ACCOUNTING_FEATURE_CONTRIBUTIONS: PluginFeatureContribution[] = [
	{
		code: AccountingFeatures.ACCOUNTING,
		name: 'Accounting',
		description:
			'Chart of accounts, fiscal calendar, ledger books, analytic dimensions and opening balances of an organization.',
		icon: 'book-open-outline',
		link: 'pages/accounting',
		defaultEnabled: false
	}
];

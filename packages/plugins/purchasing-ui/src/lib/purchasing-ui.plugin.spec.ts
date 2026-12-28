jest.mock('@gauzy/ui-core/core', () => require('../testing/ui-core-core.mock'));

import { PermissionsEnum } from '@gauzy/contracts';
import { PluginNavItemInput } from '@gauzy/plugin-ui';
import { storeOf } from '../testing/fixtures';
import { purchasingFeatureGuard } from './guards/purchasing-feature.guard';
import { PURCHASING_NAV_GROUP, PURCHASING_ROUTE, PurchasingUiPlugin } from './purchasing-ui.plugin';

const { PURCHASE_ORDERS_VIEW, GOODS_RECEIPTS_VIEW, VENDOR_TERMS_VIEW } = PermissionsEnum;

/** The menu's own rule (`BaseNavMenuComponent.isSectionHidden` of `@gauzy/ui-core`), for the entries of this plugin. */
function shownEntries(store: ReturnType<typeof storeOf>): string[] {
	const isShown = ({ data }: PluginNavItemInput) =>
		store.hasAnyPermission(...(data.permissionKeys as PermissionsEnum[])) &&
		(!data.featureKey || store.hasFeatureEnabled());
	return isShown(PURCHASING_NAV_GROUP)
		? [PURCHASING_NAV_GROUP.id, ...(PURCHASING_NAV_GROUP.items ?? []).filter(isShown).map(({ id }) => id)]
		: [];
}

describe('PurchasingUiPlugin', () => {
	it('adds the Purchasing group after Sales', () => {
		expect(PurchasingUiPlugin.navMenu).toEqual([{ type: 'config', config: PURCHASING_NAV_GROUP, before: 'tasks' }]);
	});

	it('shows no entry while the feature is off, whatever the user may do', () => {
		const store = storeOf([PURCHASE_ORDERS_VIEW, GOODS_RECEIPTS_VIEW, VENDOR_TERMS_VIEW], { enabled: false });
		expect(shownEntries(store)).toEqual([]);
	});

	it('shows no entry to a user without a view permission', () => {
		expect(shownEntries(storeOf([PermissionsEnum.ORG_INVENTORY_VIEW]))).toEqual([]);
	});

	it('shows every entry with the feature and the permissions', () => {
		expect(shownEntries(storeOf([PURCHASE_ORDERS_VIEW, GOODS_RECEIPTS_VIEW, VENDOR_TERMS_VIEW]))).toEqual([
			'purchasing',
			'purchasing-orders',
			'purchasing-receipts',
			'purchasing-vendor-terms'
		]);
	});

	it.each([
		[PURCHASE_ORDERS_VIEW, 'purchasing-orders'],
		[GOODS_RECEIPTS_VIEW, 'purchasing-receipts'],
		[VENDOR_TERMS_VIEW, 'purchasing-vendor-terms']
	])('shows with %s only its own entry', (permission, entry) => {
		expect(shownEntries(storeOf([permission]))).toEqual(['purchasing', entry]);
	});

	it('ties every entry to the feature', () => {
		const entries = [PURCHASING_NAV_GROUP, ...(PURCHASING_NAV_GROUP.items ?? [])];
		expect(entries.map(({ data }) => data.featureKey)).toEqual(entries.map(() => 'FEATURE_PURCHASING'));
	});

	it('serves /pages/purchasing behind the feature guard', () => {
		expect(PurchasingUiPlugin.routes).toEqual([PURCHASING_ROUTE]);
		expect(PURCHASING_ROUTE).toMatchObject({
			location: 'page-sections',
			path: 'purchasing',
			canActivate: [purchasingFeatureGuard]
		});
	});
});

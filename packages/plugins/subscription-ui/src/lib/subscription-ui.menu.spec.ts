import { PermissionsEnum } from '@gauzy/contracts';
import { BaseNavMenuComponent, NavMenuSectionItem } from '@gauzy/ui-core/core';
import { SUBSCRIPTIONS_NAV_ITEM } from './subscription-ui.plugin';

/** The Sales entry, put through the app menu's own rule. */
describe('The Subscriptions entry of the Sales menu', () => {
	function isHidden(permissions: string[], features: string[]): boolean {
		const _store = {
			hasAnyPermission: (...asked: PermissionsEnum[]) => asked.some((one) => permissions.includes(one)),
			hasFeatureEnabled: (feature: string) => features.includes(feature)
		};
		return BaseNavMenuComponent.prototype.isSectionHidden.call(
			{ _store } as unknown as BaseNavMenuComponent,
			SUBSCRIPTIONS_NAV_ITEM as unknown as NavMenuSectionItem
		);
	}

	it('is shown to a person who may see subscriptions, where the feature is on', () => {
		expect(isHidden(['SUBSCRIPTIONS_VIEW'], ['FEATURE_SUBSCRIPTION'])).toBe(false);
	});

	it('is hidden while the feature is off, whatever else is on', () => {
		expect(isHidden(['SUBSCRIPTIONS_VIEW', 'SUBSCRIPTIONS_BILL'], ['FEATURE_SUBSCRIPTION_BILLING'])).toBe(true);
	});

	it('is hidden without the permission', () => {
		expect(isHidden(['SUBSCRIPTIONS_BILL', 'ORDERS_VIEW'], ['FEATURE_SUBSCRIPTION'])).toBe(true);
	});
});

import { PermissionsEnum } from '@gauzy/contracts';
import { BaseNavMenuComponent, NavMenuSectionItem } from '@gauzy/ui-core/core';
import { RETURNS_NAV_ITEM } from './returns-ui.plugin';

/** The Sales entry, put through the app menu's own rule. */
describe('The Returns entry of the Sales menu', () => {
	function isHidden(permissions: string[], isFeatureOn: boolean): boolean {
		const _store = {
			hasAnyPermission: (...asked: PermissionsEnum[]) => asked.some((one) => permissions.includes(one)),
			hasFeatureEnabled: (feature: string) => isFeatureOn && feature === 'FEATURE_RETURNS'
		};
		return BaseNavMenuComponent.prototype.isSectionHidden.call(
			{ _store } as unknown as BaseNavMenuComponent,
			RETURNS_NAV_ITEM as unknown as NavMenuSectionItem
		);
	}

	it.each(['RETURNS_VIEW', 'CLAIMS_VIEW', 'EXCHANGES_VIEW'])('is shown with %s', (permission) => {
		expect(isHidden([permission], true)).toBe(false);
	});

	it('is hidden while the feature is off, whatever the permissions', () => {
		expect(isHidden(['RETURNS_VIEW', 'CLAIMS_VIEW', 'EXCHANGES_VIEW', 'RETURNS_APPROVE'], false)).toBe(true);
	});

	it('is hidden without a view permission of the desk', () => {
		expect(isHidden(['ORDERS_VIEW', 'RETURNS_CREATE'], true)).toBe(true);
	});
});

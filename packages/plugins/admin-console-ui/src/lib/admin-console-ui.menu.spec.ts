import { PermissionsEnum } from '@gauzy/contracts';
import { BaseNavMenuComponent, NavMenuSectionItem } from '@gauzy/ui-core/core';
import { ADMIN_CONSOLE_NAV_ITEM } from './admin-console-ui.plugin';

/** The Settings entry, put through the app menu's own rule. */
describe('The Administration entry of the Settings menu', () => {
	function isHidden(permissions: string[], isFeatureOn: boolean): boolean {
		const _store = {
			hasAnyPermission: (...asked: PermissionsEnum[]) => asked.some((one) => permissions.includes(one)),
			hasFeatureEnabled: (feature: string) => isFeatureOn && feature === 'FEATURE_ADMIN_CONSOLE'
		};
		return BaseNavMenuComponent.prototype.isSectionHidden.call(
			{ _store } as unknown as BaseNavMenuComponent,
			ADMIN_CONSOLE_NAV_ITEM as unknown as NavMenuSectionItem
		);
	}

	it.each(['ADMIN_CONSOLE_VIEW', 'ADMIN_JOBS_VIEW', 'ADMIN_JOBS_MANAGE'])('is shown with %s', (permission) => {
		expect(isHidden([permission], true)).toBe(false);
	});

	it('is hidden while the feature is off, whatever the permissions', () => {
		expect(isHidden(['ADMIN_CONSOLE_VIEW', 'ADMIN_JOBS_VIEW', 'ADMIN_JOBS_MANAGE'], false)).toBe(true);
	});

	it('is hidden without a permission of the console', () => {
		expect(isHidden(['ORG_USERS_VIEW'], true)).toBe(true);
	});
});

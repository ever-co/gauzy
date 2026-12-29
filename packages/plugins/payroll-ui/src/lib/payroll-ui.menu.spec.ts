import { PermissionsEnum } from '@gauzy/contracts';
import { BaseNavMenuComponent, NavMenuSectionItem } from '@gauzy/ui-core/core';
import { PAYROLL_NAV_GROUP } from './payroll-ui.plugin';

/** The Payroll group and its entries, put through the app menu's own rule. */
describe('The Payroll group of the menu', () => {
	const entries = [PAYROLL_NAV_GROUP, ...(PAYROLL_NAV_GROUP.items ?? [])] as unknown as NavMenuSectionItem[];

	function hidden(permissions: PermissionsEnum[], isFeatureOn: boolean): boolean[] {
		const _store = {
			hasAnyPermission: (...asked: PermissionsEnum[]) => asked.some((one) => permissions.includes(one)),
			hasFeatureEnabled: (feature: string) => isFeatureOn && feature === 'FEATURE_PAYROLL'
		};
		return entries.map((entry) =>
			BaseNavMenuComponent.prototype.isSectionHidden.call({ _store } as unknown as BaseNavMenuComponent, entry)
		);
	}

	it('is shown with the feature and the permission to view payroll', () => {
		expect(hidden([PermissionsEnum.ORG_PAYROLL_VIEW], true)).toEqual([false, false]);
	});

	it('is hidden while the feature is off, whatever the user may do', () => {
		const all = [
			PermissionsEnum.ORG_PAYROLL_VIEW,
			PermissionsEnum.ORG_PAYROLL_EDIT,
			PermissionsEnum.ORG_PAYROLL_APPROVE
		];
		expect(hidden(all, false)).toEqual([true, true]);
	});

	it('is hidden without the permission to view payroll', () => {
		expect(hidden([PermissionsEnum.ORG_EMPLOYEES_VIEW, PermissionsEnum.ORG_PAYROLL_EDIT], true)).toEqual([
			true,
			true
		]);
	});
});

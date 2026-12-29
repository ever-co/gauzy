import { PermissionsEnum } from '@gauzy/contracts';
import { defineDeclarativePlugin, PluginNavItemInput, PluginRouteInput, PluginUiDefinition } from '@gauzy/plugin-ui';
import { payrollFeatureGuard } from './guards/payroll-feature.guard';
import { PAYROLL_FEATURE, PAYROLL_LINK, PAYROLL_PATH, PAYROLL_RUNS_LINK } from './payroll-ui.constants';

/** `/pages/payroll`, loaded on first visit and closed while `FEATURE_PAYROLL` is off. */
export const PAYROLL_ROUTE: PluginRouteInput = {
	location: 'page-sections',
	path: PAYROLL_PATH,
	loadChildren: () => import('./payroll-ui.routes').then((m) => m.PAYROLL_ROUTES),
	canActivate: [payrollFeatureGuard],
	data: {
		selectors: { project: false, team: false, employee: false, date: false, organization: true }
	}
};

/**
 * The menu group. The menu itself leaves out an entry whose feature is off for the selected organization or whose
 * permission the user does not hold, so with `FEATURE_PAYROLL` off it looks as it did before.
 */
export const PAYROLL_NAV_GROUP: PluginNavItemInput = {
	id: 'payroll',
	title: 'Payroll',
	icon: 'fas fa-money-check-alt',
	link: PAYROLL_LINK,
	data: {
		translationKey: 'PAYROLL.MENU.GROUP',
		featureKey: PAYROLL_FEATURE,
		permissionKeys: [PermissionsEnum.ORG_PAYROLL_VIEW]
	},
	items: [
		{
			id: 'payroll-runs',
			title: 'Pay runs',
			icon: 'fas fa-list',
			link: PAYROLL_RUNS_LINK,
			data: {
				translationKey: 'PAYROLL.MENU.RUNS',
				featureKey: PAYROLL_FEATURE,
				permissionKeys: [PermissionsEnum.ORG_PAYROLL_VIEW]
			}
		}
	]
};

/**
 * The payroll pages (`@gauzy/plugin-payroll-ui`, `docs/specs/features/payroll-setup` and
 * `docs/specs/features/payroll-processing`): the pay runs whose lines are typed in, over the `/payroll-run` routes of
 * the core. Registered in `apps/gauzy/src/plugin-ui.config.ts`. The definition names no feature of its own: the feature
 * belongs to the organization, which can change while the app is open, so the menu and the route ask for it each time.
 */
export const PayrollUiPlugin: PluginUiDefinition = defineDeclarativePlugin('payroll', {
	version: '0.1.0',
	location: 'page-sections',
	routes: [PAYROLL_ROUTE],
	// After Employees: `organization` is the section that follows it.
	navMenu: [{ type: 'config', config: PAYROLL_NAV_GROUP, before: 'organization' }]
});

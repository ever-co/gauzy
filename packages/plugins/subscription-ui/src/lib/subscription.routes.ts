import { Route, Routes } from '@angular/router';
import { PermissionsEnum } from '@gauzy/contracts';
import { PermissionsGuard } from '@gauzy/ui-core/core';
import { subscriptionBillingGuard } from './guards/subscription-billing.guard';
import { PLANS_LINK, PLANS_PATH, RUNS_PATH, SUBSCRIPTIONS_LINK } from './subscription-ui.constants';

/** Subscriptions belong to an organization, not to a project, a team, an employee or a day. */
const SELECTORS = { project: false, team: false, employee: false, date: false, organization: true };

/**
 * Each page asks for the permission of its own API routes; without it the link leads to a page that asks for less. The
 * permission to see subscriptions is asked for by the desk's own route.
 */
function gatedBy(permission: PermissionsEnum, redirectTo: string): Pick<Route, 'canActivate' | 'data'> {
	return {
		canActivate: [PermissionsGuard],
		data: { selectors: SELECTORS, permissions: { only: [permission], redirectTo } }
	};
}

/** The pages of the subscriptions desk, inside its shell. A subscription's own page is last: its path takes any one word. */
export const SUBSCRIPTION_ROUTES: Routes = [
	{
		path: '',
		loadComponent: () =>
			import('./components/shell/subscription-shell.component').then((m) => m.SubscriptionShellComponent),
		children: [
			{
				path: '',
				pathMatch: 'full',
				data: { selectors: SELECTORS },
				loadComponent: () =>
					import('./pages/subscriptions/subscriptions-page.component').then(
						(m) => m.SubscriptionsPageComponent
					)
			},
			{
				path: PLANS_PATH,
				data: { selectors: SELECTORS },
				loadComponent: () =>
					import('./pages/plans/subscription-plans-page.component').then(
						(m) => m.SubscriptionPlansPageComponent
					)
			},
			{
				path: `${PLANS_PATH}/new`,
				...gatedBy(PermissionsEnum.SUBSCRIPTIONS_CREATE, PLANS_LINK),
				loadComponent: () =>
					import('./pages/plans/subscription-plan-editor.component').then(
						(m) => m.SubscriptionPlanEditorComponent
					)
			},
			{
				path: `${PLANS_PATH}/:id`,
				...gatedBy(PermissionsEnum.SUBSCRIPTIONS_EDIT, PLANS_LINK),
				loadComponent: () =>
					import('./pages/plans/subscription-plan-editor.component').then(
						(m) => m.SubscriptionPlanEditorComponent
					)
			},
			{
				path: RUNS_PATH,
				canActivate: [PermissionsGuard, subscriptionBillingGuard],
				data: {
					selectors: SELECTORS,
					permissions: { only: [PermissionsEnum.SUBSCRIPTIONS_BILL], redirectTo: SUBSCRIPTIONS_LINK }
				},
				loadComponent: () =>
					import('./pages/runs/subscription-runs-page.component').then((m) => m.SubscriptionRunsPageComponent)
			},
			{
				path: ':id',
				data: { selectors: SELECTORS },
				loadComponent: () =>
					import('./pages/subscription-detail/subscription-detail.component').then(
						(m) => m.SubscriptionDetailComponent
					)
			}
		]
	}
];

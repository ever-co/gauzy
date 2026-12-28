import { Route, Routes } from '@angular/router';
import { PermissionsEnum } from '@gauzy/contracts';
import { PermissionsGuard } from '@gauzy/ui-core/core';
import { returnsLandingGuard } from './guards/returns-landing.guard';
import { CLAIMS_PATH, EXCHANGES_PATH, RETURN_REASONS_PATH, RETURNS_LINK } from './returns-ui.constants';

/** Returns belong to an organization, not to a project, a team, an employee or a day. */
const SELECTORS = { project: false, team: false, employee: false, date: false, organization: true };

/** Each page asks for the permission of its own API routes; without it the link leads to the desk's first page. */
function gatedBy(permission: PermissionsEnum): Pick<Route, 'canActivate' | 'data'> {
	return {
		canActivate: [PermissionsGuard],
		data: { selectors: SELECTORS, permissions: { only: [permission], redirectTo: RETURNS_LINK } }
	};
}

/** The pages of the returns desk, inside its shell. A return's own page is last: its path takes any one segment. */
export const RETURNS_ROUTES: Routes = [
	{
		path: '',
		loadComponent: () => import('./components/shell/returns-shell.component').then((m) => m.ReturnsShellComponent),
		children: [
			{
				path: '',
				pathMatch: 'full',
				canActivate: [returnsLandingGuard],
				data: { selectors: SELECTORS },
				loadComponent: () =>
					import('./components/returns-list/returns-list.component').then((m) => m.ReturnsListComponent)
			},
			{
				path: CLAIMS_PATH,
				...gatedBy(PermissionsEnum.CLAIMS_VIEW),
				loadComponent: () => import('./components/claims/claims.component').then((m) => m.ClaimsComponent)
			},
			{
				path: `${CLAIMS_PATH}/:id`,
				...gatedBy(PermissionsEnum.CLAIMS_VIEW),
				loadComponent: () =>
					import('./components/claims/claim-detail.component').then((m) => m.ClaimDetailComponent)
			},
			{
				path: EXCHANGES_PATH,
				...gatedBy(PermissionsEnum.EXCHANGES_VIEW),
				loadComponent: () =>
					import('./components/exchanges/exchanges.component').then((m) => m.ExchangesComponent)
			},
			{
				path: `${EXCHANGES_PATH}/:id`,
				...gatedBy(PermissionsEnum.EXCHANGES_VIEW),
				loadComponent: () =>
					import('./components/exchanges/exchange-detail.component').then((m) => m.ExchangeDetailComponent)
			},
			{
				path: RETURN_REASONS_PATH,
				...gatedBy(PermissionsEnum.RETURNS_VIEW),
				loadComponent: () =>
					import('./components/return-reasons/return-reasons.component').then((m) => m.ReturnReasonsComponent)
			},
			{
				path: ':id',
				...gatedBy(PermissionsEnum.RETURNS_VIEW),
				loadComponent: () =>
					import('./components/return-detail/return-detail.component').then((m) => m.ReturnDetailComponent)
			}
		]
	}
];

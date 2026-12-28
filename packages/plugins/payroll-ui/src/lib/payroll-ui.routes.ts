import { Routes } from '@angular/router';
import { PermissionsEnum } from '@gauzy/contracts';
import { PermissionsGuard } from '@gauzy/ui-core/core';
import { PayrollShellComponent } from './components/payroll-shell.component';
import { PAYROLL_FALLBACK_LINK } from './payroll-ui.constants';

/** What the header offers on these pages: they work with the organization, not with a project, a team or a period. */
export const PAYROLL_SELECTORS = {
	project: false,
	team: false,
	employee: false,
	date: false,
	organization: true
};

/** A page opens with the permission its API route asks for. */
function only(permission: PermissionsEnum) {
	return {
		canActivate: [PermissionsGuard],
		data: {
			permissions: { only: [permission], redirectTo: PAYROLL_FALLBACK_LINK },
			selectors: PAYROLL_SELECTORS
		}
	};
}

const typedRun = () => import('./runs/typed-run.component').then((m) => m.TypedRunComponent);

export const PAYROLL_ROUTES: Routes = [
	{
		path: '',
		component: PayrollShellComponent,
		children: [
			{ path: '', pathMatch: 'full', redirectTo: 'runs' },
			{
				path: 'runs',
				...only(PermissionsEnum.ORG_PAYROLL_VIEW),
				loadComponent: () => import('./runs/runs-list.component').then((m) => m.RunsListComponent)
			},
			{ path: 'runs/new', ...only(PermissionsEnum.ORG_PAYROLL_EDIT), loadComponent: typedRun },
			{ path: 'runs/:id', ...only(PermissionsEnum.ORG_PAYROLL_VIEW), loadComponent: typedRun }
		]
	}
];

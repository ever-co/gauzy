import { Route, Routes } from '@angular/router';
import { PermissionsEnum } from '@gauzy/contracts';
import {
	ADMIN_CONSOLE_LINK,
	ADMIN_DEAD_LETTERS_PATH,
	ADMIN_JOBS_PATH,
	ADMIN_QUEUES_PATH,
	ADMIN_WORKERS_PATH,
	AdminConsolePermission
} from './admin-console-ui.constants';
import { adminConsolePermissionGuard } from './guards/admin-console-permission.guard';

/** The console shows an installation, not an organization's day: the header offers none of its selectors. */
const SELECTORS = { project: false, team: false, employee: false, date: false, organization: false };

/** What only an operator may open also asks for its own permission; without it the link leads to the console home. */
function gatedBy(permission: PermissionsEnum): Pick<Route, 'canActivate' | 'data'> {
	return {
		canActivate: [adminConsolePermissionGuard],
		data: { selectors: SELECTORS, permissions: { only: [permission], redirectTo: ADMIN_CONSOLE_LINK } }
	};
}

/** The pages of the console, inside its shell. */
export const ADMIN_CONSOLE_ROUTES: Routes = [
	{
		path: '',
		loadComponent: () =>
			import('./components/shell/admin-console-shell.component').then((m) => m.AdminConsoleShellComponent),
		children: [
			{
				path: '',
				pathMatch: 'full',
				data: { selectors: SELECTORS },
				loadComponent: () =>
					import('./components/overview/admin-overview.component').then((m) => m.AdminOverviewComponent)
			},
			{
				path: ADMIN_JOBS_PATH,
				...gatedBy(AdminConsolePermission.JOBS_VIEW),
				loadComponent: () => import('./components/jobs/admin-jobs.component').then((m) => m.AdminJobsComponent)
			},
			{
				path: `${ADMIN_JOBS_PATH}/:jobId`,
				...gatedBy(AdminConsolePermission.JOBS_VIEW),
				loadComponent: () =>
					import('./components/jobs/admin-job-detail.component').then((m) => m.AdminJobDetailComponent)
			},
			{
				path: ADMIN_WORKERS_PATH,
				...gatedBy(AdminConsolePermission.JOBS_VIEW),
				loadComponent: () =>
					import('./components/workers/admin-workers.component').then((m) => m.AdminWorkersComponent)
			},
			{
				path: ADMIN_QUEUES_PATH,
				...gatedBy(AdminConsolePermission.JOBS_VIEW),
				loadComponent: () =>
					import('./components/queues/admin-queues.component').then((m) => m.AdminQueuesComponent)
			},
			{
				path: ADMIN_DEAD_LETTERS_PATH,
				...gatedBy(AdminConsolePermission.JOBS_MANAGE),
				loadComponent: () =>
					import('./components/dead-letters/admin-dead-letters.component').then(
						(m) => m.AdminDeadLettersComponent
					)
			}
		]
	}
];

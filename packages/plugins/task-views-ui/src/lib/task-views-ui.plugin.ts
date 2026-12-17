import { inject, Injector } from '@angular/core';
import { Routes } from '@angular/router';
import { Subscription } from 'rxjs';
import { PermissionsEnum } from '@gauzy/contracts';
import {
	defineDeclarativePlugin,
	PageExtensionDefinition,
	PluginRouteInput,
	PluginUiDefinition
} from '@gauzy/plugin-ui';
import { NavMenuBuilderService, PermissionsGuard, Store } from '@gauzy/ui-core/core';
import {
	KEYBOARD_SETTINGS_LINK,
	KEYBOARD_SETTINGS_NAV_ID,
	KEYBOARD_SETTINGS_PATH,
	PROJECTS_PORTFOLIO_LINK,
	PROJECTS_PORTFOLIO_NAV_BEFORE,
	PROJECTS_PORTFOLIO_NAV_ID,
	PROJECTS_PORTFOLIO_PATH,
	SETTINGS_NAV_SECTION_ID,
	TASK_GANTT_LINK,
	TASK_GANTT_NAV_ID,
	TASK_GANTT_PATH,
	TASK_MY_LINK,
	TASK_MY_NAV_ID,
	TASK_MY_PATH,
	TASK_PLAN_LINK,
	TASK_PLAN_NAV_ID,
	TASK_PLAN_PATH,
	TASK_REFERENCE_EXTENSION_ID,
	TASK_SPRINT_LINK,
	TASK_SPRINT_NAV_ID,
	TASK_SPRINT_PATH,
	TASK_VIEW_ACTIONS_SLOT,
	TASK_VIEWS_BUILT_IN_SEGMENT,
	TASK_VIEWS_LINK,
	TASK_VIEWS_NAV_ID,
	TASK_VIEWS_NAV_SECTION_ID,
	TASK_VIEWS_PATH,
	TASK_VIEWS_SECTIONS_LOCATION,
	TIME_LEDGER_LINK,
	TIME_LEDGER_NAV_BEFORE,
	TIME_LEDGER_NAV_ID,
	TIME_LEDGER_PATH
} from './task-views-ui.constants';
import { registerGlobalShortcuts } from './keyboard/global-shortcuts';
import { browserStorage, DEFAULT_VIEW, readLastView, viewPath } from './models/last-view';
import { ShortcutRegistryService } from './keyboard/shortcut-registry.service';
import { TaskViewsAvailabilityService } from './services/task-views-availability.service';
import en from '../i18n/en.json';
import pl from '../i18n/pl.json';

const loadPage = () =>
	import('./components/task-views-page/task-views-page.component').then((m) => m.TaskViewsPageComponent);

/**
 * Where the Views entry lands: the view the signed-in person opened last in the selected organization (a saved board
 * of the sprint opens ready, without picking it again), my tasks when none is remembered.
 */
export function lastViewRedirect(): string {
	const store = inject(Store, { optional: true });
	let ref = null;
	try {
		// On a first load the route is read before the user is: the ids the store keeps across reloads answer then.
		const userId = store?.user?.id ?? store?.userId;
		ref = readLastView(browserStorage(), {
			userId: userId ? String(userId) : null,
			organizationId: store?.selectedOrganization?.id ?? store?.organizationId ?? null
		});
	} catch {
		// The store cannot be read yet: the default view.
	}
	return viewPath(ref ?? DEFAULT_VIEW);
}

/** The page (standalone, loaded on first visit): a built-in view by key, or a saved view by id. */
export const TASK_VIEWS_CHILD_ROUTES: Routes = [
	{ path: '', pathMatch: 'full', redirectTo: lastViewRedirect },
	{ path: `${TASK_VIEWS_BUILT_IN_SEGMENT}/:key`, loadComponent: loadPage },
	{ path: ':viewId', loadComponent: loadPage }
];

/** `/pages/task-views`, for users who may see tasks. */
export const TASK_VIEWS_PAGE_ROUTE: PluginRouteInput = {
	location: 'page-sections',
	path: TASK_VIEWS_PATH,
	loadChildren: () => Promise.resolve(TASK_VIEWS_CHILD_ROUTES),
	canActivate: [PermissionsGuard],
	data: {
		permissions: {
			only: [PermissionsEnum.ALL_ORG_VIEW, PermissionsEnum.ORG_TASK_VIEW],
			redirectTo: '/pages/dashboard'
		},
		selectors: {
			project: false,
			team: false,
			employee: false,
			date: false,
			organization: true
		}
	}
};

/** `/pages/task-sprint`: the board of the sprint running today, for users who may see tasks. */
export const TASK_SPRINT_PAGE_ROUTE: PluginRouteInput = {
	location: 'page-sections',
	path: TASK_SPRINT_PATH,
	loadComponent: () =>
		import('./components/sprint-board-page/sprint-board-page.component').then((m) => m.SprintBoardPageComponent),
	canActivate: [PermissionsGuard],
	data: TASK_VIEWS_PAGE_ROUTE.data
};

/**
 * [GARD] `/pages/task-my`: Moje zadania, the same sprint board opened on the reader's tasks of the current sprint (the
 * page reads `boardMode` from the route).
 */
export const TASK_MY_PAGE_ROUTE: PluginRouteInput = {
	location: 'page-sections',
	path: TASK_MY_PATH,
	loadComponent: () =>
		import('./components/sprint-board-page/sprint-board-page.component').then((m) => m.SprintBoardPageComponent),
	canActivate: [PermissionsGuard],
	data: { ...TASK_VIEWS_PAGE_ROUTE.data, boardMode: 'mine' }
};

/**
 * [GARD] `/pages/task-planning`: Planowane zadania, the tasks out of any sprint beside the open sprints, for a task to
 * be dragged into a sprint and a person onto a task.
 */
export const TASK_PLAN_PAGE_ROUTE: PluginRouteInput = {
	location: 'page-sections',
	path: TASK_PLAN_PATH,
	loadComponent: () =>
		import('./components/sprint-planning-page/sprint-planning-page.component').then(
			(m) => m.SprintPlanningPageComponent
		),
	canActivate: [PermissionsGuard],
	data: TASK_VIEWS_PAGE_ROUTE.data
};

/**
 * [GARD] `/pages/task-gantt`: Harmonogram (Gantt), the tasks of the sprints (or projects) picked as bars on a calendar,
 * grouped by project or by person, with the sprints shaded behind them.
 */
export const TASK_GANTT_PAGE_ROUTE: PluginRouteInput = {
	location: 'page-sections',
	path: TASK_GANTT_PATH,
	loadComponent: () => import('./components/gantt-page/gantt-page.component').then((m) => m.GanttPageComponent),
	canActivate: [PermissionsGuard],
	data: TASK_VIEWS_PAGE_ROUTE.data
};

/**
 * [GARD] `/pages/time-ledger`: Ewidencja czasu, for anyone who tracks time or views the organization. What each reader
 * sees inside (their own hours, everyone's, amounts) follows their permissions (see `ledgerAccess`).
 */
export const TIME_LEDGER_PAGE_ROUTE: PluginRouteInput = {
	location: 'page-sections',
	path: TIME_LEDGER_PATH,
	loadComponent: () =>
		import('./components/time-ledger-page/time-ledger-page.component').then((m) => m.TimeLedgerPageComponent),
	canActivate: [PermissionsGuard],
	data: {
		permissions: {
			only: [PermissionsEnum.ALL_ORG_VIEW, PermissionsEnum.TIME_TRACKER],
			redirectTo: '/pages/dashboard'
		},
		selectors: {
			project: false,
			team: false,
			employee: false,
			date: false,
			organization: true
		}
	}
};

/**
 * [GARD] `/pages/projects-portfolio`: Projekty, the portfolio of the organization's projects (cards, list, time axis)
 * with their tasks and hours, for anyone who may see the projects. Amounts follow `ledgerAccess` (managers only).
 */
export const PROJECTS_PORTFOLIO_PAGE_ROUTE: PluginRouteInput = {
	location: 'page-sections',
	path: PROJECTS_PORTFOLIO_PATH,
	loadComponent: () =>
		import('./components/projects-portfolio-page/projects-portfolio-page.component').then(
			(m) => m.ProjectsPortfolioPageComponent
		),
	canActivate: [PermissionsGuard],
	data: {
		permissions: {
			only: [PermissionsEnum.ALL_ORG_VIEW, PermissionsEnum.ORG_PROJECT_VIEW],
			redirectTo: '/pages/dashboard'
		},
		selectors: {
			project: false,
			team: false,
			employee: false,
			date: false,
			organization: true
		}
	}
};

/** Settings → Keyboard shortcuts (`/pages/settings/keyboard-shortcuts`), every signed-in user's own. */
export const KEYBOARD_SETTINGS_ROUTE: PluginRouteInput = {
	location: 'settings-sections',
	path: KEYBOARD_SETTINGS_PATH,
	loadComponent: () =>
		import('./keyboard/keyboard-settings-page.component').then((m) => m.KeyboardSettingsPageComponent),
	data: {
		selectors: {
			project: false,
			team: false,
			employee: false,
			date: false,
			organization: true
		}
	}
};

/** `KEY-123` with copy on a task's own page, beside Edit and Copy link. */
export const TASK_REFERENCE_EXTENSION: PageExtensionDefinition = {
	id: TASK_REFERENCE_EXTENSION_ID,
	slotId: TASK_VIEW_ACTIONS_SLOT,
	loadComponent: () =>
		import('./components/task-reference-chip/task-reference-chip.component').then(
			(m) => m.TaskReferenceChipComponent
		),
	permissions: [PermissionsEnum.ORG_TASK_VIEW],
	order: 10,
	metadata: { title: 'Task reference', icon: 'hash-outline' }
};

/** The Tasks → Views entry of the core Tasks nav section. */
export const TASK_VIEWS_NAV_ITEM = {
	id: TASK_VIEWS_NAV_ID,
	title: 'Views',
	icon: 'fas fa-layer-group',
	link: TASK_VIEWS_LINK,
	pathMatch: 'prefix' as const,
	data: {
		translationKey: 'TASK_VIEWS.MENU',
		permissionKeys: [PermissionsEnum.ALL_ORG_VIEW, PermissionsEnum.ORG_TASK_VIEW]
	}
};

/** The Tasks → Sprint entry, below Views. */
export const TASK_SPRINT_NAV_ITEM = {
	id: TASK_SPRINT_NAV_ID,
	title: 'Sprint',
	icon: 'fas fa-columns',
	link: TASK_SPRINT_LINK,
	pathMatch: 'prefix' as const,
	data: {
		translationKey: 'TASK_VIEWS.SPRINT.MENU',
		permissionKeys: [PermissionsEnum.ALL_ORG_VIEW, PermissionsEnum.ORG_TASK_VIEW]
	}
};

/** [GARD] The Tasks → Planowane zadania entry, above Moje zadania. */
export const TASK_PLAN_NAV_ITEM = {
	id: TASK_PLAN_NAV_ID,
	title: 'Planned tasks',
	icon: 'fas fa-tasks',
	link: TASK_PLAN_LINK,
	pathMatch: 'prefix' as const,
	data: {
		translationKey: 'TASK_VIEWS.PLAN.MENU',
		permissionKeys: [PermissionsEnum.ALL_ORG_VIEW, PermissionsEnum.ORG_TASK_VIEW]
	}
};

/** [GARD] The Tasks → Moje zadania entry (the board), above Sprint. */
export const TASK_MY_NAV_ITEM = {
	id: TASK_MY_NAV_ID,
	title: 'My tasks',
	icon: 'fas fa-user-check',
	link: TASK_MY_LINK,
	pathMatch: 'prefix' as const,
	data: {
		translationKey: 'TASK_VIEWS.MY.MENU',
		permissionKeys: [PermissionsEnum.ALL_ORG_VIEW, PermissionsEnum.ORG_TASK_VIEW]
	}
};

/** [GARD] The Tasks → Harmonogram (Gantt) entry, below Sprint. */
export const TASK_GANTT_NAV_ITEM = {
	id: TASK_GANTT_NAV_ID,
	title: 'Gantt',
	icon: 'fas fa-stream',
	link: TASK_GANTT_LINK,
	pathMatch: 'prefix' as const,
	data: {
		translationKey: 'TASK_VIEWS.GANTT.MENU',
		permissionKeys: [PermissionsEnum.ALL_ORG_VIEW, PermissionsEnum.ORG_TASK_VIEW]
	}
};

/** [GARD] Ewidencja czasu: a top-level entry of the sidebar, right after Zadania. */
export const TIME_LEDGER_NAV_ITEM = {
	id: TIME_LEDGER_NAV_ID,
	title: 'Time ledger',
	icon: 'fas fa-business-time',
	link: TIME_LEDGER_LINK,
	pathMatch: 'prefix' as const,
	data: {
		translationKey: 'TASK_VIEWS.LEDGER.MENU',
		permissionKeys: [PermissionsEnum.ALL_ORG_VIEW, PermissionsEnum.TIME_TRACKER]
	}
};

/** [GARD] Projekty: a top-level entry of the sidebar, right after Ewidencja czasu (in place of Gauzy's table). */
export const PROJECTS_PORTFOLIO_NAV_ITEM = {
	id: PROJECTS_PORTFOLIO_NAV_ID,
	title: 'Projects',
	icon: 'fas fa-book',
	link: PROJECTS_PORTFOLIO_LINK,
	pathMatch: 'prefix' as const,
	data: {
		translationKey: 'TASK_VIEWS.PROJECTS.MENU',
		permissionKeys: [PermissionsEnum.ALL_ORG_VIEW, PermissionsEnum.ORG_PROJECT_VIEW]
	}
};

/** [GARD] Adds Projekty to the sidebar (after Ewidencja czasu: both go before the same core section, in this order). */
export function registerProjectsPortfolioEntry(injector: Injector): void {
	injector
		.get(NavMenuBuilderService)
		.addNavMenuSection(PROJECTS_PORTFOLIO_NAV_ITEM as never, PROJECTS_PORTFOLIO_NAV_BEFORE);
}

/**
 * [GARD] Adds Ewidencja czasu to the sidebar. It reads Gauzy's own time logs, so unlike the task views it does not wait
 * for the task views extensions of the API.
 */
export function registerTimeLedgerEntry(injector: Injector): void {
	injector.get(NavMenuBuilderService).addNavMenuSection(TIME_LEDGER_NAV_ITEM as never, TIME_LEDGER_NAV_BEFORE);
}

/** The Settings → Keyboard shortcuts entry. */
export const KEYBOARD_SETTINGS_NAV_ITEM = {
	id: KEYBOARD_SETTINGS_NAV_ID,
	title: 'Keyboard shortcuts',
	icon: 'fas fa-keyboard',
	link: KEYBOARD_SETTINGS_LINK,
	data: {
		translationKey: 'TASK_VIEWS.SHORTCUTS.MENU'
	}
};

/**
 * Adds the nav entries and mounts the keyboard shortcuts once the API serves the task views to the signed-in user,
 * and takes them away again when that changes (signed out, another organization, the switch turned off). Where the
 * API answers 404 (`GAUZY_TASK_VIEWS_ENABLED` unset, the default) none of it appears: no entry, no key listener, no
 * reference chip; the routes exist and the pages say the views are off.
 *
 * The nav builder has no way to remove an item, so the entries are hidden (`data.hide`) while the views are not
 * available, and added again (replacing themselves) at each change, so the menu is built anew and reads `hide`.
 */
export function registerTaskViewsEntryPoints(injector: Injector): Subscription {
	const state = { available: false, navAdded: false, removeShortcuts: null as null | (() => void) };
	return injector.get(TaskViewsAvailabilityService).available$.subscribe((available) => {
		const changed = available !== state.available;
		state.available = available;
		if ((available && !state.navAdded) || (state.navAdded && changed)) {
			state.navAdded = true;
			const nav = injector.get(NavMenuBuilderService);
			const hide = () => !state.available;
			nav.addNavMenuItems(
				[
					{ ...TASK_VIEWS_NAV_ITEM, data: { ...TASK_VIEWS_NAV_ITEM.data, hide } },
					{ ...TASK_PLAN_NAV_ITEM, data: { ...TASK_PLAN_NAV_ITEM.data, hide } },
					{ ...TASK_MY_NAV_ITEM, data: { ...TASK_MY_NAV_ITEM.data, hide } },
					{ ...TASK_SPRINT_NAV_ITEM, data: { ...TASK_SPRINT_NAV_ITEM.data, hide } },
					{ ...TASK_GANTT_NAV_ITEM, data: { ...TASK_GANTT_NAV_ITEM.data, hide } }
				] as never,
				TASK_VIEWS_NAV_SECTION_ID
			);
			nav.addNavMenuItems(
				[{ ...KEYBOARD_SETTINGS_NAV_ITEM, data: { ...KEYBOARD_SETTINGS_NAV_ITEM.data, hide } }] as never,
				SETTINGS_NAV_SECTION_ID
			);
		}
		const registry = injector.get(ShortcutRegistryService);
		if (available && !state.removeShortcuts) {
			state.removeShortcuts = registerGlobalShortcuts(injector);
			registry.mount();
		} else if (!available && state.removeShortcuts) {
			state.removeShortcuts();
			state.removeShortcuts = null;
			registry.unmount();
		}
	});
}

const declarative = defineDeclarativePlugin('task-views', {
	version: '0.1.0',
	location: TASK_VIEWS_SECTIONS_LOCATION,
	routes: [
		TASK_VIEWS_PAGE_ROUTE,
		TASK_SPRINT_PAGE_ROUTE,
		TASK_MY_PAGE_ROUTE,
		TASK_PLAN_PAGE_ROUTE,
		TASK_GANTT_PAGE_ROUTE,
		TIME_LEDGER_PAGE_ROUTE,
		PROJECTS_PORTFOLIO_PAGE_ROUTE,
		KEYBOARD_SETTINGS_ROUTE
	],
	extensions: [TASK_REFERENCE_EXTENSION],
	permissionKeys: [PermissionsEnum.ALL_ORG_VIEW, PermissionsEnum.ORG_TASK_VIEW],
	translationNamespace: 'TASK_VIEWS',
	translations: { en, pl }
});

/**
 * Task views UI plugin (`@gauzy/plugin-task-views-ui`): `/pages/task-views` (the built-in and saved views with the
 * filter tree, grouping with counts, cursor paging, manual order, conflicts on a stale save, the bulk toolbar with
 * undo), the keyboard shortcut registry with its `?` help and Settings → Keyboard shortcuts, and `KEY-123`
 * references (the rows, the task's page, the go-to box). Registered in `apps/gauzy/src/plugin-ui.config.ts`; shows
 * nothing but its routes unless the API serves the task views extensions.
 */
export const TaskViewsUiPlugin: PluginUiDefinition = {
	...declarative,
	bootstrap: (injector: Injector) => {
		declarative.bootstrap?.(injector);
		registerTaskViewsEntryPoints(injector);
		registerTimeLedgerEntry(injector);
		registerProjectsPortfolioEntry(injector);
	}
};

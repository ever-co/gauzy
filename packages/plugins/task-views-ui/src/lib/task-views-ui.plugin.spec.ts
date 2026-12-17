// The ui-core barrel boots half the app (and needs packages this spec does not have): what the plugin names from it is doubled.
jest.mock('@gauzy/ui-core/core', () => ({
	NavMenuBuilderService: class NavMenuBuilderService {},
	PermissionsGuard: class PermissionsGuard {},
	Store: class Store {},
	ToastrService: class ToastrService {},
	UsersService: class UsersService {},
	QuickActionShortcutBridge: class QuickActionShortcutBridge {},
	QuickActionsPreferencesService: class QuickActionsPreferencesService {}
}));

import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { NbDialogService } from '@nebular/theme';
import { Subject } from 'rxjs';
import { PermissionsEnum } from '@gauzy/contracts';
import { PAGE_EXTENSION_SLOTS } from '@gauzy/plugin-ui';
import { NavMenuBuilderService, Store } from '@gauzy/ui-core/core';
import { GO_TO_LINKS } from './keyboard/global-shortcuts';
import { SHORTCUT_COMMANDS } from './keyboard/shortcut-registry';
import { ShortcutRegistryService } from './keyboard/shortcut-registry.service';
import { TaskViewsAvailabilityService } from './services/task-views-availability.service';
import {
	KEYBOARD_SETTINGS_NAV_ID,
	SETTINGS_NAV_SECTION_ID,
	TASK_VIEW_ACTIONS_SLOT,
	TASK_GANTT_NAV_ID,
	TASK_MY_NAV_ID,
	TASK_PLAN_NAV_ID,
	TASK_SPRINT_NAV_ID,
	TASK_VIEWS_NAV_ID,
	TASK_VIEWS_NAV_SECTION_ID,
	TIME_LEDGER_NAV_ID,
	PROJECTS_PORTFOLIO_NAV_ID
} from './task-views-ui.constants';
import {
	KEYBOARD_SETTINGS_ROUTE,
	lastViewRedirect,
	registerTaskViewsEntryPoints,
	TASK_GANTT_PAGE_ROUTE,
	TASK_MY_PAGE_ROUTE,
	TASK_PLAN_PAGE_ROUTE,
	TASK_REFERENCE_EXTENSION,
	TASK_VIEWS_CHILD_ROUTES,
	TASK_VIEWS_PAGE_ROUTE,
	TaskViewsUiPlugin,
	registerTimeLedgerEntry,
	registerProjectsPortfolioEntry,
	PROJECTS_PORTFOLIO_NAV_ITEM,
	PROJECTS_PORTFOLIO_PAGE_ROUTE,
	TIME_LEDGER_NAV_ITEM,
	TIME_LEDGER_PAGE_ROUTE
} from './task-views-ui.plugin';
import en from '../i18n/en.json';
import pl from '../i18n/pl.json';

function injectorWith(available$: Subject<boolean>) {
	const nav = { addNavMenuItems: jest.fn() };
	const registry = { mount: jest.fn(), unmount: jest.fn(), registerAll: jest.fn(() => removeAll) };
	const removeAll = jest.fn();
	const router = { navigateByUrl: jest.fn() };
	const dialogs = { open: jest.fn() };
	const services = new Map<unknown, unknown>([
		[TaskViewsAvailabilityService, { available$ }],
		[NavMenuBuilderService, nav],
		[ShortcutRegistryService, registry],
		[Router, router],
		[NbDialogService, dialogs]
	]);
	return { injector: { get: (token: unknown) => services.get(token) } as never, nav, registry, removeAll, router };
}

describe('TaskViewsUiPlugin', () => {
	it('serves the page, its built-in and saved views, and Settings > Keyboard shortcuts', () => {
		expect(TASK_VIEWS_PAGE_ROUTE).toMatchObject({ location: 'page-sections', path: 'task-views' });
		expect((TASK_VIEWS_PAGE_ROUTE.data?.['permissions'] as { only: PermissionsEnum[] }).only).toEqual([
			PermissionsEnum.ALL_ORG_VIEW,
			PermissionsEnum.ORG_TASK_VIEW
		]);
		expect(TASK_VIEWS_CHILD_ROUTES.map((route) => route.path)).toEqual(['', 'built-in/:key', ':viewId']);
		// The entry lands on the view opened last (my tasks when none is remembered).
		expect(TASK_VIEWS_CHILD_ROUTES[0].redirectTo).toBe(lastViewRedirect);
		expect(KEYBOARD_SETTINGS_ROUTE).toMatchObject({ location: 'settings-sections', path: 'keyboard-shortcuts' });
		// [GARD] Moje zadania: the sprint board in its "mine" mode, for the same readers as the views.
		expect(TASK_MY_PAGE_ROUTE).toMatchObject({ location: 'page-sections', path: 'task-my' });
		expect(TASK_MY_PAGE_ROUTE.data?.['boardMode']).toBe('mine');
		expect(TASK_MY_PAGE_ROUTE.data?.['permissions']).toEqual(TASK_VIEWS_PAGE_ROUTE.data?.['permissions']);
		// [GARD] Planowane zadania: its own page, for the same readers as the views.
		expect(TASK_PLAN_PAGE_ROUTE).toMatchObject({ location: 'page-sections', path: 'task-planning' });
		expect(TASK_PLAN_PAGE_ROUTE.data?.['permissions']).toEqual(TASK_VIEWS_PAGE_ROUTE.data?.['permissions']);
		// [GARD] Harmonogram (Gantt): its own page, for the same readers as the views.
		expect(TASK_GANTT_PAGE_ROUTE).toMatchObject({ location: 'page-sections', path: 'task-gantt' });
		expect(TASK_GANTT_PAGE_ROUTE.data?.['permissions']).toEqual(TASK_VIEWS_PAGE_ROUTE.data?.['permissions']);
		expect(TaskViewsUiPlugin.extensions).toEqual([TASK_REFERENCE_EXTENSION]);
		expect(TASK_VIEW_ACTIONS_SLOT).toBe(PAGE_EXTENSION_SLOTS.TASK_VIEW_ACTIONS);
	});

	it('lands the Views entry on the view the person opened last in the organization, else on my tasks', () => {
		const VIEW = '11111111-1111-4111-8111-111111111111';
		const land = (store: object) => {
			TestBed.resetTestingModule();
			TestBed.configureTestingModule({ providers: [{ provide: Store, useValue: store }] });
			return TestBed.runInInjectionContext(lastViewRedirect);
		};
		localStorage.clear();
		expect(land({ user: { id: 'u1' }, selectedOrganization: { id: 'org' } })).toBe('built-in/mine');
		localStorage.setItem('gauzy_task_views_last_u1_org', `saved:${VIEW}`);
		expect(land({ user: { id: 'u1' }, selectedOrganization: { id: 'org' } })).toBe(VIEW);
		// A first load: the user is not read yet, the ids the store keeps are.
		expect(land({ userId: 'u1', organizationId: 'org' })).toBe(VIEW);
		expect(land({ user: { id: 'u2' }, selectedOrganization: { id: 'org' } })).toBe('built-in/mine');
		localStorage.clear();
	});

	it('[GARD] serves Ewidencja czasu to time trackers and org viewers, a top-level entry right after Zadania', () => {
		expect(TIME_LEDGER_PAGE_ROUTE).toMatchObject({ location: 'page-sections', path: 'time-ledger' });
		expect((TIME_LEDGER_PAGE_ROUTE.data?.['permissions'] as { only: PermissionsEnum[] }).only).toEqual([
			PermissionsEnum.ALL_ORG_VIEW,
			PermissionsEnum.TIME_TRACKER
		]);
		expect(TaskViewsUiPlugin.routes).toContain(TIME_LEDGER_PAGE_ROUTE);
		const addNavMenuSection = jest.fn();
		registerTimeLedgerEntry({ get: () => ({ addNavMenuSection }) } as never);
		expect(addNavMenuSection).toHaveBeenCalledWith(TIME_LEDGER_NAV_ITEM, 'employees');
		expect(TIME_LEDGER_NAV_ITEM).toMatchObject({ id: TIME_LEDGER_NAV_ID, link: '/pages/time-ledger' });
		expect((pl as { LEDGER: { MENU: string } }).LEDGER.MENU).toBe('Ewidencja czasu');
	});

	it('[GARD] serves Projekty to project viewers, a top-level entry after Ewidencja czasu', () => {
		expect(PROJECTS_PORTFOLIO_PAGE_ROUTE).toMatchObject({ location: 'page-sections', path: 'projects-portfolio' });
		expect((PROJECTS_PORTFOLIO_PAGE_ROUTE.data?.['permissions'] as { only: PermissionsEnum[] }).only).toEqual([
			PermissionsEnum.ALL_ORG_VIEW,
			PermissionsEnum.ORG_PROJECT_VIEW
		]);
		expect(TaskViewsUiPlugin.routes).toContain(PROJECTS_PORTFOLIO_PAGE_ROUTE);
		const addNavMenuSection = jest.fn();
		registerProjectsPortfolioEntry({ get: () => ({ addNavMenuSection }) } as never);
		expect(addNavMenuSection).toHaveBeenCalledWith(PROJECTS_PORTFOLIO_NAV_ITEM, 'employees');
		expect(PROJECTS_PORTFOLIO_NAV_ITEM).toMatchObject({
			id: PROJECTS_PORTFOLIO_NAV_ID,
			link: '/pages/projects-portfolio'
		});
		expect((pl as { PROJECTS: { MENU: string } }).PROJECTS.MENU).toBe('Projekty');
		expect((en as { PROJECTS: { MENU: string } }).PROJECTS.MENU).toBe('Projects');
	});

	it('shows nothing and listens to no key until the API serves the task views', () => {
		const available$ = new Subject<boolean>();
		const { injector, nav, registry } = injectorWith(available$);
		registerTaskViewsEntryPoints(injector);
		available$.next(false);
		expect(nav.addNavMenuItems).not.toHaveBeenCalled();
		expect(registry.mount).not.toHaveBeenCalled();
	});

	it('adds the entries and mounts the shortcuts once served, and hides and unmounts them when that ends', () => {
		const available$ = new Subject<boolean>();
		const { injector, nav, registry, removeAll } = injectorWith(available$);
		registerTaskViewsEntryPoints(injector);
		available$.next(true);
		expect(nav.addNavMenuItems).toHaveBeenCalledWith(
			[
				expect.objectContaining({ id: TASK_VIEWS_NAV_ID }),
				expect.objectContaining({ id: TASK_PLAN_NAV_ID }),
				expect.objectContaining({ id: TASK_MY_NAV_ID }),
				expect.objectContaining({ id: TASK_SPRINT_NAV_ID }),
				expect.objectContaining({ id: TASK_GANTT_NAV_ID })
			],
			TASK_VIEWS_NAV_SECTION_ID
		);
		expect(nav.addNavMenuItems).toHaveBeenCalledWith(
			[expect.objectContaining({ id: KEYBOARD_SETTINGS_NAV_ID })],
			SETTINGS_NAV_SECTION_ID
		);
		const [[[item]]] = nav.addNavMenuItems.mock.calls as unknown as [[[{ data: { hide: () => boolean } }]]];
		expect(item.data.hide()).toBe(false);
		expect(registry.mount).toHaveBeenCalledTimes(1);
		expect(registry.registerAll).toHaveBeenCalledTimes(1);

		available$.next(false);
		expect(item.data.hide()).toBe(true);
		expect(removeAll).toHaveBeenCalled();
		expect(registry.unmount).toHaveBeenCalledTimes(1);
	});

	it('registers a handler for every global command', () => {
		const available$ = new Subject<boolean>();
		const { injector, registry, router } = injectorWith(available$);
		registerTaskViewsEntryPoints(injector);
		available$.next(true);
		const handlers = (registry.registerAll.mock.calls as unknown as [[Record<string, () => void>]])[0][0];
		const globals = SHORTCUT_COMMANDS.filter((command) => command.context === 'global').map(
			(command) => command.id
		);
		expect(Object.keys(handlers).sort()).toEqual([...globals].sort());
		handlers['goMine']();
		expect(router.navigateByUrl).toHaveBeenCalledWith(GO_TO_LINKS['goMine']);
	});

	it('[GARD] has every English text in Polish too', () => {
		const missing: string[] = [];
		const walk = (a: Record<string, unknown>, b: Record<string, unknown> | undefined, path: string) => {
			for (const [key, value] of Object.entries(a)) {
				const other = b?.[key];
				if (value && typeof value === 'object') walk(value as never, other as never, `${path}${key}.`);
				else if (typeof other !== 'string' || !other) missing.push(`${path}${key}`);
			}
		};
		walk(en as never, pl as never, '');
		expect(missing).toEqual([]);
	});

	it('names every command and context in English', () => {
		const commands = (en as { SHORTCUTS: { COMMANDS: Record<string, string> } }).SHORTCUTS.COMMANDS;
		for (const command of SHORTCUT_COMMANDS) expect(commands[command.id]).toBeTruthy();
	});
});

// `@gauzy/ui-core/core` is replaced at the module boundary: its barrel boots the app's whole service graph, and this
// suite needs only the classes as injection tokens.
jest.mock('@gauzy/ui-core/core', () => ({
	Store: class Store {},
	ToastrService: class ToastrService {},
	PermissionsService: class PermissionsService {},
	UsersService: class UsersService {}
}));

import { Component } from '@angular/core';
import { HttpTestingController } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Route, Router, Routes } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { PermissionsEnum } from '@gauzy/contracts';
import { PermissionsService, Store, UsersService } from '@gauzy/ui-core/core';
import { AdminConsolePermission } from '../admin-console-ui.constants';
import { ADMIN_CONSOLE_ROUTE } from '../admin-console-ui.plugin';
import { ADMIN_CONSOLE_ROUTES } from '../admin-console-ui.routes';

@Component({ template: 'page' })
class PageStubComponent {}

const CONSOLE = '/pages/settings/administration';

/** The routes as the plugin registers them, guards and data included, with a stand-in for each page. */
function consoleRoutes(): Routes {
	const { canActivate, data } = ADMIN_CONSOLE_ROUTE as Pick<Route, 'canActivate' | 'data'>;
	const pages = (ADMIN_CONSOLE_ROUTES[0].children ?? []).map((page) => ({
		path: page.path,
		pathMatch: page.pathMatch,
		canActivate: page.canActivate,
		data: page.data,
		component: PageStubComponent
	}));
	return [
		{ path: 'pages/settings', pathMatch: 'full', component: PageStubComponent },
		{ path: CONSOLE.slice(1), canActivate, data, children: pages }
	];
}

interface IFeatureRow {
	feature: { code: string };
	isEnabled: boolean;
	organizationId?: string;
}

const ON: IFeatureRow = { feature: { code: 'FEATURE_ADMIN_CONSOLE' }, isEnabled: true };
const OFF: IFeatureRow = { ...ON, isEnabled: false };

describe('The guards of the console', () => {
	interface IPerson {
		/** The permissions of the role; `null` while the app has not loaded them. */
		loaded: PermissionsEnum[] | null;
		/** What a load answers. */
		onLoad?: PermissionsEnum[];
		/** The features of the tenant; `null` while the app has not loaded them. */
		features?: IFeatureRow[] | null;
		/** Reads the signed-in user, with the features of the tenant. */
		getMe?: () => Promise<{ lastOrganizationId?: string; tenant?: { featureOrganizations: IFeatureRow[] } }>;
		/** The organization this browser had last. */
		organizationId?: string;
		/** The organization the person changes to while the user is being read. */
		changesTo?: string;
		/** The header has not loaded the organization of the person yet. */
		isBeforeHeader?: boolean;
	}

	/** Opens an address as a person, and says where that led. */
	async function open(url: string, person: IPerson) {
		const { loaded, onLoad = [], features = [ON], getMe, isBeforeHeader = features === null } = person;
		const store = {
			organizationId: person.organizationId ?? null,
			featureTenant: features ?? [],
			featureOrganizations: [] as IFeatureRow[],
			selectedOrganization: (isBeforeHeader ? undefined : { featureOrganizations: [] }) as
				{ id?: string; featureOrganizations: IFeatureRow[] } | undefined,
			userRolePermissions: (loaded ?? []).map((permission) => ({ permission, enabled: true })),
			hasAnyPermission: (...asked: PermissionsEnum[]) =>
				store.userRolePermissions.some((row) => asked.includes(row.permission) && row.enabled),
			// As the store of the app: the organization's own row counts before the one of the tenant.
			hasFeatureEnabled: (code: string) =>
				!![...store.featureOrganizations, ...store.featureTenant].find((row) => row.feature.code === code)
					?.isEnabled
		};
		const loadPermissions = jest.fn(async () => {
			store.userRolePermissions = onLoad.map((permission) => ({ permission, enabled: true }));
		});
		const usersService = {
			getMe: jest.fn(async (..._asked: unknown[]) => {
				if (person.changesTo) store.selectedOrganization = { id: person.changesTo, featureOrganizations: [] };
				return getMe ? getMe() : {};
			})
		};
		TestBed.configureTestingModule({
			providers: [
				provideRouter(consoleRoutes()),
				{ provide: Store, useValue: store },
				{ provide: PermissionsService, useValue: { loadPermissions } },
				{ provide: UsersService, useValue: usersService }
			]
		});
		await RouterTestingHarness.create(url);
		// `GET /auth/permissions` refuses a permission that is not in `PermissionsEnum`, so it may not be asked.
		TestBed.inject(HttpTestingController).verify();
		return { led: TestBed.inject(Router).url, loadPermissions, getMe: usersService.getMe };
	}

	const PAGES = ['jobs', 'jobs/mail', 'workers', 'queues', 'dead-letters'];

	it('ask for permissions the enumeration does not have, which the guard of the app cannot answer for', () => {
		const known = Object.values(PermissionsEnum) as string[];
		expect(Object.values(AdminConsolePermission).filter((permission) => known.includes(permission))).toEqual([]);
	});

	it.each(Object.values(AdminConsolePermission))('open the console with %s', async (permission) => {
		const { led, loadPermissions, getMe } = await open(CONSOLE, { loaded: [permission] });
		expect(led).toBe(CONSOLE);
		expect(loadPermissions).not.toHaveBeenCalled();
		expect(getMe).not.toHaveBeenCalled();
	});

	it.each(PAGES)('open %s to a person with its permission', async (page) => {
		const loaded = Object.values(AdminConsolePermission);
		await expect(open(`${CONSOLE}/${page}`, { loaded })).resolves.toMatchObject({ led: `${CONSOLE}/${page}` });
	});

	it.each(PAGES)('lead from %s to the home of the console without it', async (page) => {
		const loaded = [AdminConsolePermission.VIEW];
		await expect(open(`${CONSOLE}/${page}`, { loaded })).resolves.toMatchObject({ led: CONSOLE });
	});

	it('keep the failed jobs from a person who may only view the jobs', async () => {
		const loaded = [AdminConsolePermission.JOBS_VIEW];
		await expect(open(`${CONSOLE}/dead-letters`, { loaded })).resolves.toMatchObject({ led: CONSOLE });
	});

	it('lead to the settings without any permission of the console', async () => {
		const loaded = [PermissionsEnum.ORG_USERS_VIEW];
		await expect(open(`${CONSOLE}/jobs`, { loaded })).resolves.toMatchObject({ led: '/pages/settings' });
	});

	it('load the permissions first when the page is opened by its address', async () => {
		const onLoad = [AdminConsolePermission.JOBS_VIEW];
		const { led, loadPermissions } = await open(`${CONSOLE}/jobs`, { loaded: null, onLoad });
		expect(led).toBe(`${CONSOLE}/jobs`);
		expect(loadPermissions).toHaveBeenCalledTimes(1);
	});

	it('lead to the settings when the permissions could not be loaded', async () => {
		await expect(open(CONSOLE, { loaded: null })).resolves.toMatchObject({ led: '/pages/settings' });
	});

	it('lead to the settings while the feature is off, whatever the permissions', async () => {
		const loaded = Object.values(AdminConsolePermission);
		await expect(open(`${CONSOLE}/jobs`, { loaded, features: [OFF] })).resolves.toMatchObject({
			led: '/pages/settings'
		});
	});

	describe('for a link followed right after signing in, before the app has the features', () => {
		const loaded = Object.values(AdminConsolePermission);
		const url = `${CONSOLE}/jobs/mail`;
		const me = (...featureOrganizations: IFeatureRow[]) => ({
			loaded,
			features: null,
			getMe: async () => ({ lastOrganizationId: 'organization-1', tenant: { featureOrganizations } })
		});

		it('read them, and open the page of the link where the feature is on', async () => {
			const { led, getMe } = await open(url, me(ON));
			expect(led).toBe(url);
			expect(getMe).toHaveBeenCalledWith(expect.arrayContaining(['tenant.featureOrganizations.feature']), true);
		});

		it.each([
			['is off', me(OFF)],
			['is on for another organization only', me(OFF, { ...ON, organizationId: 'organization-2' })],
			['is off for the organization of the person', me(ON, { ...OFF, organizationId: 'organization-1' })],
			['is not known', me()],
			['could not be read', { ...me(), getMe: () => Promise.reject(new Error('offline')) }]
		])('lead to the settings where the feature %s', async (_name, person) => {
			await expect(open(url, person)).resolves.toMatchObject({ led: '/pages/settings' });
		});

		it('go by the organization of the person when the page is reloaded, before the header has it', async () => {
			const own = me(OFF, { ...ON, organizationId: 'organization-1' });
			await expect(open(url, { ...own, features: [OFF], isBeforeHeader: true })).resolves.toMatchObject({
				led: url
			});
		});

		it('go by the organization of this browser, not by one the person chose in another', async () => {
			const own = me({ ...ON, organizationId: 'organization-2' }, { ...OFF, organizationId: 'organization-1' });
			await expect(open(url, { ...own, organizationId: 'organization-2' })).resolves.toMatchObject({ led: url });
			TestBed.resetTestingModule();
			await expect(open(url, { ...own, organizationId: 'organization-1' })).resolves.toMatchObject({
				led: '/pages/settings'
			});
		});

		it('go by the organization the person changes to while they are read', async () => {
			const rows = [
				{ ...ON, organizationId: 'organization-1' },
				{ ...OFF, organizationId: 'organization-2' }
			];
			const person = { ...me(...rows), organizationId: 'organization-1' };
			await expect(open(url, { ...person, changesTo: 'organization-2' })).resolves.toMatchObject({
				led: '/pages/settings'
			});
		});

		it('go by what the app has when the reload cannot read more', async () => {
			const getMe = () => Promise.reject(new Error('offline'));
			const person = { loaded, features: [ON], isBeforeHeader: true, getMe };
			await expect(open(url, person)).resolves.toMatchObject({ led: url });
		});
	});
});

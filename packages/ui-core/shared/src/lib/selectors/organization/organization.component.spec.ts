import { TestBed } from '@angular/core/testing';
import { BehaviorSubject, of, Subject } from 'rxjs';
import { AuthService, OrganizationContextService, Store, ToastrService } from '@gauzy/ui-core/core';
import { OrganizationSelectorComponent } from './organization.component';

describe('Initial organization context', () => {
	const user = { id: 'member', tenantId: 'tenant' };
	const first = { id: 'a', tenantId: user.tenantId };
	const preferred = { id: 'b', tenantId: user.tenantId, isDefault: true };
	const memberships = { items: [{ organization: first }, { organization: preferred }] };
	let component: OrganizationSelectorComponent;
	let store: Record<string, any>;
	let getAll: jest.Mock;
	let switchOrganization: jest.Mock;
	let navigate: jest.Mock;

	beforeEach(() => {
		store = {
			user,
			userId: user.id,
			tenantId: user.tenantId,
			token: 'initial',
			userRolePermissions$: of([]),
			selectedOrganization$: of(null),
			hasPermission: () => false
		};
		const route = { queryParams: new BehaviorSubject({}) };
		navigate = jest.fn(async (query) => route.queryParams.next(query));
		getAll = jest.fn().mockResolvedValue(memberships);
		switchOrganization = jest
			.fn()
			.mockImplementation((id) => of({ token: 'applied', user: { ...user, lastOrganizationId: id } }));
		const toast = { danger: jest.fn() };
		TestBed.configureTestingModule({
			providers: [
				OrganizationContextService,
				{ provide: Store, useValue: store },
				{ provide: AuthService, useValue: { switchOrganization } },
				{ provide: ToastrService, useValue: toast }
			]
		});
		component = new OrganizationSelectorComponent(
			null,
			toast as never,
			store as never,
			{ getAll } as never,
			null,
			route as never,
			{ updateQueryParams: navigate } as never,
			TestBed.inject(OrganizationContextService)
		);
	});

	afterEach(() => component.ngOnDestroy());

	it('selects a membership through the backend once for a member without an employee', async () => {
		await component.ngOnInit();
		expect(switchOrganization).toHaveBeenCalledTimes(1);
		expect(switchOrganization).toHaveBeenCalledWith(preferred.id);
		expect(store).toMatchObject({
			organizationId: preferred.id,
			selectedOrganization: preferred,
			token: 'applied'
		});
		expect(navigate).toHaveBeenCalledTimes(1);
		expect(navigate).toHaveBeenCalledWith({ organizationId: preferred.id });
	});

	it('uses the first membership if there is no default', async () => {
		getAll.mockResolvedValue({ items: [{ organization: first }] });
		await component.ngOnInit();
		expect(switchOrganization).toHaveBeenCalledWith(first.id);
		expect(store['organizationId']).toBe(first.id);
	});

	it('honors a startup deep link instead of rewriting it to the persisted organization', async () => {
		store['organizationId'] = first.id;
		await navigate({ organizationId: preferred.id });
		navigate.mockClear();
		await component.ngOnInit();
		expect(switchOrganization).toHaveBeenCalledTimes(1);
		expect(switchOrganization).toHaveBeenCalledWith(preferred.id);
		expect(store['organizationId']).toBe(preferred.id);
		expect(store['selectedOrganization']).toBe(preferred);
		expect(navigate).not.toHaveBeenCalled();
	});

	it('does not retry or report a refused startup deep link as the active choice', async () => {
		store['organizationId'] = first.id;
		await navigate({ organizationId: preferred.id });
		navigate.mockClear();
		switchOrganization.mockReturnValueOnce(of(null));
		await component.ngOnInit();
		await navigate({ organizationId: preferred.id, page: 2 });
		expect(switchOrganization).toHaveBeenCalledTimes(1);
		expect(store['selectedOrganization']).toBe(first);
		expect(store['organizationId']).toBe(first.id);
		expect(navigate).toHaveBeenCalledTimes(1);
		await navigate({ organizationId: first.id });
		await navigate({ organizationId: preferred.id });
		await Promise.resolve();
		expect(switchOrganization).toHaveBeenCalledTimes(2);
		expect(store['organizationId']).toBe(preferred.id);
	});

	it('switches directly to the linked membership when there is no persisted organization', async () => {
		await navigate({ organizationId: first.id });
		navigate.mockClear();
		await component.ngOnInit();
		expect(switchOrganization).toHaveBeenCalledTimes(1);
		expect(switchOrganization).toHaveBeenCalledWith(first.id);
		expect(store['organizationId']).toBe(first.id);
		expect(navigate).not.toHaveBeenCalled();
	});

	it('keeps memberships and route changes after a same-login token refresh', async () => {
		store['loginGeneration'] = 1;
		store['organizationId'] = first.id;
		getAll.mockImplementation(async () => {
			store['token'] = 'refreshed';
			return memberships;
		});
		await component.ngOnInit();
		expect(component.organizations).toEqual([first, preferred]);
		expect(store['selectedOrganization']).toBe(first);
		await navigate({ organizationId: preferred.id });
		await Promise.resolve();
		expect(switchOrganization).toHaveBeenCalledTimes(1);
		expect(store['organizationId']).toBe(preferred.id);
	});

	it('observes a newer route only after the pending startup choice finishes', async () => {
		store['organizationId'] = first.id;
		const pending = new Subject<unknown>();
		switchOrganization.mockReturnValueOnce(pending);
		await navigate({ organizationId: preferred.id });
		const loading = component.ngOnInit();
		await Promise.resolve();
		await Promise.resolve();
		await navigate({ organizationId: first.id });
		expect(switchOrganization).toHaveBeenCalledTimes(1);
		pending.next({ token: 'switched', user: { ...user, lastOrganizationId: preferred.id } });
		await loading;
		await Promise.resolve();
		expect(switchOrganization.mock.calls.map(([id]) => id)).toEqual([preferred.id, first.id]);
		expect(store['organizationId']).toBe(first.id);
		expect(store['selectedOrganization']).toBe(first);
	});

	it('ignores a startup deep link outside the authorized membership list', async () => {
		store['organizationId'] = first.id;
		await navigate({ organizationId: 'foreign' });
		navigate.mockClear();
		await component.ngOnInit();
		expect(switchOrganization).not.toHaveBeenCalled();
		expect(navigate).toHaveBeenCalledWith({ organizationId: first.id });
		expect(store['selectedOrganization']).toBe(first);
	});

	it('uses an authorized startup link after the persisted membership has ended', async () => {
		store['organizationId'] = 'former';
		store['selectedOrganization'] = { id: 'former', tenantId: user.tenantId };
		await navigate({ organizationId: first.id });
		navigate.mockClear();
		await component.ngOnInit();
		expect(switchOrganization).toHaveBeenCalledTimes(1);
		expect(switchOrganization).toHaveBeenCalledWith(first.id);
		expect(store['organizationId']).toBe(first.id);
		expect(store['selectedOrganization']).toBe(first);
		expect(navigate).not.toHaveBeenCalled();
	});

	it('selects the default membership after the persisted one has ended', async () => {
		store['organizationId'] = 'former';
		store['selectedOrganization'] = { id: 'former', tenantId: user.tenantId };
		await navigate({ organizationId: 'former' });
		navigate.mockClear();
		await component.ngOnInit();
		expect(switchOrganization).toHaveBeenCalledTimes(1);
		expect(switchOrganization).toHaveBeenCalledWith(preferred.id);
		expect(store['organizationId']).toBe(preferred.id);
		expect(store['selectedOrganization']).toBe(preferred);
		expect(navigate).toHaveBeenCalledWith({ organizationId: preferred.id });
	});

	it('restores the displayed selection after a refused manual choice', async () => {
		store['organizationId'] = first.id;
		await component.ngOnInit();
		switchOrganization.mockReturnValueOnce(of(null));
		navigate.mockClear();
		// The two-way dropdown binding changes the displayed value before its change event.
		component.selectedOrganization = preferred as never;
		await component.selectOrganization(preferred as never);
		expect(component.selectedOrganization).toBe(first);
		expect(store['selectedOrganization']).toBe(first);
		expect(navigate).not.toHaveBeenCalled();
	});

	it('honors a newer route while the initial default switch is pending', async () => {
		const pending = new Subject<unknown>();
		switchOrganization.mockReturnValueOnce(pending);
		const loading = component.ngOnInit();
		await Promise.resolve();
		await Promise.resolve();
		await navigate({ organizationId: first.id });
		expect(switchOrganization).toHaveBeenCalledTimes(1);
		pending.next({ token: 'switched', user: { ...user, lastOrganizationId: preferred.id } });
		await loading;
		await Promise.resolve();
		expect(switchOrganization.mock.calls.map(([id]) => id)).toEqual([preferred.id, first.id]);
		expect(store['organizationId']).toBe(first.id);
		expect(navigate.mock.calls).toEqual([[{ organizationId: first.id }]]);
	});

	it('does not follow a pending route into a new login or apply the late default', async () => {
		store['loginGeneration'] = 1;
		const pending = new Subject<unknown>();
		switchOrganization.mockReturnValueOnce(pending);
		const loading = component.ngOnInit();
		await Promise.resolve();
		await Promise.resolve();
		await navigate({ organizationId: first.id });
		store['loginGeneration']++;
		store['token'] = 'new login';
		pending.next({ token: 'old', user: { ...user, lastOrganizationId: preferred.id } });
		await loading;
		await navigate({ organizationId: preferred.id });
		expect(switchOrganization).toHaveBeenCalledTimes(1);
		expect(store['token']).toBe('new login');
		expect(store['organizationId']).toBeUndefined();
	});

	it('keeps only the latest route during a delayed manual switch', async () => {
		store['organizationId'] = first.id;
		await component.ngOnInit();
		const pending = new Subject<unknown>();
		switchOrganization.mockReturnValueOnce(pending);
		const switching = component.selectOrganization(preferred as never);
		await navigate({ organizationId: 'foreign' });
		await navigate({ organizationId: first.id });
		expect(switchOrganization).toHaveBeenCalledTimes(1);
		pending.next({ token: 'switched', user: { ...user, lastOrganizationId: preferred.id } });
		await switching;
		await Promise.resolve();
		expect(switchOrganization.mock.calls.map(([id]) => id)).toEqual([preferred.id, first.id]);
		expect(store['organizationId']).toBe(first.id);
		expect(navigate).not.toHaveBeenCalledWith({ organizationId: preferred.id });
	});

	it('uses the latest authorized route after a refused default without retrying that default', async () => {
		const pending = new Subject<unknown>();
		switchOrganization.mockReturnValueOnce(pending);
		const loading = component.ngOnInit();
		await Promise.resolve();
		await navigate({ organizationId: first.id });
		expect(switchOrganization).toHaveBeenCalledTimes(1);
		pending.next(null);
		await loading;
		await Promise.resolve();
		expect(switchOrganization.mock.calls.map(([id]) => id)).toEqual([preferred.id, first.id]);
		expect(store['organizationId']).toBe(first.id);
		expect(navigate.mock.calls).toEqual([[{ organizationId: first.id }]]);
	});

	it('drops a queued route when a newer navigation removes its organization', async () => {
		const pending = new Subject<unknown>();
		switchOrganization.mockReturnValueOnce(pending);
		const loading = component.ngOnInit();
		await Promise.resolve();
		await navigate({ organizationId: first.id });
		await navigate({ page: 2 });
		pending.next({ token: 'switched', user: { ...user, lastOrganizationId: preferred.id } });
		await loading;
		expect(switchOrganization).toHaveBeenCalledTimes(1);
		expect(store['organizationId']).toBe(preferred.id);
		expect(navigate).toHaveBeenCalledTimes(2);
	});

	it('restores a known persisted choice without minting another session', async () => {
		store['organizationId'] = first.id;
		await component.ngOnInit();
		expect(store['selectedOrganization']).toBe(first);
		expect(switchOrganization).not.toHaveBeenCalled();
	});

	it('preserves an incomplete switch until an explicit selection', async () => {
		store['selectedOrganization'] = first;
		await component.ngOnInit();
		expect(switchOrganization).not.toHaveBeenCalled();
		expect(navigate).not.toHaveBeenCalled();
		await component.selectOrganization(first as never);
		expect(switchOrganization).toHaveBeenCalledTimes(1);
		expect(store['organizationId']).toBe(first.id);
	});

	it('does not navigate or retry when the backend refuses the initial choice', async () => {
		switchOrganization.mockReturnValue(of(null));
		await component.ngOnInit();
		expect(switchOrganization).toHaveBeenCalledTimes(1);
		expect(navigate).not.toHaveBeenCalled();
		expect(store['selectedOrganization']).toBeUndefined();
		expect(store['organizationId']).toBeUndefined();
	});

	it('keeps the membership list while saving preferences for the same login', async () => {
		getAll.mockImplementation(async () => {
			store['user'] = { ...user, uiPreferences: { aiChat: {} } };
			return memberships;
		});
		await component.ngOnInit();
		expect(component.organizations).toEqual([first, preferred]);
		expect(switchOrganization).toHaveBeenCalledTimes(1);
		expect(store['organizationId']).toBe(preferred.id);
	});

	it('keeps later route changes after refusal without replaying the initial route', async () => {
		await navigate({ organizationId: preferred.id });
		navigate.mockClear();
		switchOrganization.mockReturnValueOnce(of(null));
		await component.ngOnInit();
		expect(switchOrganization).toHaveBeenCalledTimes(1);
		expect(navigate).not.toHaveBeenCalled();
		expect(store['organizationId']).toBeUndefined();
		await navigate({ organizationId: preferred.id, page: 2 });
		expect(switchOrganization).toHaveBeenCalledTimes(1);

		await component.selectOrganization(first as never);
		expect(store['organizationId']).toBe(first.id);
		await navigate({ organizationId: preferred.id });
		await Promise.resolve();
		expect(store['organizationId']).toBe(preferred.id);
		expect(switchOrganization.mock.calls.map(([id]) => id)).toEqual([preferred.id, first.id, preferred.id]);
	});

	it('ignores later routes after signing out and back in as the same member', async () => {
		store['loginGeneration'] = 1;
		await component.ngOnInit();
		store['loginGeneration'] = 2;
		await navigate({ organizationId: first.id });
		expect(switchOrganization).toHaveBeenCalledTimes(1);
	});

	it('ignores a stale login', async () => {
		store['userId'] = 'another';
		await component.ngOnInit();
		expect(getAll).not.toHaveBeenCalled();
		expect(switchOrganization).not.toHaveBeenCalled();
	});

	it('ignores a query from the previous membership list after a new login', async () => {
		await component.ngOnInit();
		store['userId'] = 'another';
		store['user'] = { ...user, id: 'another' };
		store['token'] = 'new session';
		await navigate({ organizationId: first.id });
		expect(switchOrganization).toHaveBeenCalledTimes(1);
	});

	it('ignores a membership list that arrived after a session change', async () => {
		store['loginGeneration'] = 1;
		getAll.mockImplementation(async () => {
			store['loginGeneration']++;
			store['token'] = 'new session';
			return memberships;
		});
		await component.ngOnInit();
		expect(component.organizations).toEqual([]);
		expect(switchOrganization).not.toHaveBeenCalled();
		expect(navigate).not.toHaveBeenCalled();
	});
});

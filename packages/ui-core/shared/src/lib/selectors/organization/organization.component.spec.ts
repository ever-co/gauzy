import { TestBed } from '@angular/core/testing';
import { BehaviorSubject, of } from 'rxjs';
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
		getAll.mockImplementation(async () => {
			store['token'] = 'new session';
			return memberships;
		});
		await component.ngOnInit();
		expect(component.organizations).toEqual([]);
		expect(switchOrganization).not.toHaveBeenCalled();
		expect(navigate).not.toHaveBeenCalled();
	});
});

import { TestBed } from '@angular/core/testing';
import { of, Subject, throwError } from 'rxjs';
import { IOrganization } from '@gauzy/contracts';
import { Store } from '../store/store.service';
import { AuthService } from '../auth/auth.service';
import { ToastrService } from '../notification/toastr.service';
import { OrganizationContextService } from './organization-context.service';

/**
 * The failure toasts of an organization switch are translation keys (so they follow the user's language) and carry
 * no hard-coded title: the toast service supplies the translated default one.
 */
describe('OrganizationContextService', () => {
	let service: OrganizationContextService;
	let store: Record<string, any>;
	let authService: { switchOrganization: jest.Mock };
	let toastr: { danger: jest.Mock };

	const target = { id: 'org-2', name: 'Second' } as IOrganization;

	beforeEach(() => {
		store = { selectedOrganization: { id: 'org-1' }, organizationId: 'org-1' };
		authService = { switchOrganization: jest.fn() };
		toastr = { danger: jest.fn() };
		jest.spyOn(console, 'error').mockImplementation(() => undefined);
		jest.spyOn(console, 'info').mockImplementation(() => undefined);

		TestBed.configureTestingModule({
			providers: [
				OrganizationContextService,
				{ provide: Store, useValue: store },
				{ provide: AuthService, useValue: authService },
				{ provide: ToastrService, useValue: toastr }
			]
		});
		service = TestBed.inject(OrganizationContextService);
	});

	afterEach(() => jest.restoreAllMocks());

	it('applies the new tokens and organization on success without a toast', async () => {
		authService.switchOrganization.mockReturnValue(of({ token: 't', refresh_token: 'r', user: { id: 'u' } }));

		await expect(service.switchOrganization(target)).resolves.toBe(true);
		expect(store['token']).toBe('t');
		expect(store['selectedOrganization']).toBe(target);
		expect(toastr.danger).not.toHaveBeenCalled();
	});

	it('reports an empty answer with a translation key', async () => {
		authService.switchOrganization.mockReturnValue(of(null));

		await expect(service.switchOrganization(target)).resolves.toBe(false);
		expect(toastr.danger).toHaveBeenCalledWith('WORKSPACES.SWITCH.ORGANIZATION_FAILED');
	});

	it('reports an answer without a token with a translation key and keeps the current organization', async () => {
		authService.switchOrganization.mockReturnValue(of({ user: { id: 'u' } }));

		await expect(service.switchOrganization(target)).resolves.toBe(false);
		expect(toastr.danger).toHaveBeenCalledWith('WORKSPACES.SWITCH.ORGANIZATION_APPLY_FAILED');
		expect(store['selectedOrganization']).toEqual({ id: 'org-1' });
	});

	it('reports a failed request with a translation key', async () => {
		authService.switchOrganization.mockReturnValue(throwError(() => new Error('boom')));

		await expect(service.switchOrganization(target)).resolves.toBe(false);
		expect(toastr.danger).toHaveBeenCalledWith('WORKSPACES.SWITCH.ORGANIZATION_FAILED_TRY_AGAIN');
	});

	it('accepts a delayed switch after the same user saves preferences', async () => {
		const user = { id: 'u', tenantId: 'tenant', lastOrganizationId: 'org-1' };
		Object.assign(store, { user, userId: user.id, tenantId: user.tenantId, token: 'old' });
		const pending = new Subject<unknown>();
		authService.switchOrganization.mockReturnValue(pending);
		const switching = service.switchOrganization(target);
		store['user'] = { ...user, uiPreferences: { aiChat: {} } };
		pending.next({ token: 'new', user: { ...user, lastOrganizationId: target.id } });
		expect(await switching).toBe(true);
		expect(store['organizationId']).toBe(target.id);
	});

	it.each([{ id: 'another' }, { tenantId: 'another' }, { lastOrganizationId: 'another' }])(
		'discards a delayed switch when the user identity changes (%#)',
		async (change) => {
			const user = { id: 'u', tenantId: 'tenant', lastOrganizationId: 'org-1' };
			Object.assign(store, { user, userId: user.id, tenantId: user.tenantId, token: 'old' });
			const pending = new Subject<unknown>();
			authService.switchOrganization.mockReturnValue(pending);
			const switching = service.switchOrganization(target);
			store['user'] = { ...user, ...change };
			pending.next({ token: 'new', user: { ...user, lastOrganizationId: target.id } });
			expect(await switching).toBe(false);
			expect(store['organizationId']).toBe('org-1');
			expect(store['token']).toBe('old');
		}
	);

	it('keeps an authorized pending switch across a same-login access token refresh', async () => {
		const user = { id: 'u', tenantId: 'tenant', lastOrganizationId: 'org-1' };
		Object.assign(store, { user, userId: user.id, tenantId: user.tenantId, token: 'old', loginGeneration: 1 });
		const pending = new Subject<unknown>();
		authService.switchOrganization.mockReturnValue(pending);
		const switching = service.switchOrganization(target);
		store['token'] = 'refreshed';
		expect(await service.switchOrganization(target)).toBe(false);
		pending.next({ token: 'switched', user: { ...user, lastOrganizationId: target.id } });
		expect(await switching).toBe(true);
		expect(authService.switchOrganization).toHaveBeenCalledTimes(1);
		expect(store['token']).toBe('switched');
		expect(store['organizationId']).toBe(target.id);
	});

	it('rejects a pending switch after logout and re-login with the same member', async () => {
		const user = { id: 'u', tenantId: 'tenant', lastOrganizationId: 'org-1' };
		Object.assign(store, { user, userId: user.id, tenantId: user.tenantId, token: 'old', loginGeneration: 1 });
		const pending = new Subject<unknown>();
		authService.switchOrganization.mockReturnValue(pending);
		const switching = service.switchOrganization(target);
		store['loginGeneration']++;
		store['token'] = 'another login';
		pending.next({ token: 'stale', user: { ...user, lastOrganizationId: target.id } });
		expect(await switching).toBe(false);
		expect(store['token']).toBe('another login');
		expect(store['organizationId']).toBe('org-1');
	});

	it('lets the next login switch while an older response is pending and retains the new lock', async () => {
		const user = { id: 'u', tenantId: 'tenant', lastOrganizationId: 'org-1' };
		Object.assign(store, { user, userId: user.id, tenantId: user.tenantId, token: 'first', loginGeneration: 1 });
		const oldRequest = new Subject<unknown>();
		const newRequest = new Subject<unknown>();
		authService.switchOrganization.mockReturnValueOnce(oldRequest).mockReturnValueOnce(newRequest);
		const older = service.switchOrganization(target);
		store['loginGeneration']++;
		store['token'] = 'second';
		const newer = service.switchOrganization(target);
		expect(authService.switchOrganization).toHaveBeenCalledTimes(2);
		oldRequest.next({ token: 'late', user: { ...user, lastOrganizationId: target.id } });
		expect(await older).toBe(false);
		expect(store['token']).toBe('second');
		expect(await service.switchOrganization(target)).toBe(false);
		expect(authService.switchOrganization).toHaveBeenCalledTimes(2);
		newRequest.next({ token: 'switched', user: { ...user, lastOrganizationId: target.id } });
		expect(await newer).toBe(true);
		expect(store['token']).toBe('switched');
	});

	it('rejects a delayed switch after a new login with the same identifiers', async () => {
		const user = { id: 'u', tenantId: 'tenant', lastOrganizationId: 'org-1' };
		Object.assign(store, { user, userId: user.id, tenantId: user.tenantId, token: 'same', loginGeneration: 1 });
		const current = service.captureContext();
		store['user'] = { ...user };
		expect(current()).toBe(true);
		store['loginGeneration'] = 2;
		expect(current()).toBe(false);
	});

	it('discards a late response and allows a later explicit retry', async () => {
		const pending = new Subject<unknown>();
		authService.switchOrganization.mockReturnValue(pending);
		const switching = service.switchOrganization(target);
		expect(await service.switchOrganization(target)).toBe(false);
		expect(authService.switchOrganization).toHaveBeenCalledTimes(1);
		store['token'] = 'replacement';
		pending.next({ token: 'stale', user: { id: 'u' } });
		expect(await switching).toBe(false);
		expect(store['token']).toBe('replacement');
		expect(store['organizationId']).toBe('org-1');
		authService.switchOrganization.mockReturnValue(of({ token: 'new', user: { id: 'u' } }));
		expect(await service.switchOrganization(target)).toBe(true);
		expect(store['organizationId']).toBe(target.id);
	});

	it.each([
		{ id: 'another', tenantId: 'tenant' },
		{ id: 'u', tenantId: 'foreign' },
		{ id: 'u', tenantId: 'tenant', lastOrganizationId: 'other' }
	])('refuses a response for a different identity or organization', async (user) => {
		store['userId'] = 'u';
		store['tenantId'] = 'tenant';
		authService.switchOrganization.mockReturnValue(of({ token: 'wrong', user }));
		expect(await service.switchOrganization(target)).toBe(false);
		expect(store['organizationId']).toBe('org-1');
		expect(store['token']).toBeUndefined();
	});

	it('does nothing when already on the organization', async () => {
		await expect(service.switchOrganization({ id: 'org-1' } as IOrganization)).resolves.toBe(true);
		expect(authService.switchOrganization).not.toHaveBeenCalled();
	});
});

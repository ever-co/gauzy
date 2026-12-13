import { BehaviorSubject, of } from 'rxjs';
import { TestBed } from '@angular/core/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { IOrganization, IOrganizationContact, PermissionsEnum } from '@gauzy/contracts';
import { ContactSelectorComponent } from './contact-selector.component';
import { ContactSelectComponent } from '../contact-select/contact-select.component';

/**
 * Reading the organization's contacts takes ORG_CONTACT_VIEW (`GET /organization-contact`, `/:id`,
 * `/employee/:employeeId`). The contact pickers of the project, invoice and time screens read that list, so a role
 * without the permission must get an empty picker, not a request the API refuses and an unhandled error.
 */
const ORGANIZATION = { id: 'org-1', tenantId: 'tenant-1' } as IOrganization;
const CONTACTS = [{ id: 'contact-1', name: 'Acme' }] as IOrganizationContact[];
const STALE = [{ id: 'contact-0', name: 'Shown before' }] as IOrganizationContact[];
const REFUSAL = new HttpErrorResponse({ status: 403, statusText: 'Forbidden' });

function storeGranting(...granted: PermissionsEnum[]) {
	return {
		user: { tenantId: 'tenant-1' },
		userRolePermissions$: of([]),
		selectedOrganization$: of(ORGANIZATION),
		hasPermission: jest.fn((permission: PermissionsEnum) => granted.includes(permission)),
		hasAnyPermission: jest.fn((...permissions: PermissionsEnum[]) => permissions.some((p) => granted.includes(p)))
	};
}

/** A store whose permissions arrive after the organization, as on a page loaded afresh. */
function storeWithLatePermissions() {
	const granted: PermissionsEnum[] = [];
	const permissions$ = new BehaviorSubject<unknown[]>([]);
	const store = { ...storeGranting(), userRolePermissions$: permissions$.asObservable() };
	store.hasPermission.mockImplementation((permission: PermissionsEnum) => granted.includes(permission));
	const grant = (permission: PermissionsEnum) => {
		granted.push(permission);
		permissions$.next([{ permission, enabled: true }]);
	};
	return { store, grant };
}

/** Lets the loads the subscriptions started finish. */
const settle = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

function contactService() {
	return {
		getAll: jest.fn().mockResolvedValue({ items: CONTACTS, total: CONTACTS.length }),
		getAllByEmployee: jest.fn().mockResolvedValue(CONTACTS),
		create: jest.fn()
	};
}

describe('ContactSelectorComponent (time screens, tasks) — reads the contacts only with ORG_CONTACT_VIEW', () => {
	beforeEach(() => jest.spyOn(console, 'log').mockImplementation(() => undefined));
	afterEach(() => jest.restoreAllMocks());

	function selector(store: ReturnType<typeof storeGranting>, service = contactService()) {
		const component = new ContactSelectorComponent(service as any, store as any, { success: jest.fn() } as any);
		component.organization = ORGANIZATION;
		component.contacts = [...STALE];
		return { component, service };
	}

	it('makes no request and shows no contacts without the permission', async () => {
		const { component, service } = selector(storeGranting(PermissionsEnum.ORG_PROJECT_VIEW));

		await component.getContacts();
		component.employeeId = 'employee-1';
		await component.getContacts();

		expect(service.getAll).not.toHaveBeenCalled();
		expect(service.getAllByEmployee).not.toHaveBeenCalled();
		expect(component.contacts).toEqual([]);
	});

	it('loads the organization’s contacts, or the employee’s, with the permission', async () => {
		const { component, service } = selector(storeGranting(PermissionsEnum.ORG_CONTACT_VIEW));

		await component.getContacts();
		expect(service.getAll).toHaveBeenCalledWith([], { organizationId: 'org-1', tenantId: 'tenant-1' });
		expect(component.contacts).toEqual(CONTACTS);

		component.employeeId = 'employee-1';
		await component.getContacts();
		expect(service.getAllByEmployee).toHaveBeenCalledWith('employee-1', {
			organizationId: 'org-1',
			tenantId: 'tenant-1'
		});
	});

	it('loads the contacts when the permissions arrive after the organization', async () => {
		const { store, grant } = storeWithLatePermissions();
		const { component, service } = selector(store);

		component.ngAfterViewInit();
		await settle();
		expect(service.getAll).not.toHaveBeenCalled();

		grant(PermissionsEnum.ORG_CONTACT_VIEW);
		await settle();
		expect(service.getAll).toHaveBeenCalledTimes(1);
		expect(component.contacts).toEqual(CONTACTS);
	});

	it('shows no contacts when the API refuses the read', async () => {
		const service = contactService();
		service.getAll.mockRejectedValue(REFUSAL);
		const { component } = selector(storeGranting(PermissionsEnum.ORG_CONTACT_VIEW), service);

		await expect(component.getContacts()).resolves.toBeUndefined();
		expect(component.contacts).toEqual([]);
	});
});

describe('ContactSelectComponent (invoices, payments, expenses, income) — reads the contacts only with ORG_CONTACT_VIEW', () => {
	beforeEach(() => jest.spyOn(console, 'log').mockImplementation(() => undefined));
	afterEach(() => jest.restoreAllMocks());

	function select(store: ReturnType<typeof storeGranting>, service = contactService()) {
		// `accessibleLabel` is a signal input, which is created in an injection context only.
		const component = TestBed.runInInjectionContext(
			() =>
				new ContactSelectComponent(
					{ instant: jest.fn((key: string) => key) } as any,
					store as any,
					{ success: jest.fn() } as any,
					{ handleError: jest.fn() } as any,
					service as any
				)
		);
		component.organization = ORGANIZATION;
		component.contacts = [...STALE];
		return { component, service };
	}

	it('makes no request and shows no contacts without the permission', async () => {
		const { component, service } = select(storeGranting(PermissionsEnum.INVOICES_VIEW));

		await component.getContacts();

		expect(service.getAll).not.toHaveBeenCalled();
		expect(component.contacts).toEqual([]);
	});

	it('loads the organization’s contacts with the permission', async () => {
		const { component, service } = select(storeGranting(PermissionsEnum.ORG_CONTACT_VIEW));

		await component.getContacts();

		expect(service.getAll).toHaveBeenCalledWith([], { organizationId: 'org-1', tenantId: 'tenant-1' });
		expect(component.contacts).toEqual(CONTACTS);
	});

	it('loads the contacts when the permissions arrive after the organization', async () => {
		const { store, grant } = storeWithLatePermissions();
		const { component, service } = select(store);

		component.ngOnInit();
		await settle(150);
		expect(service.getAll).not.toHaveBeenCalled();

		grant(PermissionsEnum.ORG_CONTACT_VIEW);
		// The picker waits 100 ms before it reads, so that a burst of changes makes one request.
		await settle(150);
		expect(service.getAll).toHaveBeenCalledTimes(1);
		expect(component.contacts).toEqual(CONTACTS);
	});

	it('shows no contacts, and does not fail, when the API refuses the read', async () => {
		const service = contactService();
		service.getAll.mockRejectedValue(REFUSAL);
		const { component } = select(storeGranting(PermissionsEnum.ORG_CONTACT_VIEW), service);

		await expect(component.getContacts()).resolves.toBeUndefined();
		expect(component.contacts).toEqual([]);
	});
	it('does not refill the picker with a read answered after the permission was withdrawn', async () => {
		const store = storeGranting(PermissionsEnum.ORG_CONTACT_VIEW);
		const service = contactService();
		service.getAll.mockImplementation(async () => {
			// The role is reloaded without the permission while the read is out.
			store.hasPermission.mockReturnValue(false);
			return { items: CONTACTS, total: CONTACTS.length };
		});
		const { component } = select(store, service);

		await component.getContacts();

		expect(service.getAll).toHaveBeenCalledTimes(1);
		expect(component.contacts).toEqual([]);
	});
});

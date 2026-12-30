import { TestBed } from '@angular/core/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { of } from 'rxjs';
import { IOrganization, IOrganizationContact, PermissionsEnum } from '@gauzy/contracts';
import { InviteMutationComponent } from '../invite/invite-mutation/invite-mutation.component';
import { ProjectMutationComponent } from '../project/project-mutation/project-mutation.component';

/**
 * The invitation and project dialogs read the organization's contacts, which takes ORG_CONTACT_VIEW. The role in the
 * page can be older than the role on the server: the permission withdrawn since, the API refuses the read. The dialogs
 * then show no contact they read, and the rest of what they load still loads.
 */
const ORGANIZATION = { id: 'org-1', tenantId: 'tenant-1' } as IOrganization;
const CONTACTS = [{ id: 'contact-1', name: 'Acme' }] as IOrganizationContact[];
const REFUSAL = new HttpErrorResponse({ status: 403, statusText: 'Forbidden' });
const OUTAGE = new HttpErrorResponse({ status: 500, statusText: 'Internal Server Error' });

function storeGranting(...granted: PermissionsEnum[]) {
	return {
		user: { tenantId: 'tenant-1' },
		userRolePermissions$: of([]),
		selectedOrganization$: of(ORGANIZATION),
		hasPermission: jest.fn((permission: PermissionsEnum) => granted.includes(permission))
	};
}

const listOf = (items: unknown[]) => jest.fn().mockResolvedValue({ items, total: items.length });

describe('InviteMutationComponent — a refused contact read leaves the list empty, and the rest still loads', () => {
	beforeEach(() => jest.spyOn(console, 'log').mockImplementation(() => undefined));
	afterEach(() => jest.restoreAllMocks());

	function dialog(contacts: { getAll: jest.Mock }) {
		const services = {
			projects: { getAll: listOf([{ id: 'project-1' }]) },
			departments: { getAll: listOf([{ id: 'department-1' }]) },
			teams: { getAll: listOf([{ id: 'team-1' }]) },
			toastr: { danger: jest.fn() }
		};
		const component = TestBed.runInInjectionContext(
			() =>
				new InviteMutationComponent(
					{ close: jest.fn() } as any,
					services.projects as any,
					contacts as any,
					services.departments as any,
					services.teams as any,
					{ instant: jest.fn((key: string) => key) } as any,
					services.toastr as any,
					storeGranting(PermissionsEnum.ORG_CONTACT_VIEW) as any
				)
		);
		component.organization = ORGANIZATION;
		component.organizationContacts = [...CONTACTS];
		return { component, services };
	}

	it('loads the departments and teams when the API refuses the contacts', async () => {
		const { component, services } = dialog({ getAll: jest.fn().mockRejectedValue(REFUSAL) });

		await component.loadOrganizationData();

		expect(component.organizationContacts).toEqual([]);
		expect(component.organizationDepartments).toEqual([{ id: 'department-1' }]);
		expect(component.organizationTeams).toEqual([{ id: 'team-1' }]);
		expect(services.toastr.danger).not.toHaveBeenCalled();
	});

	it('keeps a successful read as it was', async () => {
		const { component } = dialog({ getAll: listOf(CONTACTS) });

		await component.loadOrganizationData();

		expect(component.organizationContacts).toEqual(CONTACTS);
		expect(component.organizationTeams).toEqual([{ id: 'team-1' }]);
	});

	it('still reports any other error of the contact read', async () => {
		const { component, services } = dialog({ getAll: jest.fn().mockRejectedValue(OUTAGE) });

		await component.loadOrganizationData();

		expect(services.toastr.danger).toHaveBeenCalledWith(OUTAGE);
	});
});

describe('ProjectMutationComponent — the contacts it read go when the permission does', () => {
	const GIVEN = { id: 'given-1', name: 'Given by the caller' };
	const OWN = { id: 'own-1', name: 'The project’s own' };
	const READ = [
		{ id: 'own-1', name: 'The project’s own' },
		{ id: 'read-1', name: 'Read from the API' },
		{ id: 'read-2', name: 'Chosen in the form' }
	] as IOrganizationContact[];

	beforeEach(() => jest.spyOn(console, 'log').mockImplementation(() => undefined));
	afterEach(() => jest.restoreAllMocks());

	/** The dialog's state, without its template and form builder: only what the contact load reads. */
	function dialog(contacts: { getAll: jest.Mock }) {
		const store = storeGranting(PermissionsEnum.ORG_CONTACT_VIEW);
		const component = Object.create(ProjectMutationComponent.prototype) as ProjectMutationComponent;
		let chosen: { id: string } | null = null;
		Object.assign(component, {
			_store: store,
			_organizationContactService: contacts,
			_readContactIds: new Set<string>(),
			_project: { id: 'project-1', organizationContact: OWN },
			organization: ORGANIZATION,
			organizationContacts: [GIVEN, OWN],
			form: { get: () => ({ value: chosen }) }
		});
		const load = () => (component as any)._getOrganizationContacts() as Promise<void>;
		const choose = (contact: { id: string } | null) => (chosen = contact);
		return { component, store, load, choose };
	}

	const ids = (component: ProjectMutationComponent) => component.organizationContacts.map((contact) => contact.id);

	it('adds the contacts it read to the ones it was given', async () => {
		const { component, load } = dialog({ getAll: listOf(READ) });

		await load();

		expect(ids(component)).toEqual(['given-1', 'own-1', 'read-1', 'read-2']);
	});

	it('drops them when the permission is withdrawn, keeping the given, the project’s own and the chosen one', async () => {
		const { component, store, load, choose } = dialog({ getAll: listOf(READ) });
		await load();
		choose({ id: 'read-2' });

		store.hasPermission.mockReturnValue(false);
		await load();

		expect(ids(component)).toEqual(['given-1', 'own-1', 'read-2']);
	});

	it('drops a contact kept for the form once it is no longer chosen, after a grant and a second withdrawal', async () => {
		const { component, store, load, choose } = dialog({ getAll: listOf(READ) });
		await load();
		choose({ id: 'read-2' });
		store.hasPermission.mockReturnValue(false);
		await load();

		store.hasPermission.mockReturnValue(true);
		await load();
		choose(null);
		store.hasPermission.mockReturnValue(false);
		await load();

		expect(ids(component)).toEqual(['given-1', 'own-1']);
	});

	it('drops them when the API refuses a later read', async () => {
		const contacts = { getAll: listOf(READ) };
		const { component, load } = dialog(contacts);
		await load();

		contacts.getAll.mockRejectedValue(REFUSAL);
		await load();

		expect(ids(component)).toEqual(['given-1', 'own-1']);
	});

	it('does not add a read answered after the permission was withdrawn', async () => {
		const { component, store, load } = dialog({
			getAll: jest.fn(async () => {
				store.hasPermission.mockReturnValue(false);
				return { items: READ, total: READ.length };
			})
		});

		await load();

		expect(ids(component)).toEqual(['given-1', 'own-1']);
	});
});

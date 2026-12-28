import { FindOptionsWhere } from 'typeorm';
import { PermissionsEnum } from '@gauzy/contracts';
import { RequestContext } from '../core/context';
import { Contact } from './contact.entity';

/**
 * The grants that open the contact reads: those that read a client, an employee or a candidate, whose address a
 * contact is, and the one a member edits their own profile with.
 */
export const CONTACT_READ_PERMISSIONS: PermissionsEnum[] = [
	PermissionsEnum.ORG_CONTACT_VIEW,
	PermissionsEnum.ORG_CONTACT_EDIT,
	PermissionsEnum.ORG_EMPLOYEES_VIEW,
	PermissionsEnum.ORG_CANDIDATES_VIEW,
	PermissionsEnum.PROFILE_EDIT
];

/** A relation of a contact, and what the row it leads to must match. */
type ContactOwner = [
	relation: 'employee' | 'candidate' | 'organizationContact' | 'createdByUser',
	condition: Record<string, unknown>
];

/**
 * Whose contacts the caller reads, or `null` for a caller who reads them all.
 *
 * A contact row does not say what it is the address of; the employee, candidate or client pointing at it does. Each of
 * them has a read permission of its own, so their contacts follow it. Everyone reads their own contact, and the ones
 * they recorded.
 */
function readableContactOwners(): ContactOwner[] | null {
	const user = RequestContext.currentUser();
	if (!user) {
		return null;
	}

	const readsEmployees = RequestContext.hasPermission(PermissionsEnum.ORG_EMPLOYEES_VIEW);
	const readsCandidates = RequestContext.hasPermission(PermissionsEnum.ORG_CANDIDATES_VIEW);
	const readsClients = RequestContext.hasAnyPermission([
		PermissionsEnum.ORG_CONTACT_VIEW,
		PermissionsEnum.ORG_CONTACT_EDIT
	]);
	const readsPeople = readsEmployees && readsCandidates;
	if (readsPeople && readsClients) {
		return null;
	}

	const { id: userId, tenantId } = user;
	const owners: ContactOwner[] = [
		['employee', { userId }],
		['candidate', { userId }],
		['createdByUser', { id: userId }]
	];
	if (readsEmployees) {
		owners.push(['employee', { tenantId }]);
	}
	if (readsCandidates) {
		owners.push(['candidate', { tenantId }]);
	}
	if (readsClients) {
		owners.push(['organizationContact', { tenantId }]);
	}
	return owners;
}

/** What the caller already asks of a relation, when it is stated as conditions on the related row. */
function statedOn(condition: FindOptionsWhere<Contact>, relation: ContactOwner[0]): Record<string, unknown> {
	const stated: unknown = condition[relation];
	const isObject = typeof stated === 'object' && stated !== null;
	const isConditions = isObject && Object.getPrototypeOf(stated) === Object.prototype;
	return isConditions ? (stated as Record<string, unknown>) : {};
}

/**
 * A read's conditions, kept to the contacts the caller may read.
 *
 * @param where The conditions the read states.
 * @returns The same conditions for a caller who reads every contact; one alternative per readable owner otherwise.
 */
export function readableContactsWhere(
	where?: FindOptionsWhere<Contact> | FindOptionsWhere<Contact>[]
): FindOptionsWhere<Contact> | FindOptionsWhere<Contact>[] {
	const owners = readableContactOwners();
	if (!owners) {
		return where;
	}

	const stated = Array.isArray(where) ? where : [where];
	const alternatives = stated.length > 0 ? stated : [undefined];
	return alternatives.flatMap((alternative) => {
		const condition = alternative ?? {};
		return owners.map(
			([relation, owner]) =>
				({
					...condition,
					[relation]: { ...statedOn(condition, relation), ...owner }
				}) as FindOptionsWhere<Contact>
		);
	});
}

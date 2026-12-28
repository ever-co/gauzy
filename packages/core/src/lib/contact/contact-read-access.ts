import { FindOptionsWhere, In, IsNull } from 'typeorm';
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
	// TypeORM leaves removed rows out of a condition on a relation, MikroORM does not: stated for both.
	const deletedAt = IsNull();
	const owners: ContactOwner[] = [
		['employee', { userId, deletedAt }],
		['candidate', { userId, deletedAt }],
		['createdByUser', { id: userId }]
	];
	if (readsEmployees) {
		owners.push(['employee', { tenantId, deletedAt }]);
	}
	if (readsCandidates) {
		owners.push(['candidate', { tenantId, deletedAt }]);
	}
	if (readsClients) {
		owners.push(['organizationContact', { tenantId, deletedAt }]);
	}
	return owners;
}

/**
 * One alternative of a read, kept to one owner. A condition the caller states on the same relation is kept beside the
 * owner's; when the two contradict each other, the alternative matches no row. It is never dropped: a read left with no
 * alternative at all would be a read with no condition.
 */
function ownedAlternative(
	condition: FindOptionsWhere<Contact>,
	[relation, owner]: ContactOwner
): FindOptionsWhere<Contact> {
	const stated: unknown = condition[relation] ?? {};
	const isConditions = Object.getPrototypeOf(stated) === Object.prototype;
	const asked = stated as Record<string, unknown>;
	const contradicts = Object.keys(owner).some(
		(column) => asked[column] !== undefined && asked[column] !== owner[column]
	);
	if (!isConditions || contradicts) {
		return { ...condition, id: In([]) };
	}
	return { ...condition, [relation]: { ...asked, ...owner } } as FindOptionsWhere<Contact>;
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
		return owners.map((owner) => ownedAlternative(condition, owner));
	});
}

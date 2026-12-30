import { PermissionsEnum } from '@gauzy/contracts';
import { RequestContext } from '../core/context';
import { User } from '../core/entities/internal';
import { UserOrganization } from './user-organization.entity';

/** What a colleague sees of a member: enough to name and picture them in a list or a picker. */
const MEMBER_DIRECTORY_FIELDS = [
	'id',
	'tenantId',
	'firstName',
	'lastName',
	'name',
	'email',
	'image',
	'imageUrl',
	'isActive',
	'isArchived'
] as const;

/**
 * Whether the memberships of a page are answered with the whole account of each member. Those who view or edit the
 * users of the organization read it; so does a call without a signed-in user (a job), which answers no person.
 */
export function readsWholeMembers(): boolean {
	if (!RequestContext.currentUserId()) {
		return true;
	}
	return RequestContext.hasAnyPermission([PermissionsEnum.ORG_USERS_VIEW, PermissionsEnum.ORG_USERS_EDIT]);
}

/**
 * Keeps the `user` of somebody else's membership to {@link MEMBER_DIRECTORY_FIELDS}: every other column of the account,
 * and every relation asked for below it (employee, role, tags...), stays with the person and with those who manage users.
 * The caller's own membership is answered as it was read.
 *
 * @param membership - The membership as read (changed in place).
 * @returns The same membership.
 */
export function narrowMemberOfOthers(membership: UserOrganization): UserOrganization {
	const user = membership?.user;
	if (!user || typeof user !== 'object') {
		return membership;
	}

	const memberId = membership.userId ?? user.id;
	const isOwnMembership = !!memberId && memberId === RequestContext.currentUserId();
	if (isOwnMembership) {
		return membership;
	}

	const visible: Record<string, unknown> = {};
	for (const field of MEMBER_DIRECTORY_FIELDS) {
		if (field in user) {
			visible[field] = user[field];
		}
	}
	membership.user = new User(visible as Partial<User>);
	return membership;
}

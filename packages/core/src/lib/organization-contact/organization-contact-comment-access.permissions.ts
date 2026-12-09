import { PermissionsEnum } from '@gauzy/contracts';

/**
 * The permissions of a contact's notes, which are those of the contact itself.
 *
 * Kept apart from the policy class so that a reader of the permissions alone (the record type registry) does not load
 * the contact service and the entity graph behind it.
 */
export const ORGANIZATION_CONTACT_COMMENT_PERMISSIONS = {
	readPermissions: [PermissionsEnum.ORG_CONTACT_VIEW],
	writePermissions: [PermissionsEnum.ORG_CONTACT_EDIT]
} as const;

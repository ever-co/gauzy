import { PermissionsEnum } from '@gauzy/contracts';

/**
 * The permissions that open a task's comments to its readers, which are those of the task reads.
 *
 * Kept apart from the policy class so that a reader of the permissions alone (the record type registry) does not load
 * the task service and the entity graph behind it.
 */
export const TASK_COMMENT_PERMISSIONS = {
	readPermissions: [PermissionsEnum.ALL_ORG_VIEW, PermissionsEnum.ORG_TASK_VIEW]
} as const;

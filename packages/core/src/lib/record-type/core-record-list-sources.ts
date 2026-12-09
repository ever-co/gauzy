import { BaseEntityEnum, REALTIME_EVENT_NAMES } from '@gauzy/contracts';
import { TASK_COMMENT_PERMISSIONS } from '../tasks/task-comment-access.permissions';
import { organizationReadScope } from './record-access';
import { IRecordListSource } from './record-list-source';

/**
 * The list sources of the core record types that have a shared list.
 *
 * Each read scope is the one the type's own list route applies: its view permissions, the caller's tenant and their
 * organization boundary.
 */
export const CORE_RECORD_LIST_SOURCES: readonly IRecordListSource[] = [
	{
		recordType: BaseEntityEnum.Task,
		titleField: 'title',
		parentField: 'parentId',
		events: [
			REALTIME_EVENT_NAMES.TASK_CREATED,
			REALTIME_EVENT_NAMES.TASK_UPDATED,
			REALTIME_EVENT_NAMES.TASK_DELETED
		],
		readScope: organizationReadScope(TASK_COMMENT_PERMISSIONS.readPermissions)
	}
];

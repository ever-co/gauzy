/**
 * What `@gauzy/core` is to the reminder specs that run on a real database: its barrel boots the whole application, so
 * the parts the reminders call without one are the core's own (the migration helpers, the record types, the
 * notification categories, the error helpers) and the rest is doubled.
 */
import { ForbiddenException } from '@nestjs/common';

type RecordTypes = typeof import('@gauzy/core/src/lib/record-type/record-type.registry');
type RecordAccess = typeof import('@gauzy/core/src/lib/record-type/record-access');

/** The person and organization the request context answers; a job has none of them. */
export interface ICallerDouble {
	tenantId: string | null;
	organizationId: string | null;
	userId: string | null;
	permissions: string[];
}

export function reminderCoreDouble(caller: ICallerDouble) {
	const recordTypes: RecordTypes = jest.requireActual('@gauzy/core/src/lib/record-type/record-type.registry');
	const recordAccess: RecordAccess = jest.requireActual('@gauzy/core/src/lib/record-type/record-access');
	const decorator = () => () => undefined;
	class TenantOrganizationBaseEntity {}
	class Employee {}
	class NotificationDispatcher {}
	return {
		...jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'),
		...jest.requireActual('@gauzy/core/src/lib/employee-notification/notification-category.registry'),
		...jest.requireActual('@gauzy/core/src/lib/core/errors/unique-violation'),
		...jest.requireActual('@gauzy/core/src/lib/core/errors/database-error'),
		...recordTypes,
		holdsAnyPermission: recordAccess.holdsAnyPermission,
		/** The core's rule: one of the permissions the type's update route asks for. */
		assertMayEditRecords: (recordType: string) => {
			const wanted = recordTypes.declaredRecordType(recordType)?.permissions.edit ?? [];
			if (!recordAccess.holdsAnyPermission(caller.permissions, wanted)) {
				throw new ForbiddenException();
			}
		},
		ColumnIndex: decorator,
		MultiORMColumn: decorator,
		MultiORMEntity: decorator,
		TenantOrganizationBaseEntity,
		MikroOrmBaseEntityRepository: class {},
		Employee,
		NotificationDispatcher,
		// No MikroORM instance is wired here: the work runs as it is, as the platform's helper runs it without one.
		runInMikroOrmContext: (_orm: unknown, work: () => Promise<unknown>) => work(),
		RequestContext: {
			currentTenantId: () => caller.tenantId,
			currentOrganizationId: () => caller.organizationId,
			currentUserId: () => caller.userId,
			currentPermissions: () => caller.permissions
		}
	};
}

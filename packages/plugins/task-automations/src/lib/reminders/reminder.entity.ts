import { ID, IReminder, REMINDER_LIMITS, ReminderSourceEnum, ReminderStatusEnum } from '@gauzy/contracts';
import { ColumnIndex, MultiORMColumn, MultiORMEntity, TenantOrganizationBaseEntity } from '@gauzy/core';

/**
 * `reminder`: the platform's one generic reminder table. A row is a person's own reminder, one a feature scheduled
 * through the `REMINDERS` port, or one an automation flow set; the every-minute sweep sends its notice once its time
 * has come. The people and the record it names have no relation here: the record can be of any type.
 */
@ColumnIndex('IDX_reminder_status_remind_at', ['status', 'remindAt'])
@ColumnIndex('IDX_reminder_recipient_status', ['tenantId', 'recipientUserId', 'status'])
@ColumnIndex('IDX_reminder_owner', ['tenantId', 'ownerUserId'])
@ColumnIndex('IDX_reminder_record', ['tenantId', 'recordType', 'recordId'])
@ColumnIndex('UQ_reminder_source_key', ['tenantId', 'sourceKey'], { unique: true })
@MultiORMEntity('reminder')
export class Reminder extends TenantOrganizationBaseEntity implements IReminder {
	@MultiORMColumn({ nullable: true })
	ownerUserId?: ID;

	@MultiORMColumn()
	recipientUserId!: ID;

	@MultiORMColumn({ nullable: true })
	recipientEmployeeId?: ID;

	@MultiORMColumn({ type: 'varchar', length: 64, nullable: true })
	recordType?: string | null;

	@MultiORMColumn({ nullable: true })
	recordId?: ID;

	/** In whole seconds, as {@link sentAt} is: MySQL would round a fraction away, and both are compared by value. */
	@MultiORMColumn()
	remindAt!: Date;

	/**
	 * The time the feature that set the reminder last asked for. A person who snoozes it moves {@link remindAt} alone,
	 * so the feature asking again for the time it asked for before does not undo the snooze.
	 */
	@MultiORMColumn({ nullable: true })
	sourceRemindAt?: Date;

	@MultiORMColumn({ type: 'varchar', length: REMINDER_LIMITS.title })
	title!: string;

	@MultiORMColumn({ type: 'text', nullable: true })
	note?: string | null;

	@MultiORMColumn({ type: 'varchar', length: REMINDER_LIMITS.category })
	category!: string;

	@MultiORMColumn({ type: 'varchar', length: 16, default: ReminderStatusEnum.PENDING })
	status!: ReminderStatusEnum;

	/** When its notice was sent; on a pending reminder, when a sweep last took it up to send it. */
	@MultiORMColumn({ nullable: true })
	sentAt?: Date;

	/**
	 * How often it was set: it grows with each other time or person, whoever asks for one. A write holds only while it
	 * is as it was read, so none reaches a reminder that is someone else's by now, and each setting has its own notice.
	 */
	@MultiORMColumn({ type: 'int', default: 1 })
	timesSet!: number;

	@MultiORMColumn({ type: 'varchar', length: 16 })
	source!: ReminderSourceEnum;

	@MultiORMColumn({ type: 'varchar', length: REMINDER_LIMITS.sourceKey, nullable: true })
	sourceKey?: string | null;

	@MultiORMColumn({ nullable: true })
	runId?: ID;
}

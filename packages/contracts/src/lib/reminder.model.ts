import { IBasePerTenantAndOrganizationEntityModel, ID } from './base-entity.model';
import { IRecordRef } from './record-type.model';

/** Where a reminder stands. */
export enum ReminderStatusEnum {
	/** Waits for its time, or for its notice to go out. */
	PENDING = 'PENDING',
	/** Its notice was sent. */
	SENT = 'SENT',
	/** The person it was for put it away. */
	DISMISSED = 'DISMISSED',
	/** Withdrawn before its notice was sent: by whoever set it, or because its record or its recipient is gone. */
	CANCELLED = 'CANCELLED'
}

/** Who set a reminder. */
export enum ReminderSourceEnum {
	USER = 'USER',
	/** A run of an automation flow. */
	FLOW = 'FLOW',
	/** Any other feature, through the `REMINDERS` port. */
	FEATURE = 'FEATURE'
}

/** The lengths a reminder's texts are held to: those of its columns, and for a note what a person may write. */
export const REMINDER_LIMITS = {
	title: 255,
	note: 2000,
	category: 64,
	sourceKey: 160
} as const;

/** A timed reminder for one person, optionally about a record. */
export interface IReminder extends IBasePerTenantAndOrganizationEntityModel {
	/** The person who set it; null when a feature or a flow did. */
	ownerUserId?: ID | null;
	recipientUserId: ID;
	recipientEmployeeId?: ID | null;
	/** The key of the record's type, as the record type registry spells it. */
	recordType?: string | null;
	recordId?: ID | null;
	/** When its notice goes out, to the second. */
	remindAt: Date;
	title: string;
	note?: string | null;
	/** The notification category its notice is sent under. */
	category: string;
	status: ReminderStatusEnum;
	sentAt?: Date | null;
	source: ReminderSourceEnum;
	/** What the feature that set it calls it: unique in the tenant. */
	sourceKey?: string | null;
	/** The automation run that set it. */
	runId?: ID | null;
}

/** Who a reminder is for: a user or an employee of the organization. */
export interface IReminderRecipient {
	userId?: ID;
	employeeId?: ID;
}

/** A reminder a feature asks for. */
export interface IReminderScheduleInput {
	recipient: IReminderRecipient;
	record?: IRecordRef | null;
	/** A time that has passed is allowed: the notice then goes out within a minute. A text states its time zone. */
	remindAt: Date | string;
	title: string;
	note?: string | null;
	/**
	 * The notification category of its notice: a platform kind, or a key a loaded plugin declared. A category no loaded
	 * package declares when the notice goes out is sent under the general reminder category.
	 */
	category: string;
	/**
	 * What the feature calls this reminder: unique in the tenant, at most 160 characters, with no space at either end,
	 * made of the subject and the point in time it stands for, for example `workflow-task:<id>:50`. Keys that differ in case only can be one key: it
	 * depends on the database.
	 */
	sourceKey: string;
	/** The automation run that sets it, which makes a flow its source. */
	runId?: ID | null;
	/** The request's when left out; a job, which has no request, states both. */
	tenantId?: ID;
	organizationId?: ID;
}

/** Whose reminders a feature cancels: the request's tenant when left out. */
export interface IReminderCancelScope {
	tenantId?: ID;
}

/**
 * What answers the `REMINDERS` port: the platform's one reminder table, for any feature that reminds people at a time.
 * It serves every installation, whether or not the automation engine is loaded.
 */
export interface IReminderScheduler {
	/**
	 * Schedules a reminder, once per source key. Asking again for the same person and time changes nothing a person did
	 * to it since (a snooze, a dismissal); asking for another time or person moves it and sends it again; asking for
	 * one that was cancelled brings it back.
	 *
	 * @throws BadRequestException when the input is unusable, or when the recipient has no active employee record in the
	 * organization: a notice reaches people through theirs, so such a reminder could never arrive.
	 */
	schedule(input: IReminderScheduleInput): Promise<IReminder>;
	/**
	 * Cancels the reminders still to be sent whose source key starts with the prefix. End the prefix with the separator
	 * of the key (`workflow-task:<id>:`), so it names one subject only.
	 *
	 * @returns How many were cancelled.
	 */
	cancel(sourceKeyPrefix: string, scope?: IReminderCancelScope): Promise<number>;
}

/** A reminder a person sets. */
export interface IReminderCreateInput {
	remindAt: Date | string;
	title: string;
	note?: string | null;
	recordType?: string;
	recordId?: ID;
	/** Who it is for: the person who sets it when left out. For someone else it needs a record its setter may edit. */
	recipientUserId?: ID;
}

/** What a person changes of a reminder of theirs; another time snoozes it, one already sent included. */
export interface IReminderUpdateInput {
	remindAt?: Date | string;
	title?: string;
	note?: string | null;
}

/** Which of their reminders a person lists, soonest first. */
export interface IReminderListInput {
	status?: ReminderStatusEnum;
	recordType?: string;
	recordId?: ID;
	take?: number;
	skip?: number;
}

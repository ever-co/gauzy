import { ID } from './base-entity.model';
import { EmployeeNotificationTypeEnum } from './employee-notification.model';
import { IRecordRef } from './record-type.model';

/**
 * How pressing a notice is. Outside channels read it (an urgent notice may break the receiver's quiet hours where its
 * category allows it); the in-app entry is the same at every priority.
 */
export enum NotificationPriorityEnum {
	LOW = 'LOW',
	NORMAL = 'NORMAL',
	HIGH = 'HIGH',
	URGENT = 'URGENT'
}

/** One person a notice is for. */
export interface INotificationRecipient {
	employeeId: ID;
}

/** A notice a feature sends through `NOTIFICATION_DISPATCHER`. */
export interface INotificationDispatch {
	/**
	 * The category: a value of `EmployeeNotificationTypeEnum` (the platform's own kinds), or a key that a loaded plugin
	 * declared with `registerNotificationCategories`.
	 */
	category: string;
	/** Employees of the organization. Each one gets one in-app entry, however many times the list names them. */
	recipients: INotificationRecipient[];
	/** The record the notice is about, which its in-app entry opens. */
	record: IRecordRef;
	title: string;
	body?: string | null;
	priority?: NotificationPriorityEnum;
	/** Where an outside channel (email, push, chat) takes the reader. */
	link?: string | null;
	/**
	 * Sends the notice once per recipient: a later dispatch with the same key reaches nobody who got it already, even
	 * after they read or deleted it. It names what happened and to what, e.g. `time-off:approval-reminder:<id>:<day>`.
	 */
	dedupeKey?: string | null;
	/** The employee the notice comes from; none when the platform raises it itself (a reminder). */
	sentByEmployeeId?: ID | null;
	tenantId: ID;
	organizationId: ID;
}

/** What became of a notice for one recipient. */
export enum NotificationDispatchOutcomeEnum {
	SENT = 'SENT',
	/** The recipient got this notice before, under the same `dedupeKey`: nothing new was filed. */
	ALREADY_SENT = 'ALREADY_SENT',
	/**
	 * Nothing was filed for the recipient: the filing failed (the reason was logged), or another dispatch of the same
	 * `dedupeKey` is still filing it and may yet fail. A later dispatch of the key files it or finds it sent.
	 */
	FAILED = 'FAILED'
}

export interface INotificationRecipientOutcome {
	employeeId: ID;
	/** The in-app notification filed for the recipient, or the one filed before; null when it failed. */
	notificationId: ID | null;
	outcome: NotificationDispatchOutcomeEnum;
}

export interface INotificationDispatchResult {
	/** One per recipient, in the order the dispatch first named them. */
	recipients: INotificationRecipientOutcome[];
}

/**
 * What answers `NOTIFICATION_DISPATCHER`: the core's employee notifications when nothing else is bound, or a plugin
 * that adds preferences and outside channels.
 */
export interface INotificationDispatcher {
	notify(dispatch: INotificationDispatch): Promise<INotificationDispatchResult>;
}

/** A category of notices that a plugin declares with `registerNotificationCategories`. */
export interface INotificationCategoryDeclaration {
	/**
	 * Unique on the platform: lower-case words joined by `.`, `_` or `-`, at most 64 characters, for example
	 * `time-off.request`.
	 */
	key: string;
	/** The package that declares it. */
	owner: string;
	/**
	 * The platform kind its in-app entries are filed as: their icon, and the email and push switches they follow
	 * until the category has preferences of its own.
	 */
	type: EmployeeNotificationTypeEnum;
	/** What people see it called, in English. */
	label: string;
	description?: string;
}

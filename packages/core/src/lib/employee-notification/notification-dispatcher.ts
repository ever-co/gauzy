import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { MikroORM } from '@mikro-orm/core';
import { DataSource, IsNull, LessThanOrEqual, Repository } from 'typeorm';
import { v5 as uuidV5 } from 'uuid';
import {
	BaseEntityEnum,
	ID,
	IEmployeeNotificationCreateInput,
	INotificationDispatch,
	INotificationDispatcher,
	INotificationDispatchResult,
	INotificationRecipientOutcome,
	NotificationDispatchOutcomeEnum
} from '@gauzy/contracts';
import { RequestContext } from '../core/context/request-context';
import { redactDatabaseError } from '../core/errors/database-error';
import { isUniqueViolation } from '../core/errors/unique-violation';
import { runInTimerReminderContext } from '../time-tracking/timer-reminder/timer-reminder-context';
import { EmployeeNotificationReceipt } from './employee-notification-receipt.entity';
import { EmployeeNotificationService } from './employee-notification.service';
import { INotificationCategoryFiling, notificationCategoryFilingOf } from './notification-category.registry';
import { TypeOrmEmployeeNotificationRepository } from './repository/type-orm-employee-notification.repository';

/**
 * What a plugin binds to send notices its own way (preferences, outside channels, bundling). Features do not inject
 * it: they inject {@link NotificationDispatcher}, which sends through the core's employee notifications while nothing
 * is bound.
 *
 * The binding is made where `EmployeeNotificationModule` sees it: in the installation's global composition module
 * (`apps/api/src/plugin-composition.ts`), as every port is. A binding in a plugin's own module stays in that module,
 * and notices then still go through the core's employee notifications.
 */
export const NOTIFICATION_DISPATCHER = Symbol('NOTIFICATION_DISPATCHER');

/** The namespace of the notification ids a `dedupeKey` gives. Never change it: the ids are what makes a key send once. */
export const NOTIFICATION_DEDUPE_NAMESPACE = '6228d457-3698-464f-9719-a0b30bacd106';

/** Who a notice sent outside a request is filed as: nobody, with no employee and no permission. */
const BACKGROUND_SENDER_NAME = 'Notification';

/** How long a receipt may stay claimed and unfiled before a later dispatch of its key takes it over. */
export const NOTIFICATION_RECEIPT_STALE_CLAIM_MS = 5 * 60 * 1000;

/** The receipt a dedupe key gives one recipient's notice: the notification's id, in the notice's tenant. */
interface IReceiptKey {
	id: ID;
	tenantId: ID;
	organizationId: ID;
}

/** A claim time in whole seconds: MySQL keeps no fraction of a second, and a claim is given back by its time. */
function claimTimeOf(now: Date): Date {
	return new Date(Math.floor(now.getTime() / 1000) * 1000);
}

/**
 * The id of the notification a dedupe key files for one recipient, and of its receipt: the same on every run, process
 * and database, so a second dispatch meets the first one's receipt by its primary key. None without a key.
 */
export function dedupedNotificationIdOf(tenantId: ID, dedupeKey: string | null | undefined, employeeId: ID): ID | null {
	if (!dedupeKey) {
		return null;
	}
	return uuidV5([tenantId, dedupeKey, employeeId].join('\u0000'), NOTIFICATION_DEDUPE_NAMESPACE);
}

/** The employees a dispatch names, each once, in the order it first names them. */
export function distinctRecipientIdsOf(dispatch: INotificationDispatch): ID[] {
	const named = (dispatch.recipients ?? []).map((recipient) => recipient?.employeeId);
	const ids = named.filter(Boolean);
	return [...new Set(ids)];
}

/** An employee notification to create, under the id its dedupe key gives when it has one. */
type DispatchedNotificationInput = IEmployeeNotificationCreateInput & { id?: ID };

/** The employee notification a dispatch files for one recipient: the columns a platform notice of today fills. */
function notificationInputOf(
	dispatch: INotificationDispatch,
	filing: INotificationCategoryFiling,
	employeeId: ID,
	id: ID | null
): DispatchedNotificationInput {
	const input: DispatchedNotificationInput = {
		title: dispatch.title,
		type: filing.type,
		// The column holds any record type key; its type is older than the record types plugins register.
		entity: dispatch.record.recordType as BaseEntityEnum,
		entityId: dispatch.record.recordId,
		receiverEmployeeId: employeeId,
		organizationId: dispatch.organizationId,
		tenantId: dispatch.tenantId
	};
	if (dispatch.body) {
		input.message = dispatch.body;
	}
	if (dispatch.sentByEmployeeId) {
		input.sentByEmployeeId = dispatch.sentByEmployeeId;
	}
	if (filing.category) {
		input.category = filing.category;
	}
	if (id) {
		input.id = id;
	}
	return input;
}

function sent(employeeId: ID, notificationId: ID | null): INotificationRecipientOutcome {
	return { employeeId, notificationId, outcome: NotificationDispatchOutcomeEnum.SENT };
}

function alreadySent(employeeId: ID, notificationId: ID): INotificationRecipientOutcome {
	return { employeeId, notificationId, outcome: NotificationDispatchOutcomeEnum.ALREADY_SENT };
}

function notFiled(employeeId: ID): INotificationRecipientOutcome {
	return { employeeId, notificationId: null, outcome: NotificationDispatchOutcomeEnum.FAILED };
}

/**
 * The core's way to send a notice: one employee notification per recipient, filed by
 * `EmployeeNotificationService.create` like every notification of the platform, so the bell, the Inbox and the
 * real-time channel show it as they show any other. Priority and link have no column here: the in-app entry opens the
 * record.
 *
 * A plugin bound to {@link NOTIFICATION_DISPATCHER} that keeps in-app entries as employee notifications files them
 * through this class, never through {@link NotificationDispatcher}, which would hand the notice back to it.
 */
@Injectable()
export class EmployeeNotificationDispatcher implements INotificationDispatcher {
	private readonly logger = new Logger(EmployeeNotificationDispatcher.name);

	constructor(
		private readonly notifications: EmployeeNotificationService,
		private readonly repository: TypeOrmEmployeeNotificationRepository,
		/** Holds the receipts of the notices dedupe keys send, through TypeORM under both ORMs. */
		private readonly dataSource: DataSource,
		/** Opens the MikroORM request context a background notice is written in under DB_ORM=mikro-orm. */
		@Optional() private readonly orm?: MikroORM
	) {}

	/**
	 * Sends the notice in the request context it is called in, or, when that context has no tenant (a job, a sweep,
	 * an outbox consumer), in a context of the notice's own tenant and organization: the tenant-aware writes stamp the
	 * tenant from the request context, so a notice filed without one would have no tenant.
	 *
	 * @throws Error when no loaded package declares the notice's category, or when this process opens no request
	 * context of the notice's tenant; nothing is filed then.
	 */
	async notify(dispatch: INotificationDispatch): Promise<INotificationDispatchResult> {
		const filing = notificationCategoryFilingOf(dispatch.category);
		if (RequestContext.currentTenantId()) {
			return await this.notifyEach(dispatch, filing);
		}
		const scope = { tenantId: dispatch.tenantId, organizationId: dispatch.organizationId };
		return await runInTimerReminderContext(
			scope,
			() => this.notifyEach(dispatch, filing),
			BACKGROUND_SENDER_NAME,
			this.orm
		);
	}

	private async notifyEach(
		dispatch: INotificationDispatch,
		filing: INotificationCategoryFiling
	): Promise<INotificationDispatchResult> {
		const recipients: INotificationRecipientOutcome[] = [];
		for (const employeeId of distinctRecipientIdsOf(dispatch)) {
			recipients.push(await this.notifyOne(dispatch, filing, employeeId));
		}
		return { recipients };
	}

	/** Files the notice for one recipient, unless its dedupe key sent it before. A failure is logged and reported. */
	private async notifyOne(
		dispatch: INotificationDispatch,
		filing: INotificationCategoryFiling,
		employeeId: ID
	): Promise<INotificationRecipientOutcome> {
		const tenantId = RequestContext.currentTenantId() ?? dispatch.tenantId;
		const id = dedupedNotificationIdOf(tenantId, dispatch.dedupeKey, employeeId);
		try {
			if (id) {
				const receipt = { id, tenantId, organizationId: dispatch.organizationId };
				return await this.fileOnce(dispatch, filing, employeeId, receipt);
			}
			return await this.file(dispatch, filing, employeeId, null);
		} catch (error) {
			// Redacted: a driver error carries the bound values (the title, the body) in its parameters.
			this.logger.warn(
				`A notice of category ${dispatch.category} was not filed for employee ${employeeId}:`,
				redactDatabaseError(error)
			);
			return notFiled(employeeId);
		}
	}

	private async file(
		dispatch: INotificationDispatch,
		filing: INotificationCategoryFiling,
		employeeId: ID,
		id: ID | null
	): Promise<INotificationRecipientOutcome> {
		const input = notificationInputOf(dispatch, filing, employeeId, id);
		const notification = await this.notifications.create(input);
		return sent(employeeId, notification?.id ?? null);
	}

	/**
	 * Files the notice under the receipt of its key: of the dispatches of one key, the one whose claim goes through
	 * files it, and every other finds it sent once it is filed, whatever became of the notification since. A claim
	 * whose filing fails is given back, so a later dispatch of the key sends the notice.
	 */
	private async fileOnce(
		dispatch: INotificationDispatch,
		filing: INotificationCategoryFiling,
		employeeId: ID,
		receipt: IReceiptKey
	): Promise<INotificationRecipientOutcome> {
		const claimedAt = claimTimeOf(new Date());
		const claimed = await this.claim(receipt, claimedAt);
		if (!claimed) {
			return await this.outcomeWithoutClaim(employeeId, receipt);
		}
		try {
			const outcome = await this.file(dispatch, filing, employeeId, receipt.id);
			await this.markFiled(receipt.id);
			return outcome;
		} catch (error) {
			if (await this.wasFiledMeanwhile(receipt.id, receipt.tenantId)) {
				await this.markFiled(receipt.id);
				return sent(employeeId, receipt.id);
			}
			await this.release(receipt.id, claimedAt);
			throw error;
		}
	}

	/**
	 * What a dispatch that did not get the key's claim reports: already sent once the holder of the claim filed the
	 * notification, and not filed while the holder is still filing it, since a holder whose filing fails gives the
	 * claim back and the notice would then reach nobody.
	 */
	private async outcomeWithoutClaim(employeeId: ID, receipt: IReceiptKey): Promise<INotificationRecipientOutcome> {
		if (await this.isReceiptFiled(receipt)) {
			return alreadySent(employeeId, receipt.id);
		}
		if (await this.isFiled(receipt.id, receipt.tenantId)) {
			return alreadySent(employeeId, receipt.id);
		}
		return notFiled(employeeId);
	}

	/** Takes the receipt of the key: true when this dispatch is the one to file the notice. */
	private async claim(receipt: IReceiptKey, claimedAt: Date): Promise<boolean> {
		try {
			await this.receipts().insert({ ...receipt, claimedAt });
			return true;
		} catch (error) {
			if (!isUniqueViolation(error)) {
				throw error;
			}
		}
		return await this.takeOver(receipt, claimedAt);
	}

	/**
	 * Takes over a receipt that a process which stopped between its claim and its filing left unfiled past
	 * {@link NOTIFICATION_RECEIPT_STALE_CLAIM_MS}, unless that process filed the notification after all.
	 */
	private async takeOver(receipt: IReceiptKey, claimedAt: Date): Promise<boolean> {
		const staleBefore = new Date(claimedAt.getTime() - NOTIFICATION_RECEIPT_STALE_CLAIM_MS);
		const result = await this.receipts().update(
			{ id: receipt.id, tenantId: receipt.tenantId, filedAt: IsNull(), claimedAt: LessThanOrEqual(staleBefore) },
			{ claimedAt }
		);
		if (result.affected !== 1) {
			return false;
		}
		if (await this.isFiled(receipt.id, receipt.tenantId)) {
			await this.markFiled(receipt.id);
			return false;
		}
		return true;
	}

	/** Records that the notification was filed. Left unrecorded, the next dispatch of the key finds the notification. */
	private async markFiled(id: ID): Promise<void> {
		try {
			await this.receipts().update({ id }, { filedAt: new Date() });
		} catch (error) {
			this.logger.warn(`The receipt of notification ${id} was not marked as filed: ${(error as Error)?.message}`);
		}
	}

	/** Gives this dispatch's claim back. Left in place, it is taken over once it is stale. */
	private async release(id: ID, claimedAt: Date): Promise<void> {
		try {
			await this.receipts().delete({ id, claimedAt, filedAt: IsNull() });
		} catch (error) {
			this.logger.warn(`The receipt of notification ${id} was not given back: ${(error as Error)?.message}`);
		}
	}

	/** Whether the key's receipt records its notification as filed; it keeps that after the notification is deleted. */
	private async isReceiptFiled(receipt: IReceiptKey): Promise<boolean> {
		const found = await this.receipts().findOne({
			where: { id: receipt.id, tenantId: receipt.tenantId },
			select: { id: true, filedAt: true }
		});
		return Boolean(found?.filedAt);
	}

	private receipts(): Repository<EmployeeNotificationReceipt> {
		return this.dataSource.getRepository(EmployeeNotificationReceipt);
	}

	/** Whether a notification of that id exists in the tenant, deleted since or not. */
	private async isFiled(id: ID, tenantId: ID): Promise<boolean> {
		const found = await this.repository.findOne({
			where: { id, tenantId },
			select: { id: true },
			withDeleted: true
		});
		return Boolean(found);
	}

	private async wasFiledMeanwhile(id: ID, tenantId: ID): Promise<boolean> {
		try {
			return await this.isFiled(id, tenantId);
		} catch {
			return false;
		}
	}
}

/**
 * What a feature injects to send a notice: the dispatcher a plugin bound to {@link NOTIFICATION_DISPATCHER}, else
 * the core's employee notifications ({@link EmployeeNotificationDispatcher}). With nothing bound, a notice is an
 * employee notification per recipient, as every notification of the platform is today.
 */
@Injectable()
export class NotificationDispatcher implements INotificationDispatcher {
	constructor(
		private readonly employeeNotifications: EmployeeNotificationDispatcher,
		@Optional() @Inject(NOTIFICATION_DISPATCHER) private readonly bound?: INotificationDispatcher
	) {}

	async notify(dispatch: INotificationDispatch): Promise<INotificationDispatchResult> {
		if (this.bound) {
			return await this.bound.notify(dispatch);
		}
		return await this.employeeNotifications.notify(dispatch);
	}
}

import { Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import { MikroORM } from '@mikro-orm/core';
import { DataSource, IsNull, LessThanOrEqual, Repository } from 'typeorm';
import {
	EmployeeNotificationTypeEnum,
	ID,
	INotificationDispatch,
	IRecordRef,
	NotificationDispatchOutcomeEnum,
	ReminderStatusEnum
} from '@gauzy/contracts';
import {
	isPlatformNotificationKind,
	NotificationDispatcher,
	redactDatabaseError,
	registeredNotificationCategories,
	registerNotificationCategories,
	runInMikroOrmContext
} from '@gauzy/core';
import { IReminderPerson, IReminderScope, ReminderPeople } from './reminder-people';
import { ReminderRecords } from './reminder-records';
import { updateReminders } from './reminder-update';
import {
	REMINDER_CATEGORY,
	REMINDER_CLAIM_MS,
	REMINDER_NOTICE_BODY_LENGTH,
	REMINDER_PACKAGE,
	REMINDER_RECORD_TYPE,
	REMINDERS_BATCH,
	REMINDERS_MAX_BATCHES
} from './reminder.constants';
import { Reminder } from './reminder.entity';
import { wholeSecondsOf } from './reminder.service';

/** What a sweep did with the reminders it found due. */
export interface IReminderSweep {
	sent: number;
	/** Cancelled instead of sent: the record or the recipient is gone. */
	cancelled: number;
	/** Not sent this time; a later sweep tries again. */
	failed: number;
}

/** What became of one due reminder; `null` when another sweep took it up, or it was changed meanwhile. */
type Delivery = keyof IReminderSweep | null;

/** The category a reminder's notice is sent under: its own, unless no loaded package declares it any more. */
export function noticeCategoryOf(category: string): string {
	const isDeclared =
		isPlatformNotificationKind(category) || registeredNotificationCategories().some(({ key }) => key === category);
	return isDeclared ? category : REMINDER_CATEGORY;
}

/** The part of a note its notice carries. */
export function noticeBodyOf(note: string | null | undefined): string | null {
	const text = note?.trim();
	if (!text) {
		return null;
	}
	if (text.length <= REMINDER_NOTICE_BODY_LENGTH) {
		return text;
	}
	return `${text.slice(0, REMINDER_NOTICE_BODY_LENGTH - 1)}…`;
}

function scopeOf(reminder: Reminder): IReminderScope {
	return { tenantId: reminder.tenantId as ID, organizationId: reminder.organizationId as ID };
}

function recordOf(reminder: Reminder): IRecordRef | null {
	const { recordType, recordId } = reminder;
	if (!recordType || !recordId) {
		return null;
	}
	return { recordType, recordId };
}

/**
 * The notice of a due reminder: once each time it was set, whichever sweep sends it.
 *
 * @param senderId The employee who set it for someone else; none for a person's own reminder and a feature's.
 */
function noticeOf(reminder: Reminder, person: IReminderPerson, senderId: ID | null): INotificationDispatch {
	const id = reminder.id as ID;
	return {
		category: noticeCategoryOf(reminder.category),
		recipients: [{ employeeId: person.employeeId }],
		record: recordOf(reminder) ?? { recordType: REMINDER_RECORD_TYPE, recordId: id },
		title: reminder.title,
		body: noticeBodyOf(reminder.note),
		dedupeKey: `reminder:${id}:${reminder.timesSet}`,
		sentByEmployeeId: senderId,
		...scopeOf(reminder)
	};
}

/**
 * Sends the notices of the reminders whose time has come, whoever set them, through the platform's notification
 * dispatcher and so through the recipient's preferences.
 *
 * Several sweeps can run at once, in one process or in many: each reminder is taken up by one of them (its row says
 * when), and the dispatcher files the notice of one reminder and time once, whatever became of the sweep that sent it.
 */
@Injectable()
export class ReminderDeliveryService implements OnModuleInit {
	private readonly logger = new Logger(ReminderDeliveryService.name);

	constructor(
		private readonly dataSource: DataSource,
		private readonly dispatcher: NotificationDispatcher,
		private readonly people: ReminderPeople,
		private readonly records: ReminderRecords,
		/** Opens the MikroORM request context a notice is filed in under DB_ORM=mikro-orm: a sweep runs in none. */
		@Optional() private readonly orm?: MikroORM
	) {}

	private get reminders(): Repository<Reminder> {
		return this.dataSource.getRepository(Reminder);
	}

	onModuleInit(): void {
		registerNotificationCategories([
			{
				key: REMINDER_CATEGORY,
				owner: REMINDER_PACKAGE,
				// The kind no per-kind switch turns off, until reminders have a kind and preferences of their own.
				type: EmployeeNotificationTypeEnum.BROADCAST,
				label: 'Reminders',
				description: 'A reminder a person set, or one a feature set for them.'
			}
		]);
	}

	/** One sweep: every reminder that is due, oldest first. A reminder that fails leaves the others to go out. */
	async sweep(): Promise<IReminderSweep> {
		const sweep: IReminderSweep = { sent: 0, cancelled: 0, failed: 0 };
		for (let batch = 0; batch < REMINDERS_MAX_BATCHES; batch++) {
			const due = await this.dueReminders(new Date());
			for (const reminder of due) {
				const delivery = await this.deliver(reminder);
				if (delivery) {
					sweep[delivery]++;
				}
			}
			if (due.length < REMINDERS_BATCH) {
				break;
			}
		}
		if (sweep.sent || sweep.cancelled || sweep.failed) {
			this.logger.log(
				`Reminders due: ${sweep.sent} sent, ${sweep.cancelled} cancelled, ${sweep.failed} to be tried again.`
			);
		}
		return sweep;
	}

	/** The next reminders that are due and that no sweep is sending. */
	private async dueReminders(now: Date): Promise<Reminder[]> {
		const due = { status: ReminderStatusEnum.PENDING, remindAt: LessThanOrEqual(now) };
		const claimExpiry = new Date(now.getTime() - REMINDER_CLAIM_MS);
		return this.reminders.find({
			where: [
				{ ...due, sentAt: IsNull() },
				{ ...due, sentAt: LessThanOrEqual(claimExpiry) }
			],
			order: { remindAt: 'ASC', id: 'ASC' },
			take: REMINDERS_BATCH
		});
	}

	private async deliver(due: Reminder): Promise<Delivery> {
		const reminder = await this.claim(due);
		if (!reminder) {
			return null;
		}
		try {
			const person = await this.reachablePerson(reminder);
			if (!person) {
				return (await this.close(reminder, ReminderStatusEnum.CANCELLED)) ? 'cancelled' : null;
			}
			const notice = noticeOf(reminder, person, await this.senderOf(reminder));
			const { recipients } = await runInMikroOrmContext(this.orm, () => this.dispatcher.notify(notice));
			const isFiled = recipients.some(({ outcome }) => outcome !== NotificationDispatchOutcomeEnum.FAILED);
			if (!isFiled) {
				this.logger.warn(`The notice of reminder ${reminder.id} was not filed; it is tried again later.`);
				return 'failed';
			}
			return (await this.close(reminder, ReminderStatusEnum.SENT)) ? 'sent' : null;
		} catch (error) {
			// Redacted: a driver error carries the bound values (the title, the note) in its parameters.
			this.logger.warn(
				`Reminder ${reminder.id} was not delivered; it is tried again later:`,
				redactDatabaseError(error)
			);
			return 'failed';
		}
	}

	/** Who the notice reaches, or null when there is nobody to remind, or nothing to remind of, any more. */
	private async reachablePerson(reminder: Reminder): Promise<IReminderPerson | null> {
		const scope = scopeOf(reminder);
		const record = recordOf(reminder);
		if (record && (await this.records.isGone(scope.tenantId, record))) {
			return null;
		}
		return this.people.find(scope, { userId: reminder.recipientUserId });
	}

	/**
	 * Who the notice says it comes from: the colleague who wrote it. A notice without a sender reads as one the platform
	 * raised itself, which a person's own reminder and a feature's are.
	 */
	private async senderOf(reminder: Reminder): Promise<ID | null> {
		const { ownerUserId, recipientUserId } = reminder;
		if (!ownerUserId || ownerUserId === recipientUserId) {
			return null;
		}
		return this.people.senderOf(scopeOf(reminder), ownerUserId);
	}

	/**
	 * Takes a due reminder up: the one sweep whose write finds the row as it was read sends it. A sweep that fails
	 * keeps its claim, so a reminder that cannot be sent now waits {@link REMINDER_CLAIM_MS} and holds up no other.
	 *
	 * @returns The reminder as it stands now, since its text or its record may have changed after the sweep read it; or
	 * null when another sweep has it or it was set again.
	 */
	private async claim({ id, timesSet, sentAt }: Reminder): Promise<Reminder | null> {
		const pending = { id, timesSet, status: ReminderStatusEnum.PENDING };
		const claimedAt = wholeSecondsOf(new Date());
		const asRead = { ...pending, sentAt: sentAt ?? IsNull() };
		if ((await updateReminders(this.reminders, asRead, { sentAt: claimedAt })) !== 1) {
			return null;
		}
		return this.reminders.findOne({ where: { ...pending, sentAt: claimedAt } });
	}

	/** Records what became of a reminder this sweep took up, unless a person or its feature changed it meanwhile. */
	private async close(reminder: Reminder, status: ReminderStatusEnum): Promise<boolean> {
		const { id, timesSet, sentAt: claimedAt } = reminder;
		const claimed = { id, timesSet, status: ReminderStatusEnum.PENDING, sentAt: claimedAt };
		const sentAt = status === ReminderStatusEnum.SENT ? wholeSecondsOf(new Date()) : null;
		const closed = await updateReminders(this.reminders, claimed, { status, sentAt });
		return closed === 1;
	}
}

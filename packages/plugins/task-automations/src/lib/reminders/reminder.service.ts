import {
	BadRequestException,
	ConflictException,
	ForbiddenException,
	Injectable,
	NotFoundException
} from '@nestjs/common';
import { DataSource, FindOperator, FindOptionsWhere, Not, Raw, Repository } from 'typeorm';
import type { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
import {
	ID,
	IPagination,
	IRecordRef,
	IReminder,
	IReminderCancelScope,
	IReminderCreateInput,
	IReminderListInput,
	IReminderScheduleInput,
	IReminderScheduler,
	IReminderUpdateInput,
	REMINDER_LIMITS,
	ReminderSourceEnum,
	ReminderStatusEnum
} from '@gauzy/contracts';
import { isUniqueViolation, RequestContext } from '@gauzy/core';
import { IReminderPerson, IReminderScope, ReminderPeople } from './reminder-people';
import { ReminderRecords } from './reminder-records';
import { ReminderPatch, updateReminders } from './reminder-update';
import { REMINDER_CATEGORY, TIME_WITH_ZONE } from './reminder.constants';
import { Reminder } from './reminder.entity';

/** The person a route acts for. */
export interface IReminderCaller extends IReminderScope {
	readonly userId: ID;
}

/** How often a source key is tried again when another process writes its reminder at the same time. */
const SCHEDULE_ATTEMPTS = 5;

const DEFAULT_PAGE_SIZE = 50;

/**
 * A time in whole seconds: MySQL keeps no fraction of one in a `datetime` it compares, and reminders are compared by
 * their times.
 *
 * @throws BadRequestException for a value that is no time, or a text that does not state its time zone.
 */
export function wholeSecondsOf(value: Date | string): Date {
	const isUnclear = typeof value === 'string' && !TIME_WITH_ZONE.test(value);
	const time = new Date(value).getTime();
	if (isUnclear || Number.isNaN(time)) {
		throw new BadRequestException('The time of a reminder is a date and time with its time zone.');
	}
	return new Date(Math.floor(time / 1000) * 1000);
}

/** A reminder as it is answered: a pending one was not sent yet, whatever its sweep noted on it. */
export function reminderOf(row: Reminder): IReminder {
	return {
		id: row.id,
		tenantId: row.tenantId,
		organizationId: row.organizationId,
		createdAt: row.createdAt,
		updatedAt: row.updatedAt,
		ownerUserId: row.ownerUserId ?? null,
		recipientUserId: row.recipientUserId,
		recipientEmployeeId: row.recipientEmployeeId ?? null,
		recordType: row.recordType ?? null,
		recordId: row.recordId ?? null,
		remindAt: row.remindAt,
		title: row.title,
		note: row.note ?? null,
		category: row.category,
		status: row.status,
		sentAt: row.status === ReminderStatusEnum.PENDING ? null : (row.sentAt ?? null),
		source: row.source,
		sourceKey: row.sourceKey ?? null,
		runId: row.runId ?? null
	};
}

/**
 * The tenant a feature schedules or cancels for: the request's, or the one a job states.
 *
 * @throws ForbiddenException when a request states another tenant than its own.
 */
function tenantOf(stated: ID | undefined): ID {
	const current = RequestContext.currentTenantId();
	if (current && stated && current !== stated) {
		throw new ForbiddenException('A reminder belongs to the tenant of the request that sets it.');
	}
	const tenantId = current ?? stated;
	if (!tenantId) {
		throw new BadRequestException('A reminder set outside a request states its tenant.');
	}
	return tenantId;
}

function scopeOf(input: IReminderScheduleInput): IReminderScope {
	const tenantId = tenantOf(input.tenantId);
	const organizationId = input.organizationId ?? RequestContext.currentOrganizationId();
	if (!organizationId) {
		throw new BadRequestException('A reminder states the organization it belongs to.');
	}
	return { tenantId, organizationId };
}

/** A text a feature hands over, held to its column on every database: SQLite would store a longer one. */
function boundedText(name: string, value: string | undefined, maxLength: number): string {
	const text = value?.trim() ?? '';
	if (!text || text.length > maxLength) {
		throw new BadRequestException(`The ${name} of a reminder has 1 to ${maxLength} characters.`);
	}
	return text;
}

/**
 * A feature's key as it is stored: as given, so that {@link ReminderService.cancel} finds it by its start.
 *
 * @throws BadRequestException for one that does not fit, or that has a space at either end.
 */
function sourceKeyOf(input: IReminderScheduleInput): string {
	const sourceKey = boundedText('source key', input.sourceKey, REMINDER_LIMITS.sourceKey);
	if (sourceKey !== input.sourceKey) {
		throw new BadRequestException('The source key of a reminder has no space at either end.');
	}
	return sourceKey;
}

/**
 * The keys that start with a prefix, told apart as the unique index does: `LIKE` alone ignores the case on SQLite,
 * where keys that differ in case only are two. `ESCAPE '!'` is what every database reads alike.
 */
function startingWith(prefix: string): FindOperator<string> {
	const pattern = `${prefix.replace(/[!%_]/g, '!$&')}%`;
	return Raw((column) => `${column} LIKE :pattern ESCAPE '!' AND SUBSTR(${column}, 1, :length) = :prefix`, {
		pattern,
		prefix,
		// In characters, as the databases count them.
		length: Array.from(prefix).length
	});
}

/** The columns a feature's reminder takes from what it asked for, its time and its person aside. */
function contentOf(input: IReminderScheduleInput, person: IReminderPerson) {
	return {
		recipientEmployeeId: person.employeeId,
		recordType: input.record?.recordType ?? null,
		recordId: input.record?.recordId ?? null,
		title: boundedText('title', input.title, REMINDER_LIMITS.title),
		note: input.note ?? null,
		category: boundedText('category', input.category, REMINDER_LIMITS.category),
		source: input.runId ? ReminderSourceEnum.FLOW : ReminderSourceEnum.FEATURE,
		runId: input.runId ?? null
	};
}

type ReminderContent = ReturnType<typeof contentOf>;

function hasContent(row: Reminder, content: ReminderContent): boolean {
	const columns = Object.keys(content) as Array<keyof ReminderContent>;
	return columns.every((column) => (row[column] ?? null) === content[column]);
}

/**
 * The platform's reminders: what answers the `REMINDERS` port for every feature, and what a person does with the
 * reminders they set and receive. `ReminderDeliveryService` sends their notices.
 */
@Injectable()
export class ReminderService implements IReminderScheduler {
	constructor(
		private readonly dataSource: DataSource,
		private readonly people: ReminderPeople,
		private readonly records: ReminderRecords
	) {}

	private get reminders(): Repository<Reminder> {
		return this.dataSource.getRepository(Reminder);
	}

	/** See {@link IReminderScheduler.schedule}. */
	async schedule(input: IReminderScheduleInput): Promise<IReminder> {
		const scope = scopeOf(input);
		const sourceKey = sourceKeyOf(input);
		const remindAt = wholeSecondsOf(input.remindAt);
		const person = await this.people.require(scope, input.recipient);
		const content = contentOf(input, person);
		const asked: ReminderPatch = {
			...content,
			organizationId: scope.organizationId,
			recipientUserId: person.userId,
			remindAt,
			sourceRemindAt: remindAt,
			status: ReminderStatusEnum.PENDING,
			sentAt: null
		};
		const key = { tenantId: scope.tenantId, sourceKey };
		for (let attempt = 0; attempt < SCHEDULE_ATTEMPTS; attempt++) {
			const existing = await this.reminders.findOne({ where: key });
			if (!existing) {
				if (await this.insertUnlessTaken({ ...key, ...asked })) {
					return this.scheduled(key);
				}
				continue;
			}
			const patch = this.changeFor(existing, asked, content);
			if (!patch) {
				return reminderOf(existing);
			}
			const asRead = { id: existing.id, status: existing.status, timesSet: existing.timesSet };
			if ((await updateReminders(this.reminders, asRead, patch)) === 1) {
				return this.scheduled(key);
			}
		}
		throw new ConflictException('The reminder is being changed by others. Schedule it again.');
	}

	/** See {@link IReminderScheduler.cancel}. */
	async cancel(sourceKeyPrefix: string, scope: IReminderCancelScope = {}): Promise<number> {
		const tenantId = tenantOf(scope.tenantId);
		if (!sourceKeyPrefix?.trim()) {
			// Every reminder of the tenant starts with nothing.
			throw new BadRequestException('Cancelling reminders takes the source key they start with.');
		}
		const pending = { tenantId, status: ReminderStatusEnum.PENDING, sourceKey: startingWith(sourceKeyPrefix) };
		return updateReminders(this.reminders, pending, { status: ReminderStatusEnum.CANCELLED, sentAt: null });
	}

	/** The reminders the caller receives and those they set for others, soonest first. */
	async list(caller: IReminderCaller, input: IReminderListInput = {}): Promise<IPagination<IReminder>> {
		const filter: FindOptionsWhere<Reminder> = {};
		if (input.status) {
			filter.status = input.status;
		}
		if (input.recordType) {
			filter.recordType = input.recordType;
		}
		if (input.recordId) {
			filter.recordId = input.recordId;
		}
		const [rows, total] = await this.reminders.findAndCount({
			where: this.ownedBy(caller, filter),
			order: { remindAt: 'ASC', id: 'ASC' },
			take: input.take ?? DEFAULT_PAGE_SIZE,
			skip: input.skip ?? 0
		});
		return { items: rows.map(reminderOf), total };
	}

	/** One reminder of the caller's; anyone else's is not found. */
	async get(caller: IReminderCaller, id: ID): Promise<IReminder> {
		return reminderOf(await this.own(caller, id));
	}

	/**
	 * Sets a reminder: for the caller, or for a colleague when it is about a record the caller may edit. The colleague's
	 * notice names the caller as its sender, so a caller with no employee record can set none for others.
	 *
	 * @throws ForbiddenException for a colleague's reminder about no record, or about one the caller may not edit, or
	 * from a caller who is no employee of the organization.
	 */
	async create(caller: IReminderCaller, input: IReminderCreateInput): Promise<IReminder> {
		const record = this.recordOf(input);
		const recipientUserId = input.recipientUserId ?? caller.userId;
		if (recipientUserId !== caller.userId) {
			await this.assertMayRemindOthers(caller, record);
		}
		if (record) {
			await this.records.assertVisible(caller, record);
		}
		const person = await this.people.require(caller, { userId: recipientUserId });
		const saved = await this.reminders.save(
			this.reminders.create({
				tenantId: caller.tenantId,
				organizationId: caller.organizationId,
				ownerUserId: caller.userId,
				recipientUserId: person.userId,
				recipientEmployeeId: person.employeeId,
				recordType: record?.recordType,
				recordId: record?.recordId,
				remindAt: wholeSecondsOf(input.remindAt),
				title: input.title,
				note: input.note ?? null,
				category: REMINDER_CATEGORY,
				status: ReminderStatusEnum.PENDING,
				source: ReminderSourceEnum.USER
			})
		);
		return reminderOf(saved);
	}

	/**
	 * Changes a reminder of the caller's. Another time snoozes it: it goes out again then, sent before or not. Its text
	 * belongs to the person who set it.
	 */
	async change(caller: IReminderCaller, id: ID, input: IReminderUpdateInput): Promise<IReminder> {
		const reminder = await this.own(caller, id);
		const changesText = input.title !== undefined || input.note !== undefined;
		if (changesText && reminder.ownerUserId !== caller.userId) {
			throw new ForbiddenException('Only the person who set a reminder changes its text.');
		}
		const patch: ReminderPatch = {};
		if (input.title !== undefined) {
			patch.title = input.title;
		}
		if (input.note !== undefined) {
			patch.note = input.note;
		}
		const remindAt = input.remindAt === undefined ? reminder.remindAt : wholeSecondsOf(input.remindAt);
		if (remindAt.getTime() !== reminder.remindAt.getTime()) {
			const timesSet = reminder.timesSet + 1;
			Object.assign(patch, { remindAt, timesSet, status: ReminderStatusEnum.PENDING, sentAt: null });
		}
		if (Object.keys(patch).length === 0) {
			return reminderOf(reminder);
		}
		if (reminder.status === ReminderStatusEnum.CANCELLED) {
			throw new ConflictException('The reminder was cancelled, so it can no longer be changed.');
		}
		const { timesSet } = reminder;
		const asRead = { id: reminder.id, timesSet, status: Not(ReminderStatusEnum.CANCELLED) };
		const changed = await updateReminders(this.reminders, asRead, patch);
		if (changed !== 1) {
			throw new ConflictException('The reminder changed since it was read. Read it again, then change it.');
		}
		return this.get(caller, id);
	}

	/**
	 * Puts a reminder away: the person it is for dismisses it, sent or not; the person who set it for someone else
	 * withdraws it while it waits. One put away before is answered as it is.
	 */
	async dismiss(caller: IReminderCaller, id: ID): Promise<IReminder> {
		const reminder = await this.own(caller, id);
		const isPending = reminder.status === ReminderStatusEnum.PENDING;
		const isSent = reminder.status === ReminderStatusEnum.SENT;
		if (!isPending && !isSent) {
			return reminderOf(reminder);
		}
		const isRecipient = reminder.recipientUserId === caller.userId;
		if (!isRecipient && isSent) {
			throw new ConflictException('The reminder was sent: only the person it was for can dismiss it.');
		}
		const patch: ReminderPatch = {
			status: isRecipient ? ReminderStatusEnum.DISMISSED : ReminderStatusEnum.CANCELLED,
			...(isPending ? { sentAt: null } : {})
		};
		const asRead = { id: reminder.id, status: reminder.status, timesSet: reminder.timesSet };
		const changed = await updateReminders(this.reminders, asRead, patch);
		if (changed !== 1) {
			throw new ConflictException('The reminder changed since it was read. Read it again, then dismiss it.');
		}
		return this.get(caller, id);
	}

	/**
	 * What a feature asking for its reminder again changes of it: everything when it asks for another time, person or
	 * organization, or for one that was cancelled; the text of one that still waits, when that is all that differs;
	 * nothing otherwise, so a snooze and a dismissal stay.
	 */
	private changeFor(existing: Reminder, asked: ReminderPatch, content: ReminderContent): ReminderPatch | null {
		const isSameTime = existing.sourceRemindAt?.getTime() === asked.sourceRemindAt?.getTime();
		const isSamePerson = existing.recipientUserId === asked.recipientUserId;
		const isSameOrganization = existing.organizationId === asked.organizationId;
		const isCancelled = existing.status === ReminderStatusEnum.CANCELLED;
		if (!isSameTime || !isSamePerson || !isSameOrganization || isCancelled) {
			return { ...asked, timesSet: existing.timesSet + 1 };
		}
		const isPending = existing.status === ReminderStatusEnum.PENDING;
		return isPending && !hasContent(existing, content) ? content : null;
	}

	/**
	 * Writes a feature's new reminder.
	 *
	 * @returns False when another process wrote the one of its source key first.
	 */
	private async insertUnlessTaken(row: ReminderPatch): Promise<boolean> {
		try {
			await this.reminders.insert(row as QueryDeepPartialEntity<Reminder>);
			return true;
		} catch (error) {
			if (!isUniqueViolation(error)) {
				throw error;
			}
			return false;
		}
	}

	/** A feature's reminder as it is stored. */
	private async scheduled(key: { tenantId: ID; sourceKey: string }): Promise<IReminder> {
		return reminderOf(await this.reminders.findOneOrFail({ where: key }));
	}

	private async assertMayRemindOthers(caller: IReminderCaller, record: IRecordRef | null): Promise<void> {
		if (!record) {
			throw new ForbiddenException('A reminder for someone else is about a record you may edit.');
		}
		this.records.assertMayEdit(record.recordType);
		const sender = await this.people.find(caller, { userId: caller.userId });
		if (!sender) {
			throw new ForbiddenException('Only an employee of the organization can remind a colleague.');
		}
	}

	private recordOf(input: IReminderCreateInput): IRecordRef | null {
		const { recordType, recordId } = input;
		if (!recordType && !recordId) {
			return null;
		}
		if (!recordType || !recordId) {
			throw new BadRequestException('The record of a reminder is named by its type and its id.');
		}
		return { recordType, recordId };
	}

	/** The caller's own reminders: those they receive, and those they set. */
	private ownedBy(caller: IReminderCaller, filter: FindOptionsWhere<Reminder>): FindOptionsWhere<Reminder>[] {
		const inOrganization = { ...filter, tenantId: caller.tenantId, organizationId: caller.organizationId };
		return [
			{ ...inOrganization, recipientUserId: caller.userId },
			{ ...inOrganization, ownerUserId: caller.userId }
		];
	}

	private async own(caller: IReminderCaller, id: ID): Promise<Reminder> {
		const reminder = await this.reminders.findOne({ where: this.ownedBy(caller, { id }) });
		if (!reminder) {
			throw new NotFoundException('The reminder was not found.');
		}
		return reminder;
	}
}

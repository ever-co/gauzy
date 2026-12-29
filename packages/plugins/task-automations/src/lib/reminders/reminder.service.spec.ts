/**
 * The reminders on a real database (SQLite, the tables of the migration): what a feature schedules and cancels through
 * the port, what the sweep sends and how often, and what a person does with their own.
 */
const mockCaller = {
	tenantId: null as string | null,
	organizationId: null as string | null,
	userId: null as string | null,
	permissions: [] as string[]
};

jest.mock('@gauzy/core', () => jest.requireActual('./testing/reminder-core-double').reminderCoreDouble(mockCaller));

import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, ForbiddenException, Logger, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
	EmployeeNotificationTypeEnum,
	IReminderScheduleInput,
	NotificationDispatchOutcomeEnum,
	RecordTypeScopeEnum,
	ReminderSourceEnum,
	ReminderStatusEnum
} from '@gauzy/contracts';
import { registerNotificationCategories, registerRecordTypes, withdrawNotificationCategories } from '@gauzy/core';
import { ReminderDeliveryService } from './reminder-delivery.service';
import { ReminderPeople } from './reminder-people';
import { ReminderRecords } from './reminder-records';
import { REMINDER_CLAIM_MS } from './reminder.constants';
import { Reminder } from './reminder.entity';
import { IReminderCaller, ReminderService } from './reminder.service';
import {
	addOrganization,
	addPerson,
	addProbe,
	DispatcherDouble,
	IPersonFixture,
	PROBE_ENTITY,
	ReminderDatabase
} from './testing/reminder-database';

const PROBE = 'ReminderProbe';
const VIEW_PROBES = 'REMINDER_PROBE_VIEW';
const EDIT_PROBES = 'REMINDER_PROBE_EDIT';

/** A time in whole seconds, `seconds` from now. */
function fromNow(seconds: number): Date {
	return new Date(Math.floor(Date.now() / 1000) * 1000 + seconds * 1000);
}

describe('reminders', () => {
	const database = new ReminderDatabase();
	let dataSource: DataSource;
	let dispatcher: DispatcherDouble;
	let service: ReminderService;
	let deliveries: ReminderDeliveryService;
	let ada: IPersonFixture;
	/** When what {@link ask} schedules is due: one time per test, so asking twice asks for the same. */
	let dueAt: Date;

	/** The reminders of one process: its own connection and services, and the platform's one dispatcher. */
	function processOver(connection: DataSource) {
		const people = new ReminderPeople(connection);
		const records = new ReminderRecords(connection);
		const sweeper = new ReminderDeliveryService(connection, dispatcher as never, people, records);
		sweeper.onModuleInit();
		return { service: new ReminderService(connection, people, records), deliveries: sweeper };
	}

	/** What a feature schedules from a job, outside any request. */
	function ask(overrides: Partial<IReminderScheduleInput> = {}): IReminderScheduleInput {
		return {
			recipient: { employeeId: ada.employeeId },
			remindAt: dueAt,
			title: 'Renew the contract',
			category: 'reminder',
			sourceKey: 'contract:1:renewal',
			tenantId: ada.tenantId,
			organizationId: ada.organizationId,
			...overrides
		};
	}

	const rows = () => dataSource.getRepository(Reminder).find({ order: { sourceKey: 'ASC' } });
	const rowOf = (id: string | undefined) => dataSource.getRepository(Reminder).findOneByOrFail({ id });
	const callerOf = (person: IPersonFixture): IReminderCaller => ({
		tenantId: person.tenantId,
		organizationId: person.organizationId,
		userId: person.userId
	});
	const requestOf = (person: IPersonFixture | null, permissions: string[] = []) =>
		Object.assign(mockCaller, {
			tenantId: person?.tenantId ?? null,
			organizationId: person?.organizationId ?? null,
			userId: person?.userId ?? null,
			permissions
		});

	/** Lets another process act between what the first one read and its next write. */
	function beforeTheNextWrite(meanwhile: () => Promise<unknown>): void {
		const reminders = dataSource.getRepository(Reminder);
		const write = reminders.update.bind(reminders);
		jest.spyOn(reminders, 'update').mockImplementationOnce(async (...args) => {
			await meanwhile();
			return write(...args);
		});
	}

	beforeAll(() => {
		registerRecordTypes([
			{
				key: PROBE,
				labels: { singular: 'Probe', plural: 'Probes' },
				scope: RecordTypeScopeEnum.ORGANIZATION,
				permissions: { view: [VIEW_PROBES], edit: [EDIT_PROBES] },
				entity: PROBE_ENTITY
			} as never
		]);
		for (const method of ['log', 'warn', 'error'] as const) {
			jest.spyOn(Logger.prototype, method).mockImplementation(() => undefined);
		}
	});

	beforeEach(async () => {
		requestOf(null);
		dueAt = fromNow(-5);
		dataSource = await database.create();
		dispatcher = new DispatcherDouble();
		({ service, deliveries } = processOver(dataSource));
		ada = await addPerson(dataSource, await addOrganization(dataSource));
	});

	afterEach(() => database.closeAll());

	afterAll(() => {
		database.remove();
		jest.restoreAllMocks();
	});

	describe('schedule', () => {
		it('stores a reminder once per source key, however often a feature asks', async () => {
			const first = await service.schedule(ask());
			const second = await service.schedule(ask());

			expect(second.id).toBe(first.id);
			expect(await rows()).toHaveLength(1);
			expect(first).toMatchObject({
				status: ReminderStatusEnum.PENDING,
				source: ReminderSourceEnum.FEATURE,
				recipientUserId: ada.userId,
				recipientEmployeeId: ada.employeeId,
				sentAt: null
			});
		});

		it('stores one when two processes ask at the same time', async () => {
			const other = processOver(await database.connect());

			const [first, second] = await Promise.all([service.schedule(ask()), other.service.schedule(ask())]);

			expect(second.id).toBe(first.id);
			expect(await rows()).toHaveLength(1);
		});

		it('keeps the same key of two tenants apart', async () => {
			const bob = await addPerson(dataSource, await addOrganization(dataSource));

			await service.schedule(ask());
			await service.schedule(
				ask({
					recipient: { userId: bob.userId },
					tenantId: bob.tenantId,
					organizationId: bob.organizationId
				})
			);

			expect((await rows()).map((row) => row.recipientUserId).sort()).toEqual([ada.userId, bob.userId].sort());
		});

		it('takes the tenant and the organization of the request, and refuses to write for another tenant', async () => {
			const bob = await addPerson(dataSource, await addOrganization(dataSource));
			requestOf(ada);

			const set = await service.schedule(ask({ tenantId: undefined, organizationId: undefined }));
			await expect(service.schedule(ask({ tenantId: bob.tenantId }))).rejects.toBeInstanceOf(ForbiddenException);

			expect(set).toMatchObject({ tenantId: ada.tenantId, organizationId: ada.organizationId });
		});

		it('goes out again when the feature moves its date, sent before or not', async () => {
			const first = await service.schedule(ask());
			await deliveries.sweep();
			expect((await rowOf(first.id)).status).toBe(ReminderStatusEnum.SENT);

			const moved = await service.schedule(ask({ remindAt: fromNow(-2) }));
			await deliveries.sweep();

			expect(moved).toMatchObject({ id: first.id, status: ReminderStatusEnum.PENDING, sentAt: null });
			expect(dispatcher.filed).toHaveLength(2);
		});

		it('goes out again when the feature comes back to a person and a time it was sent for', async () => {
			const bob = await addPerson(dataSource, ada);

			for (const { employeeId } of [ada, bob, ada]) {
				await service.schedule(ask({ recipient: { employeeId } }));
				await deliveries.sweep();
			}

			const reminded = dispatcher.filed.map(({ recipients }) => recipients[0].employeeId);
			expect(reminded).toEqual([ada.employeeId, bob.employeeId, ada.employeeId]);
		});

		it('gives nobody the text of a reminder another process turned to someone else meanwhile', async () => {
			const bob = await addPerson(dataSource, ada);
			const other = processOver(await database.connect());
			const forAda = await service.schedule(ask());
			beforeTheNextWrite(() =>
				other.service.schedule(ask({ recipient: { userId: bob.userId }, title: 'For Bob' }))
			);

			await service.schedule(ask({ title: 'For Ada' }));

			expect(await rowOf(forAda.id)).toMatchObject({
				recipientUserId: ada.userId,
				recipientEmployeeId: ada.employeeId,
				title: 'For Ada'
			});
		});

		it('leaves a sent, a dismissed and a snoozed reminder as it is when the feature repeats itself', async () => {
			const tomorrow = fromNow(86_400);
			const sent = await service.schedule(ask({ sourceKey: 'a' }));
			await deliveries.sweep();
			const dismissed = await service.schedule(ask({ sourceKey: 'b' }));
			await service.dismiss(callerOf(ada), dismissed.id as string);
			const snoozed = await service.schedule(ask({ sourceKey: 'c' }));
			await service.change(callerOf(ada), snoozed.id as string, { remindAt: tomorrow });

			for (const sourceKey of ['a', 'b', 'c']) {
				await service.schedule(ask({ sourceKey, title: 'Renew the contract today' }));
			}

			expect(await rowOf(sent.id)).toMatchObject({
				status: ReminderStatusEnum.SENT,
				title: 'Renew the contract'
			});
			expect((await rowOf(dismissed.id)).status).toBe(ReminderStatusEnum.DISMISSED);
			expect(await rowOf(snoozed.id)).toMatchObject({
				status: ReminderStatusEnum.PENDING,
				remindAt: tomorrow,
				title: 'Renew the contract today'
			});
		});

		it('reads a time in text in the zone it states', async () => {
			const set = await service.schedule(ask({ remindAt: '2031-01-04T09:00:00+02:00' }));

			expect(set.remindAt).toEqual(new Date('2031-01-04T07:00:00.000Z'));
		});

		it('marks the reminder of a flow run', async () => {
			const runId = randomUUID();

			expect(await service.schedule(ask({ runId }))).toMatchObject({ source: ReminderSourceEnum.FLOW, runId });
		});

		it('refuses a person no notice can reach, a time that is none and a key that does not fit', async () => {
			const stranger = await addPerson(dataSource, await addOrganization(dataSource));

			const refused = [
				ask({ recipient: { userId: stranger.userId } }),
				ask({ recipient: {} }),
				ask({ remindAt: 'tomorrow' }),
				ask({ remindAt: '2031-01-04T09:00:00' }),
				ask({ remindAt: new Date(Number.NaN) }),
				ask({ sourceKey: 'k'.repeat(161) }),
				ask({ sourceKey: ' ' }),
				ask({ sourceKey: ' contract:1:renewal' }),
				ask({ title: '' }),
				ask({ tenantId: undefined })
			];

			for (const input of refused) {
				await expect(service.schedule(input)).rejects.toBeInstanceOf(BadRequestException);
			}
			expect(await rows()).toEqual([]);
		});
	});

	describe('cancel', () => {
		const statuses = async () =>
			Object.fromEntries((await rows()).map((row) => [row.sourceKey, row.status])) as Record<string, string>;

		it('cancels the pending reminders whose key starts with the prefix, in the tenant only', async () => {
			const bob = await addPerson(dataSource, await addOrganization(dataSource));
			const later = fromNow(3600);
			await service.schedule(ask({ sourceKey: 'contract:1:sent' }));
			await deliveries.sweep();
			await service.schedule(ask({ sourceKey: 'contract:1:renewal', remindAt: later }));
			await service.schedule(ask({ sourceKey: 'contract:1:notice', remindAt: later }));
			await service.schedule(ask({ sourceKey: 'contract:2:renewal', remindAt: later }));
			const elsewhere = await service.schedule({
				...ask({ sourceKey: 'contract:1:renewal', remindAt: later }),
				recipient: { userId: bob.userId },
				tenantId: bob.tenantId,
				organizationId: bob.organizationId
			});

			const cancelled = await service.cancel('contract:1:', { tenantId: ada.tenantId });

			expect(cancelled).toBe(2);
			expect((await rowOf(elsewhere.id)).status).toBe(ReminderStatusEnum.PENDING);
			await dataSource.getRepository(Reminder).delete({ id: elsewhere.id });
			expect(await statuses()).toEqual({
				'contract:1:sent': ReminderStatusEnum.SENT,
				'contract:1:renewal': ReminderStatusEnum.CANCELLED,
				'contract:1:notice': ReminderStatusEnum.CANCELLED,
				'contract:2:renewal': ReminderStatusEnum.PENDING
			});
		});

		it('reads the wildcards of a pattern in a prefix as themselves', async () => {
			await service.schedule(ask({ sourceKey: 'a_b%c!d:1' }));
			await service.schedule(ask({ sourceKey: 'axb-c-d:1' }));

			expect(await service.cancel('a_b%c!d', { tenantId: ada.tenantId })).toBe(1);
			expect(await statuses()).toEqual({
				'a_b%c!d:1': ReminderStatusEnum.CANCELLED,
				'axb-c-d:1': ReminderStatusEnum.PENDING
			});
		});

		it('leaves a key that differs in case only, where the database holds both', async () => {
			await service.schedule(ask({ sourceKey: 'contract:Ab:1' }));
			await service.schedule(ask({ sourceKey: 'contract:aB:1' }));

			expect(await service.cancel('contract:Ab:', { tenantId: ada.tenantId })).toBe(1);
			expect((await statuses())['contract:aB:1']).toBe(ReminderStatusEnum.PENDING);
		});

		it('sends no cancelled reminder, and one the feature schedules again', async () => {
			await service.schedule(ask());
			await service.cancel('contract:1', { tenantId: ada.tenantId });
			await deliveries.sweep();
			expect(dispatcher.filed).toEqual([]);

			await service.schedule(ask());
			await deliveries.sweep();
			expect(dispatcher.filed).toHaveLength(1);
		});

		it('refuses an empty prefix, which every reminder of the tenant starts with', async () => {
			await expect(service.cancel('', { tenantId: ada.tenantId })).rejects.toBeInstanceOf(BadRequestException);
		});
	});

	describe('the sweep', () => {
		it('sends what is due through the notification dispatcher, and nothing before its time', async () => {
			const due = await service.schedule(ask({ note: 'The other side answers within a week.' }));
			await service.schedule(ask({ sourceKey: 'contract:2:renewal', remindAt: fromNow(120) }));

			expect(await deliveries.sweep()).toEqual({ sent: 1, cancelled: 0, failed: 0 });

			expect(dispatcher.filed).toEqual([
				expect.objectContaining({
					category: 'reminder',
					recipients: [{ employeeId: ada.employeeId }],
					record: { recordType: 'Reminder', recordId: due.id },
					title: 'Renew the contract',
					body: 'The other side answers within a week.',
					tenantId: ada.tenantId,
					organizationId: ada.organizationId
				})
			]);
			const stored = await rowOf(due.id);
			expect(stored.status).toBe(ReminderStatusEnum.SENT);
			expect(stored.sentAt).toBeInstanceOf(Date);
		});

		it('sends one notice when two workers sweep at the same time, and none on the next sweep', async () => {
			const other = processOver(await database.connect());
			for (let index = 0; index < 5; index++) {
				await service.schedule(ask({ sourceKey: `contract:${index}` }));
			}
			dispatcher.before = () => new Promise((resolve) => setTimeout(resolve, 5));

			const [one, two] = await Promise.all([deliveries.sweep(), other.deliveries.sweep()]);
			await deliveries.sweep();

			expect(one.sent + two.sent).toBe(5);
			expect(dispatcher.calls).toBe(5);
			expect(dispatcher.filed).toHaveLength(5);
		});

		it('leaves a reminder another sweep has taken up, and takes it over once that sweep must be gone', async () => {
			const due = await service.schedule(ask());
			const reminders = dataSource.getRepository(Reminder);
			await reminders.update({ id: due.id }, { sentAt: fromNow(-10) });
			await deliveries.sweep();
			expect(dispatcher.calls).toBe(0);

			await reminders.update({ id: due.id }, { sentAt: fromNow(-REMINDER_CLAIM_MS / 1000 - 5) });
			await deliveries.sweep();
			expect(dispatcher.filed).toHaveLength(1);
		});

		it('keeps a reminder whose notice failed, sends the others, and sends it on a later sweep', async () => {
			const failing = await service.schedule(ask({ sourceKey: 'a', remindAt: fromNow(-60) }));
			await service.schedule(ask({ sourceKey: 'b' }));
			dispatcher.before = () => {
				dispatcher.before = () => undefined;
				throw new Error('The database is away.');
			};

			expect(await deliveries.sweep()).toEqual({ sent: 1, cancelled: 0, failed: 1 });
			expect((await rowOf(failing.id)).status).toBe(ReminderStatusEnum.PENDING);
			expect((await service.get(callerOf(ada), failing.id as string)).sentAt).toBeNull();

			const claimedBefore = fromNow(-REMINDER_CLAIM_MS / 1000 - 5);
			await dataSource.getRepository(Reminder).update({ id: failing.id }, { sentAt: claimedBefore });
			expect(await deliveries.sweep()).toEqual({ sent: 1, cancelled: 0, failed: 0 });
			expect((await rowOf(failing.id)).status).toBe(ReminderStatusEnum.SENT);
		});

		it('does not count a notice the dispatcher could not file as sent', async () => {
			const due = await service.schedule(ask());
			dispatcher.outcome = NotificationDispatchOutcomeEnum.FAILED;

			expect(await deliveries.sweep()).toEqual({ sent: 0, cancelled: 0, failed: 1 });
			expect((await rowOf(due.id)).status).toBe(ReminderStatusEnum.PENDING);
		});

		it('keeps the time a person snoozed to while the notice of the earlier time goes out', async () => {
			const due = await service.schedule(ask());
			const later = fromNow(3600);
			dispatcher.before = async () => {
				await service.change(callerOf(ada), due.id as string, { remindAt: later });
			};

			await deliveries.sweep();

			expect(await rowOf(due.id)).toMatchObject({ status: ReminderStatusEnum.PENDING, remindAt: later });
		});

		it('reminds the person a feature turned the reminder to after the sweep read it, and not the one before', async () => {
			const bob = await addPerson(dataSource, ada);
			const other = processOver(await database.connect());
			const due = await service.schedule(ask());
			beforeTheNextWrite(() => other.service.schedule(ask({ recipient: { userId: bob.userId } })));

			await deliveries.sweep();
			expect(await rowOf(due.id)).toMatchObject({
				status: ReminderStatusEnum.PENDING,
				recipientUserId: bob.userId
			});
			await deliveries.sweep();

			const reminded = dispatcher.filed.map(({ recipients }) => recipients[0].employeeId);
			expect(reminded).toEqual([bob.employeeId]);
			expect((await rowOf(due.id)).status).toBe(ReminderStatusEnum.SENT);
		});

		it('sends the text and the record as they are when the notice goes out', async () => {
			const recordId = await addProbe(dataSource, ada);
			const erased = { recordType: PROBE, recordId: randomUUID() };
			const record = { recordType: PROBE, recordId };
			const other = processOver(await database.connect());
			await service.schedule(ask({ record: erased }));
			beforeTheNextWrite(() => other.service.schedule(ask({ record, title: 'Renew it today' })));

			await deliveries.sweep();

			expect(dispatcher.filed).toEqual([expect.objectContaining({ record, title: 'Renew it today' })]);
		});

		it('cancels a reminder whose record was deleted, and opens the record of one that is there', async () => {
			const kept = await addProbe(dataSource, ada);
			const deleted = await addProbe(dataSource, ada);
			const erased = await addProbe(dataSource, ada);
			for (const recordId of [kept, deleted, erased]) {
				await service.schedule(ask({ sourceKey: recordId, record: { recordType: PROBE, recordId } }));
			}
			await dataSource.query(`UPDATE "reminder_probe" SET "deletedAt" = datetime('now') WHERE "id" = ?`, [
				deleted
			]);
			await dataSource.query(`DELETE FROM "reminder_probe" WHERE "id" = ?`, [erased]);

			expect(await deliveries.sweep()).toEqual({ sent: 1, cancelled: 2, failed: 0 });

			expect(dispatcher.filed.map(({ record }) => record)).toEqual([{ recordType: PROBE, recordId: kept }]);
			const cancelled = (await rows()).filter((row) => row.status === ReminderStatusEnum.CANCELLED);
			expect(cancelled.map((row) => row.recordId).sort()).toEqual([deleted, erased].sort());
		});

		it('sends the reminder of a record whose type nobody declares, which its feature looks after', async () => {
			await service.schedule(ask({ record: { recordType: 'Unheard', recordId: randomUUID() } }));

			expect((await deliveries.sweep()).sent).toBe(1);
		});

		it('cancels the reminder of a person who left the organization', async () => {
			await service.schedule(ask());
			await dataSource.query(`UPDATE "employee" SET "isActive" = 0`);

			expect(await deliveries.sweep()).toEqual({ sent: 0, cancelled: 1, failed: 0 });
			expect(dispatcher.calls).toBe(0);
		});

		it('sends under the category of the feature, and as a plain reminder once its package is gone', async () => {
			registerNotificationCategories([
				{
					key: 'contract_renewal',
					owner: 'contracts',
					type: EmployeeNotificationTypeEnum.BROADCAST,
					label: 'Contract renewals',
					description: 'Contracts that end soon.'
				}
			]);
			await service.schedule(ask({ sourceKey: 'a', category: 'contract_renewal' }));
			await deliveries.sweep();
			withdrawNotificationCategories('contracts');
			await service.schedule(ask({ sourceKey: 'b', category: 'contract_renewal' }));
			await deliveries.sweep();

			expect(dispatcher.filed.map(({ category }) => category)).toEqual(['contract_renewal', 'reminder']);
		});
	});

	describe('a person', () => {
		let bob: IPersonFixture;

		beforeEach(async () => {
			bob = await addPerson(dataSource, ada);
			requestOf(ada, [VIEW_PROBES]);
		});

		it('sets a reminder for themselves, and is reminded', async () => {
			const set = await service.create(callerOf(ada), { remindAt: fromNow(-1), title: 'Call the bank' });
			await deliveries.sweep();

			expect(set).toMatchObject({
				source: ReminderSourceEnum.USER,
				ownerUserId: ada.userId,
				recipientUserId: ada.userId,
				sourceKey: null
			});
			expect(dispatcher.filed.map(({ title }) => title)).toEqual(['Call the bank']);
		});

		it('reminds a colleague of a record they may edit, and of nothing else', async () => {
			const recordId = await addProbe(dataSource, ada);
			const forBob = { remindAt: fromNow(60), title: 'Look at this', recipientUserId: bob.userId };
			const aboutProbe = { ...forBob, recordType: PROBE, recordId };

			await expect(service.create(callerOf(ada), forBob)).rejects.toBeInstanceOf(ForbiddenException);
			await expect(service.create(callerOf(ada), aboutProbe)).rejects.toBeInstanceOf(ForbiddenException);
			requestOf(ada, [VIEW_PROBES, EDIT_PROBES]);
			expect(await service.create(callerOf(ada), aboutProbe)).toMatchObject({ recipientUserId: bob.userId });
		});

		it('reminds nobody outside their organization, also of a record they may edit', async () => {
			const recordId = await addProbe(dataSource, ada);
			const { organizationId } = await addOrganization(dataSource);
			const stranger = await addPerson(dataSource, { tenantId: ada.tenantId, organizationId });
			requestOf(ada, [VIEW_PROBES, EDIT_PROBES]);

			const forStranger = service.create(callerOf(ada), {
				remindAt: fromNow(60),
				title: 'Look at this',
				recipientUserId: stranger.userId,
				recordType: PROBE,
				recordId
			});

			await expect(forStranger).rejects.toBeInstanceOf(BadRequestException);
			expect(await rows()).toEqual([]);
		});

		it('is named as the sender of a reminder for a colleague, also after they left, and of no other', async () => {
			const recordId = await addProbe(dataSource, ada);
			requestOf(ada, [VIEW_PROBES, EDIT_PROBES]);
			const forBob = (title: string, remindAt: Date) =>
				service.create(callerOf(ada), {
					remindAt,
					title,
					recipientUserId: bob.userId,
					recordType: PROBE,
					recordId
				});
			await service.schedule(ask());
			await service.create(callerOf(ada), { remindAt: fromNow(-4), title: 'Call the bank' });
			await forBob('Look at this', fromNow(-3));
			await deliveries.sweep();
			await forBob('Look again', fromNow(-2));
			await dataSource.query(`UPDATE "employee" SET "isActive" = 0 WHERE "id" = ?`, [ada.employeeId]);
			await deliveries.sweep();

			expect(dispatcher.filed.map(({ title, sentByEmployeeId }) => [title, sentByEmployeeId])).toEqual([
				['Renew the contract', null],
				['Call the bank', null],
				['Look at this', ada.employeeId],
				['Look again', ada.employeeId]
			]);
		});

		it('reminds no colleague without an employee record, which would leave the notice with no sender', async () => {
			const recordId = await addProbe(dataSource, ada);
			requestOf(ada, [VIEW_PROBES, EDIT_PROBES]);
			await dataSource.query(`UPDATE "employee" SET "isActive" = 0 WHERE "id" = ?`, [ada.employeeId]);

			const forBob = service.create(callerOf(ada), {
				remindAt: fromNow(60),
				title: 'Look at this',
				recipientUserId: bob.userId,
				recordType: PROBE,
				recordId
			});

			await expect(forBob).rejects.toBeInstanceOf(ForbiddenException);
			expect(await rows()).toEqual([]);
		});

		it('is reminded only of a record they may see, in their organization', async () => {
			const own = await addProbe(dataSource, ada);
			const elsewhere = await addProbe(dataSource, await addOrganization(dataSource));
			const about = (recordId: string, recordType = PROBE) =>
				service.create(callerOf(ada), { remindAt: fromNow(60), title: 'Look', recordType, recordId });

			await expect(about(elsewhere)).rejects.toBeInstanceOf(NotFoundException);
			await expect(about(own, 'Unheard')).rejects.toBeInstanceOf(BadRequestException);
			expect(await about(own)).toMatchObject({ recordType: PROBE, recordId: own });
			requestOf(ada, []);
			await expect(about(own)).rejects.toBeInstanceOf(NotFoundException);
		});

		it('sees the reminders they receive and set, of every source, and nobody else’s', async () => {
			const recordId = await addProbe(dataSource, ada);
			requestOf(ada, [VIEW_PROBES, EDIT_PROBES]);
			const mine = await service.schedule(ask({ remindAt: fromNow(30) }));
			const forBob = await service.create(callerOf(ada), {
				remindAt: fromNow(10),
				title: 'Look',
				recipientUserId: bob.userId,
				recordType: PROBE,
				recordId
			});
			const bobs = await service.create(callerOf(bob), { remindAt: fromNow(20), title: 'Mine' });

			const listed = await service.list(callerOf(ada));
			const about = await service.list(callerOf(ada), { recordType: PROBE, recordId });

			expect(listed.items.map(({ id }) => id)).toEqual([forBob.id, mine.id]);
			expect(listed.total).toBe(2);
			expect(about.items.map(({ id }) => id)).toEqual([forBob.id]);
			await expect(service.get(callerOf(ada), bobs.id as string)).rejects.toBeInstanceOf(NotFoundException);
			await expect(service.dismiss(callerOf(ada), bobs.id as string)).rejects.toBeInstanceOf(NotFoundException);
		});

		it('snoozes a sent reminder, which then comes again', async () => {
			const sent = await service.schedule(ask());
			await deliveries.sweep();

			await service.change(callerOf(ada), sent.id as string, { remindAt: fromNow(-1) });
			await deliveries.sweep();

			expect(dispatcher.filed).toHaveLength(2);
		});

		it('changes nothing of a reminder its feature turned to someone else meanwhile', async () => {
			const other = processOver(await database.connect());
			const turnedToBob = () => other.service.schedule(ask({ recipient: { userId: bob.userId } }));
			const attempts = [
				(id: string) => service.change(callerOf(ada), id, { remindAt: fromNow(3600) }),
				(id: string) => service.dismiss(callerOf(ada), id)
			];

			for (const attempt of attempts) {
				const { id } = await service.schedule(ask());
				beforeTheNextWrite(turnedToBob);

				await expect(attempt(id as string)).rejects.toBeInstanceOf(ConflictException);
				expect(await rowOf(id)).toMatchObject({
					recipientUserId: bob.userId,
					remindAt: dueAt,
					status: ReminderStatusEnum.PENDING
				});
			}
		});

		it('changes the text of the reminders they set, and only the time of the others', async () => {
			const own = await service.create(callerOf(ada), { remindAt: fromNow(60), title: 'Call the bank' });
			const feature = await service.schedule(ask({ remindAt: fromNow(60) }));

			const changed = await service.change(callerOf(ada), own.id as string, { title: 'Call them', note: '9 am' });

			expect(changed).toMatchObject({ title: 'Call them', note: '9 am' });
			await expect(service.change(callerOf(ada), feature.id as string, { title: 'Mine' })).rejects.toBeInstanceOf(
				ForbiddenException
			);
		});

		it('dismisses their reminder for good, and withdraws one they set for a colleague until it is sent', async () => {
			const recordId = await addProbe(dataSource, ada);
			requestOf(ada, [VIEW_PROBES, EDIT_PROBES]);
			const forBob = (remindAt: Date) =>
				service.create(callerOf(ada), {
					remindAt,
					title: 'Look',
					recipientUserId: bob.userId,
					recordType: PROBE,
					recordId
				});
			const own = await service.schedule(ask());
			const waiting = await forBob(fromNow(60));
			const sent = await forBob(fromNow(-1));
			await service.dismiss(callerOf(ada), own.id as string);
			await deliveries.sweep();

			expect(dispatcher.filed.map(({ recipients }) => recipients[0].employeeId)).toEqual([bob.employeeId]);
			expect((await service.dismiss(callerOf(ada), own.id as string)).status).toBe(ReminderStatusEnum.DISMISSED);
			expect((await service.dismiss(callerOf(ada), waiting.id as string)).status).toBe(
				ReminderStatusEnum.CANCELLED
			);
			await expect(
				service.change(callerOf(ada), waiting.id as string, { remindAt: fromNow(90) })
			).rejects.toBeInstanceOf(ConflictException);
			await expect(service.dismiss(callerOf(ada), sent.id as string)).rejects.toBeInstanceOf(ConflictException);
			expect((await service.dismiss(callerOf(bob), sent.id as string)).status).toBe(ReminderStatusEnum.DISMISSED);
		});
	});
});

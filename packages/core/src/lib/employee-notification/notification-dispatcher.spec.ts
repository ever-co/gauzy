import '../core/entities/internal';

import { AsyncLocalStorage } from 'node:async_hooks';
import { ClsService } from 'nestjs-cls';
import { Global, Logger, Module } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { FindOperator } from 'typeorm';
import {
	BaseEntityEnum,
	EmployeeNotificationTypeEnum,
	IEmployeeNotificationCreateInput,
	INotificationDispatch,
	INotificationDispatcher,
	NotificationDispatchOutcomeEnum
} from '@gauzy/contracts';
import { RequestContext } from '../core/context/request-context';
import { MultiORMEnum } from '../core/utils';
import { InMemoryTenantRepository } from '../core/testing/tenant-isolation/in-memory-tenant-repository';
import {
	asTenantUser,
	createTenantFixture,
	ITenantFixture
} from '../core/testing/tenant-isolation/tenant-isolation.fixtures';
import { EmployeeNotification } from './employee-notification.entity';
import { EmployeeNotificationService } from './employee-notification.service';
import { EmployeeCreateNotificationEventHandler } from './events/handlers/employee-notification.handler';
import { EmployeeCreateNotificationEvent } from './events/employee-notification.event';
import { EmployeeNotificationCreatedEvent } from './events/employee-notification-created.event';
import {
	registeredNotificationCategories,
	registerNotificationCategories,
	withdrawNotificationCategories
} from './notification-category.registry';
import {
	dedupedNotificationIdOf,
	EmployeeNotificationDispatcher,
	NOTIFICATION_DISPATCHER,
	NOTIFICATION_RECEIPT_STALE_CLAIM_MS,
	NotificationDispatcher
} from './notification-dispatcher';

/** The in-memory repository of the tenant-isolation harness, with the column defaults a database fills on insert. */
class NotificationRepository extends InMemoryTenantRepository<EmployeeNotification> {
	constructor() {
		super(new Set(['id', 'tenantId']));
	}

	async save(entity: Partial<EmployeeNotification> | Array<Partial<EmployeeNotification>>) {
		const withDefaults = (row: Partial<EmployeeNotification>) => ({
			isRead: false,
			isArchived: false,
			createdAt: new Date(),
			...row
		});
		if (Array.isArray(entity)) {
			return super.save(entity.map(withDefaults));
		}
		return super.save(withDefaults(entity));
	}
}

type ReceiptRow = Record<string, unknown> & { id: string };

/**
 * The `employee_notification_receipt` table: its primary key refuses a second insert of an id, and its criteria
 * understand the operators the dispatcher states (`IsNull`, `LessThanOrEqual`).
 */
class ReceiptRepository {
	readonly rows = new Map<string, ReceiptRow>();

	async insert(row: ReceiptRow): Promise<void> {
		if (this.rows.has(row.id)) {
			throw Object.assign(new Error('duplicate key value violates unique constraint'), { code: '23505' });
		}
		this.rows.set(row.id, { filedAt: null, ...row });
	}

	async findOne(options: { where: ReceiptRow }): Promise<ReceiptRow | null> {
		const row = this.matching(options.where);
		if (!row) {
			return null;
		}
		return { ...row };
	}

	async update(criteria: ReceiptRow, patch: Record<string, unknown>): Promise<{ affected: number }> {
		const row = this.matching(criteria);
		if (!row) {
			return { affected: 0 };
		}
		Object.assign(row, patch);
		return { affected: 1 };
	}

	async delete(criteria: ReceiptRow): Promise<{ affected: number }> {
		const row = this.matching(criteria);
		if (!row) {
			return { affected: 0 };
		}
		this.rows.delete(row.id);
		return { affected: 1 };
	}

	private matching(criteria: ReceiptRow): ReceiptRow | undefined {
		const row = this.rows.get(criteria.id);
		if (!row) {
			return undefined;
		}
		const matchesEvery = Object.entries(criteria).every(([key, expected]) => matchesValue(row[key], expected));
		if (!matchesEvery) {
			return undefined;
		}
		return row;
	}
}

function matchesValue(actual: unknown, expected: unknown): boolean {
	if (expected instanceof FindOperator) {
		if (expected.type === 'isNull') {
			return actual === null || actual === undefined;
		}
		if (expected.type === 'lessThanOrEqual') {
			return (actual as Date).getTime() <= (expected.value as Date).getTime();
		}
		throw new Error(`ReceiptRepository: unsupported operator "${expected.type}"`);
	}
	if (expected instanceof Date) {
		return actual instanceof Date && actual.getTime() === expected.getTime();
	}
	return actual === expected;
}

const MARIE = 'e0000000-0000-4000-8000-000000000001';
const PAUL = 'e0000000-0000-4000-8000-000000000002';
const MEETING_ID = 'm0000000-0000-4000-8000-000000000001';
const LEAVE_OWNER = '@acme/plugin-leave';

/** A notification service on an in-memory table, with the receiver's settings every kind on. */
function notificationStack() {
	const repository = new NotificationRepository();
	const settings = { findByEmployee: jest.fn().mockResolvedValue({ meeting: true, preferences: {} }) };
	const eventBus = { publish: jest.fn() };
	const service = new EmployeeNotificationService(
		repository as never,
		{} as never,
		settings as never,
		eventBus as never
	);
	// The ORM switch is read from DB_ORM when the module loads; pinned so the suite ignores the local .env.
	Object.defineProperty(service, 'ormType', { value: MultiORMEnum.TypeORM });
	const receipts = new ReceiptRepository();
	const dataSource = { getRepository: () => receipts };
	const employeeNotifications = new EmployeeNotificationDispatcher(service, repository as never, dataSource as never);
	const dispatcher = new NotificationDispatcher(employeeNotifications);
	return { repository, receipts, service, eventBus, employeeNotifications, dispatcher };
}

/** What a row says, without the id and the time the store gave it. */
function contentOf(row: EmployeeNotification): Record<string, unknown> {
	const { id: _id, createdAt: _createdAt, ...content } = row;
	void _id;
	void _createdAt;
	return content;
}

describe('NotificationDispatcher with nothing bound', () => {
	let tenant: ITenantFixture;
	let restore: () => void;

	beforeEach(() => {
		tenant = createTenantFixture();
		({ restore } = asTenantUser(tenant));
		jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
		jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
	});

	afterEach(() => {
		restore();
		withdrawNotificationCategories(LEAVE_OWNER);
		jest.restoreAllMocks();
	});

	/** A meeting notice, as the meeting notifications of the platform file it. */
	function meetingNotice(overrides: Partial<INotificationDispatch> = {}): INotificationDispatch {
		return {
			category: EmployeeNotificationTypeEnum.MEETING,
			recipients: [{ employeeId: MARIE }],
			record: { recordType: BaseEntityEnum.EmployeeAppointment, recordId: MEETING_ID },
			title: 'Invited to "Acme kickoff"',
			body: 'Monday 9:00 to 10:00',
			tenantId: tenant.tenantId,
			organizationId: tenant.organizationId,
			...overrides
		};
	}

	it('files one employee notification per recipient, as the platform files its own today', async () => {
		const today = notificationStack();
		const dispatched = notificationStack();
		const meetingInput: IEmployeeNotificationCreateInput = {
			title: 'Invited to "Acme kickoff"',
			message: 'Monday 9:00 to 10:00',
			type: EmployeeNotificationTypeEnum.MEETING,
			entity: BaseEntityEnum.EmployeeAppointment,
			entityId: MEETING_ID,
			receiverEmployeeId: MARIE,
			organizationId: tenant.organizationId,
			tenantId: tenant.tenantId
		};

		await today.service.create(meetingInput);
		const result = await dispatched.dispatcher.notify(meetingNotice());

		expect(dispatched.repository.all().map(contentOf)).toEqual(today.repository.all().map(contentOf));
		expect(dispatched.repository.all()[0]).not.toHaveProperty('category');
		expect(result).toEqual({
			recipients: [
				{
					employeeId: MARIE,
					notificationId: dispatched.repository.all()[0].id,
					outcome: NotificationDispatchOutcomeEnum.SENT
				}
			]
		});
		expect(dispatched.eventBus.publish).toHaveBeenCalledWith(expect.any(EmployeeNotificationCreatedEvent));
	});

	it('gives a person named twice one notification, and each person their own', async () => {
		const { repository, dispatcher } = notificationStack();

		const result = await dispatcher.notify(
			meetingNotice({ recipients: [{ employeeId: MARIE }, { employeeId: PAUL }, { employeeId: MARIE }] })
		);

		expect(repository.all().map((row) => row.receiverEmployeeId)).toEqual([MARIE, PAUL]);
		expect(result.recipients.map((recipient) => recipient.employeeId)).toEqual([MARIE, PAUL]);
	});

	it('lists a declared category without its plugin loaded, and files its notices as the kind it names', async () => {
		const { repository, dispatcher } = notificationStack();
		registerNotificationCategories([
			{
				key: 'acme-leave.request',
				owner: LEAVE_OWNER,
				type: EmployeeNotificationTypeEnum.MEETING,
				label: 'Leave requests'
			}
		]);

		await dispatcher.notify(meetingNotice({ category: 'acme-leave.request', title: 'Marie asks for Friday off' }));

		expect(registeredNotificationCategories().map((declared) => declared.key)).toEqual(['acme-leave.request']);
		expect(repository.all()).toEqual([
			expect.objectContaining({
				type: EmployeeNotificationTypeEnum.MEETING,
				category: 'acme-leave.request',
				title: 'Marie asks for Friday off'
			})
		]);
	});

	it('refuses a category no loaded package declares, before anything is filed', async () => {
		const { repository, dispatcher } = notificationStack();

		await expect(dispatcher.notify(meetingNotice({ category: 'acme-leave.request' }))).rejects.toThrow(
			'No loaded package declares the notification category "acme-leave.request"'
		);
		expect(repository.all()).toEqual([]);
	});

	it('sends a dedupe key once per person, even after the notification was deleted', async () => {
		const { repository, dispatcher } = notificationStack();
		const notice = meetingNotice({ dedupeKey: 'meeting:reminder:acme-kickoff:15' });

		const first = await dispatcher.notify(notice);
		const second = await dispatcher.notify(notice);
		await repository.softDelete({ receiverEmployeeId: MARIE });
		const third = await dispatcher.notify({ ...notice, recipients: [{ employeeId: MARIE }, { employeeId: PAUL }] });

		const marieId = dedupedNotificationIdOf(tenant.tenantId, notice.dedupeKey, MARIE);
		expect(first.recipients).toEqual([
			{ employeeId: MARIE, notificationId: marieId, outcome: NotificationDispatchOutcomeEnum.SENT }
		]);
		expect(second.recipients).toEqual([
			{ employeeId: MARIE, notificationId: marieId, outcome: NotificationDispatchOutcomeEnum.ALREADY_SENT }
		]);
		expect(third.recipients.map((recipient) => recipient.outcome)).toEqual([
			NotificationDispatchOutcomeEnum.ALREADY_SENT,
			NotificationDispatchOutcomeEnum.SENT
		]);
		expect(repository.all().map((row) => row.receiverEmployeeId)).toEqual([MARIE, PAUL]);
	});

	it('reports as not filed a key another process is still filing, files nothing, and sends it once given back', async () => {
		const { repository, receipts, service, dispatcher } = notificationStack();
		const notice = meetingNotice({ dedupeKey: 'meeting:reminder:acme-kickoff:15' });
		const id = dedupedNotificationIdOf(tenant.tenantId, notice.dedupeKey, MARIE);
		await receipts.insert({ id, tenantId: tenant.tenantId, claimedAt: new Date() });
		const create = jest.spyOn(service, 'create');

		const whileClaimed = await dispatcher.notify(notice);
		const filedWhileClaimed = repository.all().length;
		receipts.rows.delete(id);
		const onceGivenBack = await dispatcher.notify(notice);

		expect(whileClaimed.recipients).toEqual([
			{ employeeId: MARIE, notificationId: null, outcome: NotificationDispatchOutcomeEnum.FAILED }
		]);
		expect(filedWhileClaimed).toBe(0);
		expect(onceGivenBack.recipients).toEqual([
			{ employeeId: MARIE, notificationId: id, outcome: NotificationDispatchOutcomeEnum.SENT }
		]);
		expect(create).toHaveBeenCalledTimes(1);
	});

	it('reports as already sent a key whose other process filed it and has not marked its receipt yet', async () => {
		const { repository, receipts, service, dispatcher } = notificationStack();
		const notice = meetingNotice({ dedupeKey: 'meeting:reminder:acme-kickoff:15' });
		const id = dedupedNotificationIdOf(tenant.tenantId, notice.dedupeKey, MARIE);
		await receipts.insert({ id, tenantId: tenant.tenantId, claimedAt: new Date() });
		await repository.save({ id, tenantId: tenant.tenantId, receiverEmployeeId: MARIE, title: notice.title });
		const create = jest.spyOn(service, 'create');

		const result = await dispatcher.notify(notice);

		expect(result.recipients).toEqual([
			{ employeeId: MARIE, notificationId: id, outcome: NotificationDispatchOutcomeEnum.ALREADY_SENT }
		]);
		expect(create).not.toHaveBeenCalled();
		expect(repository.all()).toHaveLength(1);
	});

	it('files a key sent twice at once a single time, and announces it once', async () => {
		const { repository, eventBus, dispatcher } = notificationStack();
		const notice = meetingNotice({ dedupeKey: 'meeting:reminder:acme-kickoff:15' });

		const results = await Promise.all([dispatcher.notify(notice), dispatcher.notify(notice)]);
		const later = await dispatcher.notify(notice);

		const outcomes = results.map((result) => result.recipients[0].outcome).sort();
		expect(outcomes).toEqual([NotificationDispatchOutcomeEnum.FAILED, NotificationDispatchOutcomeEnum.SENT]);
		expect(later.recipients.map((recipient) => recipient.outcome)).toEqual([
			NotificationDispatchOutcomeEnum.ALREADY_SENT
		]);
		expect(repository.all()).toHaveLength(1);
		expect(eventBus.publish).toHaveBeenCalledTimes(1);
	});

	it('never sends a key again after its notification was deleted for good', async () => {
		const { repository, dispatcher } = notificationStack();
		const notice = meetingNotice({ dedupeKey: 'meeting:reminder:acme-kickoff:15' });

		await dispatcher.notify(notice);
		await repository.delete({ receiverEmployeeId: MARIE });
		const again = await dispatcher.notify(notice);

		expect(again.recipients.map((recipient) => recipient.outcome)).toEqual([
			NotificationDispatchOutcomeEnum.ALREADY_SENT
		]);
		expect(repository.all()).toEqual([]);
	});

	it('gives the claim back when the notification cannot be filed, so a later dispatch of the key sends it', async () => {
		const { repository, service, dispatcher } = notificationStack();
		const notice = meetingNotice({ dedupeKey: 'meeting:reminder:acme-kickoff:15' });
		jest.spyOn(service, 'create').mockRejectedValueOnce(new Error('connection reset'));

		const failed = await dispatcher.notify(notice);
		const retried = await dispatcher.notify(notice);

		expect(failed.recipients.map((recipient) => recipient.outcome)).toEqual([
			NotificationDispatchOutcomeEnum.FAILED
		]);
		expect(retried.recipients.map((recipient) => recipient.outcome)).toEqual([
			NotificationDispatchOutcomeEnum.SENT
		]);
		expect(repository.all()).toHaveLength(1);
	});

	it('files a claim a stopped process left unfiled once it is stale, and leaves a fresh one to its process', async () => {
		const { repository, receipts, dispatcher } = notificationStack();
		const notice = meetingNotice({ dedupeKey: 'meeting:reminder:acme-kickoff:15' });
		const id = dedupedNotificationIdOf(tenant.tenantId, notice.dedupeKey, MARIE);
		await receipts.insert({ id, tenantId: tenant.tenantId, claimedAt: new Date() });

		const whileFresh = await dispatcher.notify(notice);
		receipts.rows.get(id).claimedAt = new Date(Date.now() - NOTIFICATION_RECEIPT_STALE_CLAIM_MS - 1000);
		const onceStale = await dispatcher.notify(notice);

		expect(whileFresh.recipients.map((recipient) => recipient.outcome)).toEqual([
			NotificationDispatchOutcomeEnum.FAILED
		]);
		expect(onceStale.recipients).toEqual([
			{ employeeId: MARIE, notificationId: id, outcome: NotificationDispatchOutcomeEnum.SENT }
		]);
		expect(repository.all().map((row) => row.id)).toEqual([id]);
		expect(receipts.rows.get(id).filedAt).toEqual(expect.any(Date));
	});

	it('reports a person whose notification could not be filed, and still notifies the others', async () => {
		const { repository, dispatcher } = notificationStack();
		const save = repository.save.bind(repository);
		jest.spyOn(repository, 'save').mockImplementation(async (entity) => {
			if ((entity as Partial<EmployeeNotification>).receiverEmployeeId === MARIE) {
				throw new Error('connection reset');
			}
			return save(entity);
		});

		const result = await dispatcher.notify(
			meetingNotice({ recipients: [{ employeeId: MARIE }, { employeeId: PAUL }] })
		);

		expect(result.recipients).toEqual([
			{ employeeId: MARIE, notificationId: null, outcome: NotificationDispatchOutcomeEnum.FAILED },
			expect.objectContaining({ employeeId: PAUL, outcome: NotificationDispatchOutcomeEnum.SENT })
		]);
		expect(repository.all().map((row) => row.receiverEmployeeId)).toEqual([PAUL]);
	});

	it('leaves the platform notices of today as they were: an event files the same row, with no category', async () => {
		const { repository, service } = notificationStack();
		const mention: IEmployeeNotificationCreateInput = {
			title: 'Paul mentioned you on the Task "Acme launch"',
			type: EmployeeNotificationTypeEnum.MENTION,
			entity: BaseEntityEnum.Task,
			entityId: 'k0000000-0000-4000-8000-000000000001',
			receiverEmployeeId: MARIE,
			sentByEmployeeId: PAUL,
			organizationId: tenant.organizationId,
			tenantId: tenant.tenantId
		};

		await new EmployeeCreateNotificationEventHandler(service).handle(new EmployeeCreateNotificationEvent(mention));

		const [row] = repository.all();
		expect(contentOf(row)).toEqual({
			...mention,
			tenant: { id: tenant.tenantId },
			isRead: false,
			isArchived: false
		});
		expect(row).not.toHaveProperty('category');
	});
});

describe('NotificationDispatcher outside a request', () => {
	const TENANT_ID = 't0000000-0000-4000-8000-000000000009';
	const ORGANIZATION_ID = 'o0000000-0000-4000-8000-000000000009';
	const originalClsService = RequestContext['clsService'];

	// The request context store the API's middleware sets up, with no request in it.
	beforeAll(() => RequestContext.setClsService(new ClsService(new AsyncLocalStorage())));
	afterAll(() => RequestContext.setClsService(originalClsService));

	beforeEach(() => {
		jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
		jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
	});

	afterEach(() => jest.restoreAllMocks());

	it("files a notice a job sends in the notice's own tenant and organization", async () => {
		const { repository, dispatcher } = notificationStack();

		const result = await dispatcher.notify({
			category: EmployeeNotificationTypeEnum.MEETING,
			recipients: [{ employeeId: MARIE }],
			record: { recordType: BaseEntityEnum.EmployeeAppointment, recordId: MEETING_ID },
			title: 'Acme kickoff starts in 15 minutes',
			tenantId: TENANT_ID,
			organizationId: ORGANIZATION_ID
		});

		expect(result.recipients.map((recipient) => recipient.outcome)).toEqual([NotificationDispatchOutcomeEnum.SENT]);
		expect(repository.all()).toEqual([
			expect.objectContaining({
				tenantId: TENANT_ID,
				tenant: { id: TENANT_ID },
				organizationId: ORGANIZATION_ID,
				receiverEmployeeId: MARIE
			})
		]);
	});
});

describe('NotificationDispatcher with a dispatcher bound', () => {
	const notice: INotificationDispatch = {
		category: EmployeeNotificationTypeEnum.MEETING,
		recipients: [{ employeeId: MARIE }],
		record: { recordType: BaseEntityEnum.EmployeeAppointment, recordId: MEETING_ID },
		title: 'Invited to "Acme kickoff"',
		tenantId: 't0000000-0000-4000-8000-000000000001',
		organizationId: 'o0000000-0000-4000-8000-000000000001'
	};
	const answer = {
		recipients: [{ employeeId: MARIE, notificationId: 'n1', outcome: NotificationDispatchOutcomeEnum.SENT }]
	};

	/** Where a feature injects the dispatcher from: the core's notification module, which imports no plugin. */
	function notificationsModule(employeeNotifications: INotificationDispatcher) {
		@Module({
			providers: [
				NotificationDispatcher,
				{ provide: EmployeeNotificationDispatcher, useValue: employeeNotifications }
			],
			exports: [NotificationDispatcher]
		})
		class Notifications {}
		return Notifications;
	}

	it('takes a binding the installation makes in its global composition module', async () => {
		const bound: INotificationDispatcher = { notify: jest.fn().mockResolvedValue(answer) };
		const employeeNotifications = { notify: jest.fn() };
		@Global()
		@Module({
			providers: [{ provide: NOTIFICATION_DISPATCHER, useValue: bound }],
			exports: [NOTIFICATION_DISPATCHER]
		})
		class Composition {}

		const module = await Test.createTestingModule({
			imports: [Composition, notificationsModule(employeeNotifications)]
		}).compile();
		await module.get(NotificationDispatcher).notify(notice);

		expect(bound.notify).toHaveBeenCalledWith(notice);
		expect(employeeNotifications.notify).not.toHaveBeenCalled();
	});

	it("does not see a binding kept in a plugin's own module, and sends through employee notifications", async () => {
		const bound: INotificationDispatcher = { notify: jest.fn().mockResolvedValue(answer) };
		const employeeNotifications = { notify: jest.fn().mockResolvedValue(answer) };
		@Module({
			providers: [{ provide: NOTIFICATION_DISPATCHER, useValue: bound }],
			exports: [NOTIFICATION_DISPATCHER]
		})
		class AcmePlugin {}

		const module = await Test.createTestingModule({
			imports: [AcmePlugin, notificationsModule(employeeNotifications)]
		}).compile();
		await module.get(NotificationDispatcher).notify(notice);

		expect(bound.notify).not.toHaveBeenCalled();
		expect(employeeNotifications.notify).toHaveBeenCalledWith(notice);
	});

	it('hands the notice to the bound dispatcher, and the core files nothing', async () => {
		const bound: INotificationDispatcher = { notify: jest.fn().mockResolvedValue(answer) };
		const employeeNotifications = { notify: jest.fn() };

		const result = await new NotificationDispatcher(employeeNotifications as never, bound).notify(notice);

		expect(result).toBe(answer);
		expect(bound.notify).toHaveBeenCalledWith(notice);
		expect(employeeNotifications.notify).not.toHaveBeenCalled();
	});

	it('is resolved by Nest with or without a binding of the token', async () => {
		const employeeNotifications = { notify: jest.fn().mockResolvedValue(answer) };
		const bound: INotificationDispatcher = { notify: jest.fn().mockResolvedValue(answer) };
		const unboundModule = await Test.createTestingModule({
			providers: [
				NotificationDispatcher,
				{ provide: EmployeeNotificationDispatcher, useValue: employeeNotifications }
			]
		}).compile();
		const boundModule = await Test.createTestingModule({
			providers: [
				NotificationDispatcher,
				{ provide: EmployeeNotificationDispatcher, useValue: employeeNotifications },
				{ provide: NOTIFICATION_DISPATCHER, useValue: bound }
			]
		}).compile();

		await unboundModule.get(NotificationDispatcher).notify(notice);
		expect(employeeNotifications.notify).toHaveBeenCalledTimes(1);

		await boundModule.get(NotificationDispatcher).notify(notice);
		expect(bound.notify).toHaveBeenCalledTimes(1);
		expect(employeeNotifications.notify).toHaveBeenCalledTimes(1);
	});
});

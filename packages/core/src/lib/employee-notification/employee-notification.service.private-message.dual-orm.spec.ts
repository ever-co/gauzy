import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BaseEntityEnum, EmployeeNotificationTypeEnum, PermissionsEnum } from '@gauzy/contracts';

/**
 * The text of a private message is read by the person it was sent to, and by nobody else.
 *
 * A chat message is announced with its first 80 characters in the title of the notice. The chat keeps everybody out of
 * a conversation they are not in, but a CHANGE_SELECTED_EMPLOYEE holder reads the notices of the whole tenant, and with
 * them read the start of every private message.
 *
 * The real service runs over each ORM in turn, on one better-sqlite3 database that TypeORM created from the platform's
 * mapping. The entities are imported in a registry kept open while both ORMs read (see `dual-orm-mapping-parity.spec.ts`),
 * so the answers are collected there and asserted below.
 */

const TIMEOUT = 15 * 60 * 1000;

const TENANT = '6b000000-0000-4000-8000-000000000001';
const ORGANIZATION = '6b000000-0000-4000-8000-000000000002';
const ANNA = '6b000000-0000-4000-8000-00000000000a';
const BEN = '6b000000-0000-4000-8000-00000000000b';
const ADMIN = '6b000000-0000-4000-8000-00000000000c';

const idOf = (index: number) => `6b000000-0000-4000-8000-0000000001${String(index).padStart(2, '0')}`;

const DIRECT = 'Anna Reed sent you a message: see you at 9';
const NOTICES = {
	direct: { id: idOf(1), entity: BaseEntityEnum.ChatMessage, receiver: BEN, title: DIRECT },
	group: {
		id: idOf(2),
		entity: BaseEntityEnum.ChatMessage,
		receiver: BEN,
		title: 'Anna Reed wrote in your group Q1: launch: the draft is late'
	},
	thread: {
		id: idOf(3),
		entity: BaseEntityEnum.ChatMessage,
		receiver: BEN,
		title: 'Anna Reed replied in a thread you follow in #general: agreed'
	},
	mention: {
		id: idOf(4),
		entity: BaseEntityEnum.ChatMessage,
		receiver: BEN,
		title: 'Anna Reed mentioned you in general'
	},
	task: { id: idOf(5), entity: BaseEntityEnum.Task, receiver: BEN, title: 'Task assigned: fix the login' },
	order: {
		id: idOf(7),
		// The record type of a plugin, which the platform's own list does not hold.
		entity: 'PurchaseOrder' as BaseEntityEnum,
		receiver: BEN,
		title: 'Order approved: PO-12'
	},
	toAdmin: {
		id: idOf(6),
		entity: BaseEntityEnum.ChatMessage,
		receiver: ADMIN,
		title: 'Ben Cole sent you a message: hello'
	}
};
type NoticeName = keyof typeof NOTICES;
const NAMES = Object.keys(NOTICES) as NoticeName[];

const STORED = Object.fromEntries(NAMES.map((name) => [name, NOTICES[name].title]));
const WITHOUT_QUOTES = {
	...STORED,
	direct: 'Anna Reed sent you a message',
	group: 'Anna Reed wrote in your group Q1',
	thread: 'Anna Reed replied in a thread you follow in #general'
};

/** Who reads: the employee of the account, and whether it reads other people's notices. */
interface IReader {
	employeeId: string | null;
	readsEveryone: boolean;
}
const READERS = {
	admin: { employeeId: ADMIN, readsEveryone: true },
	adminWithoutEmployee: { employeeId: null, readsEveryone: true },
	ben: { employeeId: BEN, readsEveryone: false }
} satisfies Record<string, IReader>;
type ReaderName = keyof typeof READERS;

/** Every way to ask for the title alone, also with a relation or with an empty value. */
const SELECTIONS: Record<string, object> = {
	names: { select: ['title'] },
	columns: { select: { title: true } },
	withId: { select: { id: true, title: true } },
	withRelation: { select: { title: true, tenant: { name: true } }, relations: { tenant: true } },
	emptyValue: { select: { title: '' } },
	aliased: { select: { 'e0.title': true } },
	message: { select: { message: true } }
};

/** Every way to filter by a title. TypeORM refuses the last five. */
const conditionsOn = (title: string): Record<string, object> => ({
	column: { title },
	or: { $or: [{ title }] },
	and: { $and: [{ title }] },
	not: { $not: { title } },
	aliased: { 'e0.title': title },
	aliasedInRelation: { receiverEmployee: { 'e0.title': title } }
});

/** Every way to sort by the title. */
const ORDERS: Record<string, object> = {
	column: { title: 'DESC' },
	emptyValue: { title: '' },
	aliased: { 'e0.title': 'DESC' }
};

/** The platform answers no current employee for somebody who may act for others. */
function currentEmployeeOf(reader: IReader): string | null {
	if (reader.readsEveryone) {
		return null;
	}
	return reader.employeeId;
}

interface IAnswers {
	list: Record<string, string>;
	page: Record<string, string>;
	single: Record<string, string>;
	titlesOnly: string[];
	ownTitleOnly: string[];
	bodies: Record<string, string | null>;
	guessedInList: string[];
	guessedCount: number;
	guessedById: boolean;
	ownTitleInList: string[];
	taskTitleCount: number;
	byTitle: string[];
	byTitleOfBen: string[];
	removed: string;
	recovered: string;
	relabelled: string;
	relabelledWhileRemoved: boolean;
	ownInListOfReceivers: string[] | 'refused';
	otherRecords: Record<string, string[] | 'refused'>;
	recordsAsMikroOrmReadsThem: Record<string, string[] | 'refused'>;
	pageWhileOneArrives: string[];
	removesNoticeOfAdmin: boolean;
	restoresNoticeOfAdmin: boolean;
	storedAfterwards: Record<string, string>;
	selections: Record<string, any[]>;
	rightGuesses: Record<string, string[] | 'refused'>;
	wrongGuesses: Record<string, string[] | 'refused'>;
	orders: Record<string, string[] | 'refused'>;
}

const nameOf = (id: string) => NAMES.find((name) => NOTICES[name].id === id) as string;
const byName = <V>(rows: any[], valueOf: (row: any) => V): Record<string, V> =>
	Object.fromEntries(rows.map((row) => [nameOf(row.id), valueOf(row)]));
const titlesOf = (rows: any[]) => byName<string>(rows, (row) => row.title);
const namesOf = (rows: any[]) => rows.map((row) => nameOf(row.id));
const isAllowed = (action: Promise<unknown>) =>
	action.then(
		() => true,
		() => false
	);

/** What each of the reads answers. */
async function answersOf<A>(
	finds: Record<string, object>,
	read: (find: object) => Promise<A>
): Promise<Record<string, A>> {
	const answers: Record<string, A> = {};
	for (const [form, find] of Object.entries(finds)) {
		answers[form] = await read(find);
	}
	return answers;
}

/** Runs a read, with a newer notice that arrives right after its first statement. */
type WhileOneArrives = <A>(read: () => Promise<A>) => Promise<A>;

async function readAs(
	service: any,
	reader: IReader,
	stored: () => Promise<any[]>,
	whileOneArrives: WhileOneArrives
): Promise<IAnswers> {
	// From the registry the service was read in, so that it knows the operator.
	const { In, Not } = require('typeorm');
	const own = Object.values(NOTICES).find((notice) => notice.receiver === reader.employeeId) ?? NOTICES.direct;
	const readable = reader.readsEveryone
		? NAMES
		: NAMES.filter((name) => NOTICES[name].receiver === reader.employeeId);
	const single: Record<string, string> = {};
	for (const name of readable) {
		single[name] = (await service.findOneByIdString(NOTICES[name].id)).title;
	}

	const list = await service.findAll({ where: {} });
	const guess = { where: { title: DIRECT } };
	const listed = (find: object): Promise<string[] | 'refused'> =>
		service.findAll({ where: {}, ...find }).then(
			(page: any) => namesOf(page.items),
			() => 'refused'
		);
	const relabel = async (): Promise<string> => {
		await service.update(NOTICES.direct.id, { entity: BaseEntityEnum.Task, entityId: idOf(99), isRead: true });
		return (await service.findOneByIdString(NOTICES.direct.id, { withDeleted: true })).title;
	};
	const directOnly = { id: NOTICES.direct.id, receiverEmployeeId: BEN };
	return {
		list: titlesOf(list.items),
		page: titlesOf((await service.paginate({ where: {}, take: 20 })).items),
		single,
		titlesOnly: (await service.findAll({ where: {}, select: { title: true } })).items
			.map((row: any) => row.title)
			.sort(),
		ownTitleOnly: await service
			.findAll({ where: { receiverEmployeeId: reader.employeeId ?? BEN }, select: { title: true, entity: true } })
			.then((page: any) => page.items.map((row: any) => row.title).sort()),
		bodies: byName<string | null>(list.items, (row) => row.message),
		guessedInList: namesOf((await service.findAll(guess)).items),
		guessedCount: await service.countBy({ title: DIRECT }),
		guessedById: await isAllowed(service.findOneByIdString(NOTICES.direct.id, guess)),
		ownTitleInList: namesOf((await service.findAll({ where: { title: own.title } })).items),
		taskTitleCount: await service.countBy({ title: NOTICES.task.title }),
		byTitle: namesOf((await service.findAll({ where: {}, order: { title: 'DESC', createdAt: 'ASC' } })).items),
		byTitleOfBen: namesOf(
			(await service.findAll({ where: { receiverEmployeeId: BEN }, order: { title: 'DESC' } })).items
		),
		ownInListOfReceivers: await listed({
			where: {
				title: own.title,
				entity: BaseEntityEnum.ChatMessage,
				receiverEmployeeId: In([reader.employeeId ?? BEN])
			}
		}),
		otherRecords: await answersOf(
			{
				ofPlugin: { entity: NOTICES.order.entity, title: NOTICES.order.title },
				listed: { entity: In([BaseEntityEnum.Task, BaseEntityEnum.ChatMessage]), title: NOTICES.task.title },
				excluded: { entity: Not(BaseEntityEnum.Comment), title: NOTICES.task.title },
				guessed: { entity: In([BaseEntityEnum.Task, BaseEntityEnum.ChatMessage]), title: DIRECT }
			},
			(where) => listed({ where })
		),
		recordsAsMikroOrmReadsThem: await answersOf(
			{
				listed: { entity: { $in: [BaseEntityEnum.Task] }, title: NOTICES.task.title },
				own: { receiverEmployeeId: { $in: [reader.employeeId] }, title: own.title },
				guessed: { entity: { $in: [BaseEntityEnum.ChatMessage] }, title: DIRECT }
			},
			(where) => listed({ where })
		),
		pageWhileOneArrives: await whileOneArrives(() =>
			service.findAll({ where: {}, select: { title: true }, order: { createdAt: 'DESC' }, take: 1 })
		).then((page: any) => page.items.map((row: any) => row.title)),
		relabelled: await relabel(),
		removed: (await service.softRemove(NOTICES.direct.id)).title,
		relabelledWhileRemoved: await isAllowed(relabel()),
		recovered: (await service.softRecover(NOTICES.direct.id)).title,
		removesNoticeOfAdmin: await isAllowed(service.softRemove(NOTICES.toAdmin.id)),
		restoresNoticeOfAdmin: await isAllowed(service.softRecover(NOTICES.toAdmin.id)),
		storedAfterwards: titlesOf(await stored()),
		selections: await answersOf(SELECTIONS, async (find) => {
			const page = await service.findAll({ where: directOnly, ...find }).catch(() => ({ items: [] }));
			return page.items.map((row: any) => ({ ...row }));
		}),
		rightGuesses: await answersOf(conditionsOn(DIRECT), (where) => listed({ where })),
		wrongGuesses: await answersOf(conditionsOn('Anna Reed sent you a message: no'), (where) => listed({ where })),
		orders: await answersOf(ORDERS, (order) => listed({ order }))
	};
}

type Answers = Record<ReaderName, IAnswers>;

async function readThroughBothOrms(): Promise<Record<string, Answers>> {
	const previous = process.env.DB_ORM;
	process.env.DB_ORM = 'mikro-orm';
	const database = join(tmpdir(), `private-message-${process.pid}-${Date.now()}.sqlite`);
	const answers: Record<string, Answers> = {};

	try {
		await jest.isolateModulesAsync(async () => {
			const { coreEntities } = require('../core/entities');
			const { DataSource } = require('typeorm');
			const { MikroORM, EntityCaseNamingStrategy } = require('@mikro-orm/core');
			const { BetterSqliteDriver } = require('@mikro-orm/better-sqlite');
			const { SoftDeleteHandler } = require('mikro-orm-soft-delete');
			const { MIKRO_ORM_AUTO_JOIN_REFS_FOR_FILTERS } = require('@gauzy/config');
			const { CrudService } = require('../core/crud/crud.service');
			const { TenantAwareCrudService } = require('../core/crud/tenant-aware-crud.service');
			const { RequestContext } = require('../core/context/request-context');
			const { MikroOrmBaseEntityRepository } = require('../core/repository/mikro-orm-base-entity.repository');
			const { MultiORMEnum } = require('../core/utils');
			const { Tenant } = require('../tenant/tenant.entity');
			const { EmployeeNotification } = require('./employee-notification.entity');
			const { EmployeeNotificationService } = require('./employee-notification.service');

			const dataSource = new DataSource({
				type: 'better-sqlite3',
				database,
				entities: coreEntities,
				synchronize: true,
				migrationsRun: false,
				logging: false
			});
			await dataSource.initialize();
			const orm = await MikroORM.init({
				driver: BetterSqliteDriver,
				dbName: database,
				entities: coreEntities,
				persistOnCreate: true,
				extensions: [SoftDeleteHandler],
				autoJoinRefsForFilters: MIKRO_ORM_AUTO_JOIN_REFS_FOR_FILTERS,
				namingStrategy: EntityCaseNamingStrategy,
				allowGlobalContext: true,
				discovery: { warnWhenNoEntities: false }
			});

			try {
				// The people and the messages the notices name are not what this suite is about.
				await dataSource.query('PRAGMA foreign_keys = OFF');
				await dataSource.getRepository(Tenant).insert([{ id: TENANT, name: 'Private messages' }]);
				await dataSource.getRepository(EmployeeNotification).insert(
					NAMES.map((name, index) => ({
						id: NOTICES[name].id,
						tenantId: TENANT,
						organizationId: ORGANIZATION,
						entity: NOTICES[name].entity,
						entityId: idOf(50 + index),
						type: EmployeeNotificationTypeEnum.MESSAGE,
						title: NOTICES[name].title,
						message: `Body of ${name}`,
						receiverEmployeeId: NOTICES[name].receiver,
						sentByEmployeeId: ANNA,
						createdAt: new Date(Date.UTC(2026, 0, 1 + index))
					}))
				);
				const stored = () => dataSource.query('SELECT "id", "title" FROM "employee_notification"');
				const whileOneArrives: WhileOneArrives = async (read) => {
					const notices = dataSource.getRepository(EmployeeNotification);
					const arriving = {
						id: idOf(20),
						tenantId: TENANT,
						organizationId: ORGANIZATION,
						entity: BaseEntityEnum.Task,
						entityId: idOf(70),
						type: EmployeeNotificationTypeEnum.MESSAGE,
						title: 'Task assigned: just now',
						receiverEmployeeId: BEN,
						createdAt: new Date(Date.UTC(2026, 5, 1))
					};
					const { findAll } = TenantAwareCrudService.prototype;
					jest.spyOn(TenantAwareCrudService.prototype, 'findAll').mockImplementationOnce(async function (
						this: any,
						...find: any[]
					) {
						const page = await findAll.apply(this, find);
						await notices.insert(arriving);
						return page;
					});
					try {
						return await read();
					} finally {
						await notices.delete(arriving.id);
					}
				};

				for (const ormType of [MultiORMEnum.TypeORM, MultiORMEnum.MikroORM]) {
					jest.spyOn(CrudService.prototype, 'ormType', 'get').mockReturnValue(ormType);
					const collected = {} as Answers;
					for (const name of Object.keys(READERS) as ReaderName[]) {
						const reader: IReader = READERS[name];
						jest.spyOn(RequestContext, 'currentUser').mockReturnValue({
							tenantId: TENANT,
							lastOrganizationId: ORGANIZATION,
							employeeId: reader.employeeId
						});
						jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(TENANT);
						jest.spyOn(RequestContext, 'currentEmployeeId').mockReturnValue(currentEmployeeOf(reader));
						jest.spyOn(RequestContext, 'hasPermission').mockImplementation(
							(permission) =>
								reader.readsEveryone && permission === PermissionsEnum.CHANGE_SELECTED_EMPLOYEE
						);
						const service = new EmployeeNotificationService(
							dataSource.getRepository(EmployeeNotification),
							new MikroOrmBaseEntityRepository(orm.em.fork(), EmployeeNotification),
							{} as never,
							{ publish: jest.fn() } as never
						);
						collected[name] = await readAs(service, reader, stored, whileOneArrives);
					}
					answers[ormType] = collected;
				}
			} finally {
				jest.restoreAllMocks();
				await orm.close(true);
				await dataSource.destroy();
			}
		});
	} finally {
		if (previous === undefined) delete process.env.DB_ORM;
		else process.env.DB_ORM = previous;
		for (const file of [database, `${database}-wal`, `${database}-shm`]) {
			rmSync(file, { force: true });
		}
	}
	return answers;
}

describe('EmployeeNotificationService shows the text of a private message to its receiver only', () => {
	let answers: Record<string, Answers>;

	beforeAll(async () => {
		answers = await readThroughBothOrms();
	}, TIMEOUT);

	describe.each(['typeorm', 'mikro-orm'])('on %s', (ormType) => {
		const of = (reader: ReaderName) => answers[ormType][reader];

		it('leaves the text out for somebody who reads the notices of others', () => {
			const { list, page, single } = of('admin');
			expect(list).toEqual(WITHOUT_QUOTES);
			expect(page).toEqual(WITHOUT_QUOTES);
			expect(single).toEqual(WITHOUT_QUOTES);
		});

		it('leaves it out of every private message for an account without an employee', () => {
			const expected = { ...WITHOUT_QUOTES, toAdmin: 'Ben Cole sent you a message' };
			expect(of('adminWithoutEmployee').list).toEqual(expected);
			expect(of('adminWithoutEmployee').single).toEqual(expected);
		});

		it('leaves the receiver everything', () => {
			const { toAdmin, ...received } = STORED;
			expect(toAdmin).toBeDefined();
			expect(of('ben').list).toEqual(received);
			expect(of('ben').page).toEqual(received);
			expect(of('ben').single).toEqual(received);
			expect(of('ben').titlesOnly).toEqual(Object.values(received).sort());
			expect(of('ben').ownTitleOnly).toEqual(Object.values(received).sort());
			expect(of('admin').ownTitleOnly).toEqual([toAdmin]);
			expect(of('ben').guessedInList).toEqual(['direct']);
			expect(of('ben').guessedCount).toBe(1);
		});

		it('leaves the text out when only the title is asked for', () => {
			expect(of('admin').titlesOnly).toEqual(Object.values(WITHOUT_QUOTES).sort());
		});

		it('leaves the body of such a notice out, and keeps the others', () => {
			const { task, order, toAdmin, ...quoting } = of('admin').bodies;
			expect(task).toBe('Body of task');
			expect(order).toBe('Body of order');
			expect(toAdmin).toBe('Body of toAdmin');
			expect(Object.values(quoting).every((body) => body === null)).toBe(true);
		});

		it('does not confirm a guess of the text', () => {
			for (const reader of ['admin', 'adminWithoutEmployee'] as const) {
				expect(of(reader).guessedInList).toEqual([]);
				expect(of(reader).guessedCount).toBe(0);
				expect(of(reader).guessedById).toBe(false);
			}
		});

		it('answers a right guess like a wrong one, whatever form the filter takes', () => {
			for (const reader of ['admin', 'adminWithoutEmployee'] as const) {
				expect(of(reader).rightGuesses).toEqual(of(reader).wrongGuesses);
			}
		});

		it('gives the columns that were asked for, without the text', () => {
			for (const form of ['names', 'columns', 'withId', 'withRelation']) {
				const [own] = of('ben').selections[form];
				expect(own.title).toBe(DIRECT);
				expect(of('admin').selections[form]).toEqual([{ ...own, title: 'Anna Reed sent you a message' }]);
			}
			expect(JSON.stringify(of('admin').selections)).not.toContain('see you at 9');
			expect(of('admin').selections.message).toEqual([expect.objectContaining({ message: null })]);
			expect(of('ben').selections.message).toEqual([expect.objectContaining({ message: 'Body of direct' })]);
		});

		it('still finds a notice by its title where the reader may read it', () => {
			expect(of('admin').ownTitleInList).toEqual(['toAdmin']);
			expect(of('admin').taskTitleCount).toBe(1);
			expect(of('ben').taskTitleCount).toBe(1);
		});

		it('never sorts by the title of somebody else, whatever form the order takes', () => {
			const { emptyValue, aliased, column } = of('admin').orders;
			expect(emptyValue).toEqual(column);
			expect(aliased).toEqual(column);
		});

		it('sorts by the title only where the reader may read all of them', () => {
			const oldestFirst = NAMES;
			const byStoredTitle = NAMES.filter((name) => NOTICES[name].receiver === BEN).sort((a, b) =>
				STORED[b].localeCompare(STORED[a])
			);
			expect(of('admin').byTitle).toEqual(oldestFirst);
			expect(of('ben').byTitleOfBen).toEqual(byStoredTitle);
		});

		it('leaves the text out when a notice is removed or restored, and keeps it stored', () => {
			expect(of('admin').removed).toBe('Anna Reed sent you a message');
			expect(of('admin').recovered).toBe('Anna Reed sent you a message');
			expect(of('ben').recovered).toBe(DIRECT);
			for (const reader of ['admin', 'adminWithoutEmployee', 'ben'] as const) {
				expect(of(reader).storedAfterwards).toEqual(STORED);
			}
		});

		it('keeps the notice of a private message about that message', () => {
			expect(of('admin').relabelled).toBe('Anna Reed sent you a message');
			expect(of('admin').relabelledWhileRemoved).toBe(false);
			expect(of('admin').recovered).toBe('Anna Reed sent you a message');
			expect(of('ben').relabelled).toBe(DIRECT);
		});

		it('finds the notices of other records by their title, however the record is named', () => {
			for (const reader of ['admin', 'adminWithoutEmployee'] as const) {
				expect(of(reader).otherRecords).toEqual({
					ofPlugin: ['order'],
					listed: ['task'],
					excluded: ['task'],
					guessed: []
				});
			}
		});

		it('applies the same rule to the operators that MikroORM alone reads', () => {
			const { listed, own, guessed } = of('admin').recordsAsMikroOrmReadsThem;
			const isMikroOrm = ormType === 'mikro-orm';
			expect(guessed).not.toContain('direct');
			if (isMikroOrm) {
				expect({ listed, own, guessed }).toEqual({ listed: ['task'], own: ['toAdmin'], guessed: [] });
			}
		});

		it('gives a page its titles while another notice arrives', () => {
			const [newest] = [...NAMES].reverse();
			expect(of('admin').pageWhileOneArrives).toEqual([NOTICES[newest].title]);
			expect(of('adminWithoutEmployee').pageWhileOneArrives).toEqual(['Ben Cole sent you a message']);
		});

		it('finds an own notice by its title in a list of receivers', () => {
			expect(of('admin').ownInListOfReceivers).toEqual(['toAdmin']);
			expect(of('adminWithoutEmployee').ownInListOfReceivers).toEqual([]);
		});

		it('lets an employee remove or restore no notice of somebody else', () => {
			expect(of('ben').removesNoticeOfAdmin).toBe(false);
			expect(of('ben').restoresNoticeOfAdmin).toBe(false);
			expect(of('adminWithoutEmployee').removesNoticeOfAdmin).toBe(true);
			expect(of('adminWithoutEmployee').restoresNoticeOfAdmin).toBe(true);
		});
	});
});

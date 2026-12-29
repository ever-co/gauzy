import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { MikroORM } from '@mikro-orm/core';
import type { DataSource } from 'typeorm';
import {
	BaseEntityEnum,
	IRecordLinkView,
	PermissionsEnum,
	RecordLinkDirectionEnum,
	RecordLinkedByEnum,
	RecordTypeScopeEnum,
	RolesEnum
} from '@gauzy/contracts';

/**
 * Links between two records, kept in the table of the links to a URL.
 *
 * The real `ResourceLinkService` and record reader run over one SQLite file whose tables TypeORM created from the
 * platform's mapping, through TypeORM and through MikroORM. Only the caller, the employee lookup and the activity log
 * are stood in for. The migration that changes an existing database is covered by
 * `resource-link-record-target-migration.spec.ts`.
 */
const TIMEOUT = 10 * 60 * 1000;

const TENANT = '7f000000-0000-4000-8000-00000000000a';
const OTHER_TENANT = '7f000000-0000-4000-8000-00000000000b';
const ORG = '7f000000-0000-4000-8000-0000000000f1';
const OTHER_ORG = '7f000000-0000-4000-8000-0000000000f2';
const FOREIGN_ORG = '7f000000-0000-4000-8000-0000000000f3';
const ADA = { userId: '7f000000-0000-4000-8000-0000000000e1', employeeId: '7f000000-0000-4000-8000-0000000000d1' };
const GRACE = { userId: '7f000000-0000-4000-8000-0000000000e2', employeeId: '7f000000-0000-4000-8000-0000000000d2' };

const ORMS = ['typeorm', 'mikro-orm'] as const;
type OrmType = (typeof ORMS)[number];
type Row = Record<string, unknown>;

const { Task, OrganizationContact } = BaseEntityEnum;

const NOT_FOUND = { status: 404 };
const BAD_REQUEST = { status: 400 };
const CONFLICT = { status: 409 };

describe('Links between two records', () => {
	const file = path.join(os.tmpdir(), `gauzy-record-links-${process.pid}-${Date.now()}.sqlite3`);
	const previous = { DB_ORM: process.env.DB_ORM, DB_TYPE: process.env.DB_TYPE };
	let dataSource: DataSource;
	let orm: MikroORM;
	let loaded: any;
	/** The ORM the current test runs on. */
	let ormType: OrmType;

	const restoreEnvironment = () => {
		for (const [key, value] of Object.entries(previous)) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	};

	/** The record reader of one request, over the platform's own record types unless a registry is given. */
	const recordReader = (em = orm.em.fork(), registry = new loaded.RecordTypeRegistry()) =>
		new loaded.RecordReaderService(registry, dataSource, { em, getMetadata: () => orm.getMetadata() });

	/** The service of one request: MikroORM reads and writes through a context of its own, unless one is given. */
	const service = (em = orm.em.fork()) => {
		const links = new loaded.ResourceLinkService(
			new loaded.TypeOrmResourceLinkRepository(dataSource.getRepository(loaded.ResourceLink)),
			new loaded.MikroOrmResourceLinkRepository(em, loaded.ResourceLink),
			{ findOneByIdString: async (id: string) => ({ id }) },
			{ logActivity: jest.fn() },
			recordReader(em)
		);
		Object.defineProperty(links, 'ormType', { value: ormType });
		return links;
	};

	const insert = async (table: string, row: Row): Promise<string> => {
		const stored: Row = { id: randomUUID(), ...row };
		const columns = Object.keys(stored);
		await dataSource.query(
			`INSERT INTO "${table}" (${columns.map((column) => `"${column}"`).join(', ')}) VALUES (${columns
				.map(() => '?')
				.join(', ')})`,
			columns.map((column) => stored[column])
		);
		return stored.id as string;
	};

	const task = (title: string, scope: Row = {}) =>
		insert('task', { title, tenantId: TENANT, organizationId: ORG, ...scope });
	const contact = (name: string) => insert('organization_contact', { name, tenantId: TENANT, organizationId: ORG });
	const ref = (recordId: string, recordType: string = Task) => ({ recordType, recordId });

	/** A link to a URL, as the routes store one. */
	const urlLink = (entityId: string, url: string, row: Row = {}) =>
		insert('resource_link', {
			title: url,
			url,
			entity: Task,
			entityId,
			employeeId: ADA.employeeId,
			createdByUserId: ADA.userId,
			tenantId: TENANT,
			organizationId: ORG,
			...row
		});

	const rows = (): Promise<Row[]> => dataSource.query(`SELECT * FROM "resource_link" ORDER BY "createdAt", "id"`);

	/** Signs a member of the organization in: they read its tasks, and only their own employee's rows elsewhere. */
	const signIn = (
		{ userId, employeeId }: typeof ADA,
		permissions: PermissionsEnum[] = [PermissionsEnum.ORG_TASK_VIEW],
		role: RolesEnum = RolesEnum.EMPLOYEE
	) => {
		const context = loaded.RequestContext;
		const user = { id: userId, employeeId, tenantId: TENANT, lastOrganizationId: ORG, permissions };
		jest.spyOn(context, 'currentUser').mockReturnValue(user);
		jest.spyOn(context, 'currentUserId').mockReturnValue(userId);
		jest.spyOn(context, 'currentTenantId').mockReturnValue(TENANT);
		jest.spyOn(context, 'currentOrganizationId').mockReturnValue(ORG);
		jest.spyOn(context, 'currentEmployeeId').mockReturnValue(employeeId);
		jest.spyOn(context, 'currentRoleName').mockReturnValue(role);
		jest.spyOn(context, 'hasPermission').mockReturnValue(false);
		jest.spyOn(context, 'hasRoles').mockImplementation((roles: RolesEnum[]) => roles.includes(role));
	};

	const signInAsAdmin = () => signIn(GRACE, [PermissionsEnum.ORG_TASK_VIEW], RolesEnum.ADMIN);

	/** Work outside any request: nobody is signed in. */
	const signOut = () => {
		const context = loaded.RequestContext;
		for (const method of ['currentUser', 'currentUserId', 'currentTenantId', 'currentOrganizationId']) {
			jest.spyOn(context, method).mockReturnValue(null);
		}
		jest.spyOn(context, 'currentEmployeeId').mockReturnValue(null);
	};

	const runInJobContext = (work: () => Promise<any>) => loaded.runInMikroOrmContext(orm, work);

	/**
	 * Runs a background job as the API does: the service holds the global entity manager, which MikroORM refuses
	 * outside a context (these tests allow it everywhere else).
	 */
	const inBackground = async (job: (links: any) => Promise<unknown>) => {
		signOut();
		orm.config.set('allowGlobalContext', false);
		try {
			return await job(service(orm.em as never));
		} finally {
			orm.config.set('allowGlobalContext', true);
		}
	};

	/** What a record's links answer, without what differs per run. */
	const seenFrom = async (recordId: string, direction?: RecordLinkDirectionEnum) =>
		(await service().linksOf(ref(recordId), { direction })).map((link: IRecordLinkView) => [
			link.direction,
			link.other.recordId
		]);

	beforeAll(async () => {
		process.env.DB_ORM = 'mikro-orm';
		process.env.DB_TYPE = 'better-sqlite3';

		await jest.isolateModulesAsync(async () => {
			// MikroORM keeps decorator metadata in a process-wide store; this load's decorators write the mapping under
			// test into an empty one.
			require('@mikro-orm/core').MetadataStorage.clear();

			// Must be first: loads the entity graph before a service pulls an entity.
			const { ResourceLink } = require('../core/entities/internal');
			const { coreEntities } = require('../core/entities');
			const { DataSource } = require('typeorm');
			const { MikroORM, EntityCaseNamingStrategy } = require('@mikro-orm/core');
			const { BetterSqliteDriver } = require('@mikro-orm/better-sqlite');
			const { SoftDeleteHandler } = require('mikro-orm-soft-delete');
			const {
				MIKRO_ORM_AUTO_JOIN_REFS_FOR_FILTERS,
				TYPEORM_INVALID_WHERE_VALUES_BEHAVIOR
			} = require('@gauzy/config');

			loaded = {
				ResourceLink,
				RequestContext: require('../core/context/request-context').RequestContext,
				ResourceLinkService: require('./resource-link.service').ResourceLinkService,
				runInMikroOrmContext: require('../core/context/mikro-orm-context').runInMikroOrmContext,
				...require('./repository/type-orm-resource-link.repository'),
				...require('./repository/mikro-orm-resource-link.repository'),
				...require('../record-type/record-reader.service'),
				...require('../record-type/record-type.registry')
			};

			dataSource = new DataSource({
				type: 'better-sqlite3',
				database: file,
				entities: coreEntities,
				subscribers: [require('../core/entities/subscribers/base.entity.subscriber').BaseEntitySubscriber],
				synchronize: true,
				logging: false,
				invalidWhereValuesBehavior: TYPEORM_INVALID_WHERE_VALUES_BEHAVIOR
			});
			await dataSource.initialize();

			orm = await MikroORM.init({
				driver: BetterSqliteDriver,
				dbName: file,
				entities: coreEntities,
				namingStrategy: EntityCaseNamingStrategy,
				extensions: [SoftDeleteHandler],
				subscribers: [
					new (require('../core/entities/subscribers/base.entity.subscriber').BaseEntitySubscriber)()
				],
				autoJoinRefsForFilters: MIKRO_ORM_AUTO_JOIN_REFS_FOR_FILTERS,
				allowGlobalContext: true,
				discovery: { warnWhenNoEntities: false }
			});
		});

		for (const [id, organizations] of [
			[TENANT, [ORG, OTHER_ORG]],
			[OTHER_TENANT, [FOREIGN_ORG]]
		] as const) {
			await insert('tenant', { id, name: 'tenant' });
			for (const organization of organizations) {
				await insert('organization', { id: organization, name: 'organization', tenantId: id, currency: 'EUR' });
			}
		}
		for (const { userId, employeeId } of [ADA, GRACE]) {
			await insert('user', { id: userId, tenantId: TENANT });
			await insert('employee', { id: employeeId, userId, tenantId: TENANT, organizationId: ORG });
		}
	}, TIMEOUT);

	afterAll(async () => {
		restoreEnvironment();
		await orm?.close(true);
		await dataSource?.destroy();
		fs.rmSync(file, { force: true });
	});

	beforeEach(async () => {
		const requestStore = new Map<unknown, unknown>();
		loaded.RequestContext.setClsService({
			get: (key: unknown) => requestStore.get(key),
			set: (key: unknown, value: unknown) => requestStore.set(key, value)
		});
		jest.spyOn(console, 'error').mockImplementation(() => undefined);
		jest.spyOn(console, 'log').mockImplementation(() => undefined);
		await dataSource.query(`DELETE FROM "resource_link"`);
		signIn(ADA);
	});

	afterEach(() => {
		jest.restoreAllMocks();
		loaded.RequestContext.setClsService(undefined);
	});

	describe.each(ORMS)('on %s', (orm: OrmType) => {
		beforeAll(() => {
			// Read by the record reader at every call; both mappings were loaded above.
			process.env.DB_ORM = orm;
			ormType = orm;
		});

		describe('link', () => {
			it('links two records a person may read, and keeps no URL and no title of theirs', async () => {
				const [offer, order] = [await task('Prepare the offer'), await task('Ship the order')];

				const link = await service().link({ source: ref(offer), target: ref(order) });

				expect(link).toMatchObject({
					source: ref(offer),
					target: ref(order),
					role: 'RELATED',
					linkedBy: RecordLinkedByEnum.PERSON,
					organizationId: ORG,
					createdByUserId: ADA.userId
				});
				expect(await rows()).toEqual([
					expect.objectContaining({
						id: link.id,
						tenantId: TENANT,
						organizationId: ORG,
						entity: Task,
						entityId: offer,
						targetEntity: Task,
						targetEntityId: order,
						role: 'RELATED',
						linkedBy: 'PERSON',
						url: null,
						title: '',
						createdByUserId: ADA.userId
					})
				]);
			});

			it('refuses to link the same two records twice, and still links them the other way round', async () => {
				const [offer, order] = [await task('Prepare the offer'), await task('Ship the order')];
				await service().link({ source: ref(offer), target: ref(order) });

				await expect(
					service().link({ source: ref(offer), target: ref(order), role: 'PRIMARY' })
				).rejects.toMatchObject(CONFLICT);
				expect(await rows()).toHaveLength(1);

				await service().link({ source: ref(order), target: ref(offer) });
				expect(await rows()).toHaveLength(2);
			});

			it('answers a conflict, too, when the unique key refuses the row', async () => {
				const [offer, order] = [await task('Prepare the offer'), await task('Ship the order')];
				const links = service();
				// Another request links the two records right after this one looked them up.
				const save = links.saveWithoutEnrichment.bind(links);
				jest.spyOn(links, 'saveWithoutEnrichment').mockImplementation(async (row: unknown) => {
					await service().link({ source: ref(offer), target: ref(order) });
					return await save(row);
				});

				await expect(links.link({ source: ref(offer), target: ref(order) })).rejects.toMatchObject(CONFLICT);
				expect(await rows()).toHaveLength(1);
			});

			it.each([
				['of another organization', { organizationId: OTHER_ORG }],
				['of another tenant', { tenantId: OTHER_TENANT, organizationId: FOREIGN_ORG }],
				['that was deleted', { deletedAt: '2026-01-02 00:00:00.000' }]
			])('does not let a person link a record %s', async (_which, scope) => {
				const [offer, hidden] = [await task('Prepare the offer'), await task('Hidden', scope)];

				await expect(service().link({ source: ref(offer), target: ref(hidden) })).rejects.toMatchObject(
					NOT_FOUND
				);
				await expect(service().link({ source: ref(hidden), target: ref(offer) })).rejects.toMatchObject(
					NOT_FOUND
				);
				expect(await rows()).toEqual([]);
			});

			it('refuses a person a record type that does not state who may read its records', async () => {
				const [offer, acme] = [await task('Prepare the offer'), await contact('Acme')];

				await expect(
					service().link({ source: ref(offer), target: ref(acme, OrganizationContact) })
				).rejects.toMatchObject(BAD_REQUEST);
				expect(await rows()).toEqual([]);
			});

			it('links to a record whose type has the longest key a plugin can register', async () => {
				const longest = `T${ormType === 'typeorm' ? 'a' : 'b'}`.padEnd(64, 'x');
				loaded.registerRecordTypes([
					{
						key: longest,
						entity: OrganizationContact,
						labels: { singular: 'Partner', plural: 'Partners' },
						scope: RecordTypeScopeEnum.ORGANIZATION,
						permissions: { view: [], edit: [] }
					}
				]);
				const [offer, acme] = [await task('Prepare the offer'), await contact('Acme')];

				const link = await service().link({
					source: ref(offer),
					target: ref(acme, longest),
					linkedBy: RecordLinkedByEnum.SYSTEM
				});

				expect(link.target).toEqual(ref(acme, longest));
				expect(
					dataSource.getMetadata(loaded.ResourceLink).findColumnWithPropertyName('targetEntity')
				).toMatchObject({
					length: '64'
				});
			});

			it('refuses what is no link between two records', async () => {
				const [offer, order] = [await task('Prepare the offer'), await task('Ship the order')];
				const [source, target] = [ref(offer), ref(order)];

				await expect(service().link({ source, target: source })).rejects.toMatchObject(BAD_REQUEST);
				await expect(service().link({ source, target, role: '' })).rejects.toMatchObject(BAD_REQUEST);
				await expect(service().link({ source, target, role: 'R'.repeat(33) })).rejects.toMatchObject(
					BAD_REQUEST
				);
				await expect(service().link({ source, target, linkedBy: 'ANYBODY' })).rejects.toMatchObject(
					BAD_REQUEST
				);
				await expect(service().link({ source, target: ref('not-an-id') })).rejects.toMatchObject(NOT_FOUND);
				expect(await rows()).toEqual([]);
			});

			it('links and unlinks from a background job, in the context the job opens', async () => {
				const [offer, order] = [await task('Prepare the offer'), await task('Ship the order')];
				const input = {
					source: ref(offer),
					target: ref(order),
					linkedBy: RecordLinkedByEnum.SYSTEM,
					tenantId: TENANT
				};

				await inBackground(async (links) => {
					if (ormType === 'mikro-orm') {
						await expect(links.link(input)).rejects.toThrow('global EntityManager');
					}
					const link = await runInJobContext(() => links.link(input));
					expect(await rows()).toEqual([expect.objectContaining({ id: link.id, linkedBy: 'SYSTEM' })]);

					await runInJobContext(() =>
						links.unlink(link.id, { unlinkedBy: RecordLinkedByEnum.SYSTEM, tenantId: TENANT })
					);
					expect(await rows()).toEqual([]);
				});
			});

			it('links any two records of the tenant for the platform’s own work, without a signed-in user', async () => {
				const [offer, acme] = [await task('Prepare the offer'), await contact('Acme')];
				const foreign = await task('Foreign', { tenantId: OTHER_TENANT, organizationId: FOREIGN_ORG });
				signOut();
				const matched = { linkedBy: RecordLinkedByEnum.MATCH, role: 'PRIMARY' };

				const link = await service().link({
					source: ref(offer),
					target: ref(acme, OrganizationContact),
					tenantId: TENANT,
					...matched
				});

				expect(link).toMatchObject({ ...matched, organizationId: ORG, createdByUserId: null });
				await expect(
					service().link({ source: ref(offer), target: ref(foreign), tenantId: TENANT, ...matched })
				).rejects.toMatchObject(NOT_FOUND);
				await expect(
					service().link({ source: ref(offer), target: ref(offer), ...matched })
				).rejects.toMatchObject(BAD_REQUEST);
				expect(await rows()).toHaveLength(1);
			});
		});

		describe('linksOf', () => {
			it('answers a record’s links from both sides, the oldest first, or from the side asked for', async () => {
				const [offer, order, invoice] = [await task('Offer'), await task('Order'), await task('Invoice')];
				await service().link({ source: ref(offer), target: ref(order) });
				await service().link({ source: ref(invoice), target: ref(offer) });
				// Stated for both rows: the ORMs store a date in SQLite each in its own way.
				await dataSource.query(
					`UPDATE "resource_link" SET "createdAt" = CASE "entityId" WHEN ? THEN '2026-01-01 00:00:00' ELSE '2026-01-02 00:00:00' END`,
					[invoice]
				);

				expect(await seenFrom(offer)).toEqual([
					['INCOMING', invoice],
					['OUTGOING', order]
				]);
				expect(await seenFrom(offer, RecordLinkDirectionEnum.OUTGOING)).toEqual([['OUTGOING', order]]);
				expect(await seenFrom(offer, RecordLinkDirectionEnum.INCOMING)).toEqual([['INCOMING', invoice]]);
				expect(await seenFrom(order)).toEqual([['INCOMING', offer]]);
			});

			it('answers the links another member made', async () => {
				const [offer, order] = [await task('Offer'), await task('Order')];
				await service().link({ source: ref(offer), target: ref(order) });

				signIn(GRACE);

				expect(await seenFrom(offer)).toEqual([['OUTGOING', order]]);
			});

			it('leaves out a link to a record the viewer may not read, and answers it to who may', async () => {
				const [offer, order] = [await task('Offer'), await task('Order')];
				const hidden = await task('Elsewhere', { organizationId: OTHER_ORG });
				const acme = await contact('Acme');
				const linkedBy = RecordLinkedByEnum.SYSTEM;
				await service().link({ source: ref(offer), target: ref(order), linkedBy });
				await service().link({ source: ref(offer), target: ref(hidden), linkedBy });
				// Nothing states who may read contacts, so nobody is shown a link to one.
				await service().link({ source: ref(offer), target: ref(acme, OrganizationContact), linkedBy });
				expect(await rows()).toHaveLength(3);

				expect(await seenFrom(offer)).toEqual([['OUTGOING', order]]);
				expect(await seenFrom(hidden)).toEqual([]);

				signInAsAdmin();
				expect((await seenFrom(offer)).map(([, other]: [string, string]) => other).sort()).toEqual(
					[order, hidden].sort()
				);
				expect(await seenFrom(hidden)).toEqual([['INCOMING', offer]]);
			});

			it('leaves out a link to a deleted record', async () => {
				const [offer, order] = [await task('Offer'), await task('Order')];
				await service().link({ source: ref(offer), target: ref(order) });
				await dataSource.query(`UPDATE "task" SET "deletedAt" = '2026-01-02 00:00:00.000' WHERE "id" = ?`, [
					order
				]);

				expect(await seenFrom(offer)).toEqual([]);
				expect(await seenFrom(order)).toEqual([]);
			});

			it('answers nothing without the right to read the records, or without a signed-in user', async () => {
				const [offer, order] = [await task('Offer'), await task('Order')];
				await service().link({ source: ref(offer), target: ref(order) });

				signIn(ADA, []);
				expect(await seenFrom(offer)).toEqual([]);

				signOut();
				expect(await seenFrom(offer)).toEqual([]);
			});

			it('does not answer the links to a URL', async () => {
				const offer = await task('Offer');
				await urlLink(offer, 'https://example.com/offer');

				expect(await seenFrom(offer)).toEqual([]);
			});
		});

		describe('a read scope that names records itself', () => {
			const condition = (field: string, op: string, value: unknown) => ({
				kind: 'condition',
				path: [field],
				op,
				value
			});

			/** The tasks answered to a reader whose scope is the one given, out of those asked for. */
			const readableWithin = async (filter: unknown, asked: string[]) => {
				const registry = new loaded.RecordTypeRegistry();
				jest.spyOn(registry, 'listSource').mockReturnValue({
					readScope: async () => ({ reads: 'WHERE', filter })
				});
				const found = await recordReader(undefined, registry).readable(Task, asked);
				return found.map(({ id }: { id: string }) => id).sort();
			};

			it('is not widened to the records asked for', async () => {
				const [shared, hidden] = [await task('Shared with the reader'), await task('Not shared')];
				const filter = {
					kind: 'and',
					children: [condition('tenantId', 'eq', TENANT), condition('id', 'in', [shared])]
				};

				expect(await readableWithin(filter, [shared, hidden])).toEqual([shared]);
				expect(await readableWithin(filter, [hidden])).toEqual([]);
			});

			it('is held in each of its alternatives', async () => {
				const [shared, hidden] = [await task('Shared with the reader'), await task('Not shared')];
				const elsewhere = await task('In the other organization', { organizationId: OTHER_ORG });
				const notAsked = await task('Also there', { organizationId: OTHER_ORG });
				const filter = {
					kind: 'or',
					children: [condition('id', 'in', [shared]), condition('organizationId', 'eq', OTHER_ORG)]
				};

				const readable = await readableWithin(filter, [shared, hidden, elsewhere]);

				expect(readable).toEqual([shared, elsewhere].sort());
				expect(readable).not.toContain(notAsked);
			});
		});

		describe('unlink', () => {
			it('removes a link and keeps the records', async () => {
				const [offer, order] = [await task('Offer'), await task('Order')];
				const { id } = await service().link({ source: ref(offer), target: ref(order) });
				const kept = await service().link({ source: ref(order), target: ref(offer) });

				// Another member who reads both records.
				signIn(GRACE);
				await service().unlink(id);

				expect((await rows()).map((row) => row.id)).toEqual([kept.id]);
				expect(
					await dataSource.query(`SELECT "id" FROM "task" WHERE "id" IN (?, ?)`, [offer, order])
				).toHaveLength(2);
				await expect(service().unlink(id)).rejects.toMatchObject(NOT_FOUND);
			});

			it('does not let a person remove a link to a record they may not read, which the platform may', async () => {
				const [offer, hidden] = [await task('Offer'), await task('Elsewhere', { organizationId: OTHER_ORG })];
				const linkedBy = RecordLinkedByEnum.SYSTEM;
				const { id } = await service().link({ source: ref(offer), target: ref(hidden), linkedBy });

				await expect(service().unlink(id)).rejects.toMatchObject(NOT_FOUND);
				expect(await rows()).toHaveLength(1);

				signOut();
				await expect(
					service().unlink(id, { unlinkedBy: linkedBy, tenantId: OTHER_TENANT })
				).rejects.toMatchObject(NOT_FOUND);
				await service().unlink(id, { unlinkedBy: linkedBy, tenantId: TENANT });
				expect(await rows()).toEqual([]);
			});

			it('never removes a link to a URL', async () => {
				const id = await urlLink(await task('Offer'), 'https://example.com/offer');

				for (const options of [{}, { unlinkedBy: RecordLinkedByEnum.SYSTEM }]) {
					await expect(service().unlink(id, options)).rejects.toMatchObject(NOT_FOUND);
				}
				expect(await rows()).toHaveLength(1);
			});
		});

		describe('what the resource link routes read and write', () => {
			let offer: string;
			let web: string;
			let recordLink: string;

			beforeEach(async () => {
				const order = await task('Order');
				offer = await task('Offer');
				web = await urlLink(offer, 'https://example.com/offer');
				// Filed under the caller like the link to a URL, so that only its kind can keep it out.
				recordLink = (await service().link({ source: ref(offer), target: ref(order) })).id;
				await dataSource.query(`UPDATE "resource_link" SET "employeeId" = ? WHERE "id" = ?`, [
					ADA.employeeId,
					recordLink
				]);
			});

			const ofOffer = () => ({ entity: Task, entityId: offer });
			const ids = (links: Array<{ id: string }>) => links.map(({ id }) => id);

			it('lists, pages and counts the links to a URL only', async () => {
				for (const where of [undefined, ofOffer(), [ofOffer()], []]) {
					expect(ids((await service().findAll({ where })).items)).toEqual([web]);
					expect(await service().findAll({ where })).toMatchObject({ total: 1 });
					expect(ids((await service().paginate({ where })).items)).toEqual([web]);
					expect(ids(await service().find({ where }))).toEqual([web]);
					expect(await service().count({ where })).toBe(1);
				}
				expect(ids((await service().findAll()).items)).toEqual([web]);
				expect(await service().countBy()).toBe(1);
				expect(await service().countBy(ofOffer())).toBe(1);
				// A condition on the linked record does not bring the links to records back.
				expect(ids((await service().findAll({ where: { targetEntity: Task } })).items)).toEqual([]);
				expect(ids(await service().find({ where: { targetEntityId: offer } }))).toEqual([web]);
			});

			it('finds a link to a URL by its id, and not a link to a record', async () => {
				expect(await service().findOneByIdString(web)).toMatchObject({
					id: web,
					url: 'https://example.com/offer'
				});
				expect(await service().findOneByOptions({ where: ofOffer() })).toMatchObject({ id: web });
				expect(await service().findOneByWhereOptions(ofOffer())).toMatchObject({ id: web });
				expect(await service().findOneOrFailByIdString(web)).toMatchObject({ success: true });

				await expect(service().findOneByIdString(recordLink)).rejects.toMatchObject(NOT_FOUND);
				await expect(service().findOneByOptions({ where: { id: recordLink } })).rejects.toMatchObject(
					NOT_FOUND
				);
				await expect(service().findOneByWhereOptions({ id: recordLink })).rejects.toMatchObject(NOT_FOUND);
				expect(await service().findOneOrFailByIdString(recordLink)).toMatchObject({ success: false });
				expect(await service().findOneOrFailByOptions({ where: { id: recordLink } })).toMatchObject({
					success: false
				});
				expect(await service().findOneOrFailByWhereOptions({ id: recordLink })).toMatchObject({
					success: false
				});
			});

			it.each(['its author', 'a tenant administrator'])(
				'keeps a link to a record out of reach of %s',
				async (who) => {
					if (who === 'a tenant administrator') signInAsAdmin();
					const [stored] = (await rows()).filter(({ id }) => id === recordLink);

					await expect(service().update(recordLink, { title: 'Renamed' })).rejects.toMatchObject(BAD_REQUEST);
					await expect(service().softRemove(recordLink)).rejects.toMatchObject(NOT_FOUND);
					await expect(service().softRecover(recordLink)).rejects.toMatchObject(NOT_FOUND);
					if (who === 'a tenant administrator') {
						expect(await service().delete(recordLink)).toMatchObject({ affected: 0 });
					} else {
						await expect(service().delete(recordLink)).rejects.toMatchObject(NOT_FOUND);
					}

					expect((await rows()).filter(({ id }) => id === recordLink)).toEqual([stored]);
				}
			);

			it('creates, changes and removes a link to a URL as before', async () => {
				const scope = { tenantId: TENANT, organizationId: ORG };
				const created = await service().create({
					...ofOffer(),
					...scope,
					title: 'Site',
					url: 'https://example.com'
				});
				expect(created).toMatchObject({
					title: 'Site',
					url: 'https://example.com',
					employeeId: ADA.employeeId
				});

				await service().update(created.id, { title: 'Our site' });
				expect(await service().findOneByIdString(created.id)).toMatchObject({
					title: 'Our site',
					url: 'https://example.com'
				});

				await service().softRemove(created.id);
				expect(await service().count()).toBe(1);
				await service().softRecover(created.id);
				expect(await service().count()).toBe(2);

				expect(await service().delete(created.id)).toMatchObject({ affected: 1 });
				expect(ids(await service().find())).toEqual([web]);
			});

			it('still refuses a link without a URL', async () => {
				const input = { ...ofOffer(), organizationId: ORG, title: 'Site' };

				await expect(service().create(input)).rejects.toMatchObject(BAD_REQUEST);
				await expect(service().create({ ...input, url: null })).rejects.toMatchObject(BAD_REQUEST);
				await expect(service().update(web, { url: null })).rejects.toMatchObject(BAD_REQUEST);
				expect(await service().findOneByIdString(web)).toMatchObject({ url: 'https://example.com/offer' });
			});
		});
	});
});

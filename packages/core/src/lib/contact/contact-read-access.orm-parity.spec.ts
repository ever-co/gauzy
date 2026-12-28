import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { PermissionsEnum } from '@gauzy/contracts';

/**
 * A contact is the address of an employee, a candidate or a client, and is read under the permission that reads that
 * record. Each case runs the real `ContactService` over the real entities on both ORMs, against one better-sqlite3 file.
 */

const TIMEOUT = 15 * 60 * 1000;

type Row = Record<string, any>;
type Orm = 'typeorm' | 'mikro-orm';

const ORMS: Orm[] = ['typeorm', 'mikro-orm'];

const id = (suffix: string) => `5c1d9e20-0000-4000-8000-00000000${suffix}`;

const TENANT = id('a001');
const ORG = id('b001');
const ALICE_USER = id('c001');
const BOB_USER = id('c002');
const CAROL_USER = id('c003');
const LEAVER_USER = id('c004');
const BOB = id('d002');

/** One contact per kind of record that points at one, named after it. */
const CONTACTS = {
	alice: id('e001'),
	bob: id('e002'),
	carolTheCandidate: id('e003'),
	client: id('e004'),
	recordedByAlice: id('e005'),
	warehouse: id('e006'),
	removedEmployee: id('e007')
};
type ContactName = keyof typeof CONTACTS;
const NAMES = Object.keys(CONTACTS) as ContactName[];

const scope = { tenantId: TENANT, organizationId: ORG };

const { ORG_CONTACT_VIEW, ORG_CONTACT_EDIT, ORG_EMPLOYEES_VIEW, ORG_CANDIDATES_VIEW, PROFILE_EDIT } = PermissionsEnum;

const READERS: Array<{ reader: string; granted: PermissionsEnum[]; reads: ContactName[] }> = [
	{ reader: 'a member who edits their own profile', granted: [PROFILE_EDIT], reads: ['alice', 'recordedByAlice'] },
	{
		reader: 'an employee who reads clients',
		granted: [PROFILE_EDIT, ORG_CONTACT_VIEW],
		reads: ['alice', 'client', 'recordedByAlice']
	},
	{
		reader: 'a member who edits clients',
		granted: [ORG_CONTACT_EDIT],
		reads: ['alice', 'client', 'recordedByAlice']
	},
	{
		reader: 'a manager who reads employees and clients',
		granted: [PROFILE_EDIT, ORG_CONTACT_VIEW, ORG_EMPLOYEES_VIEW],
		reads: ['alice', 'bob', 'client', 'recordedByAlice']
	},
	{
		reader: 'a recruiter who reads candidates',
		granted: [ORG_CANDIDATES_VIEW],
		reads: ['alice', 'carolTheCandidate', 'recordedByAlice']
	},
	{
		reader: 'an administrator who reads all three',
		granted: [ORG_CONTACT_VIEW, ORG_EMPLOYEES_VIEW, ORG_CANDIDATES_VIEW],
		reads: NAMES
	}
];

const CASES = ORMS.flatMap((orm) => READERS.map((reader) => ({ orm, ...reader })));

describe('ContactService keeps each caller to the contacts they may read, on TypeORM and on MikroORM', () => {
	const file = path.join(os.tmpdir(), `gauzy-contact-read-access-${process.pid}-${Date.now()}.sqlite3`);

	let loaded: Row = {};
	let dataSource: any;
	let orm: any;

	/** The service over both ORMs' repositories, as the module builds it, answering on the ORM named. */
	const service = (ormType: Orm): Row => {
		const instance = new loaded.ContactService(
			new loaded.TypeOrmContactRepository(dataSource.getRepository(loaded.Contact)),
			// A fork per call, so one case's identity map never answers for another's rows.
			new loaded.MikroOrmContactRepository(orm.em.fork(), loaded.Contact)
		);
		// The ORM is a module constant of the CRUD base, read when the registry loaded.
		Object.defineProperty(instance, 'ormType', { get: () => ormType });
		return instance;
	};

	const insert = async (table: string, row: Row): Promise<void> => {
		const columns = Object.keys(row);
		await dataSource.query(
			`INSERT INTO "${table}" (${columns.map((column) => `"${column}"`).join(', ')}) VALUES (${columns
				.map(() => '?')
				.join(', ')})`,
			columns.map((column) => row[column])
		);
	};

	/** Acts as Alice, holding the permissions named. */
	const asAlice = (granted: PermissionsEnum[]) => {
		const context = loaded.RequestContext;
		const user = { id: ALICE_USER, tenantId: TENANT, lastOrganizationId: ORG, role: { tenantId: TENANT } };
		jest.spyOn(context, 'currentUser').mockReturnValue(user);
		jest.spyOn(context, 'currentUserId').mockReturnValue(ALICE_USER);
		jest.spyOn(context, 'currentTenantId').mockReturnValue(TENANT);
		jest.spyOn(context, 'currentOrganizationId').mockReturnValue(ORG);
		jest.spyOn(context, 'currentEmployeeId').mockReturnValue(null);
		jest.spyOn(context, 'hasRoles').mockReturnValue(false);
		jest.spyOn(context, 'hasPermission').mockImplementation((permission: PermissionsEnum) =>
			granted.includes(permission)
		);
		jest.spyOn(context, 'hasAnyPermission').mockImplementation((permissions: PermissionsEnum[]) =>
			permissions.some((permission) => granted.includes(permission))
		);
	};

	/** The names of the contacts an answer holds, in the order {@link CONTACTS} states them. */
	const named = ({ items }: { items: Row[] }): ContactName[] => {
		const ids = items.map((item) => item.id);
		return NAMES.filter((name) => ids.includes(CONTACTS[name]));
	};

	beforeAll(async () => {
		const previous = { DB_ORM: process.env.DB_ORM, DB_TYPE: process.env.DB_TYPE };
		process.env.DB_ORM = 'mikro-orm';
		process.env.DB_TYPE = 'better-sqlite3';

		try {
			await jest.isolateModulesAsync(async () => {
				// MikroORM keeps decorator metadata in a process-wide store; this load's decorators write the
				// mapping under test into an empty one.
				require('@mikro-orm/core').MetadataStorage.clear();

				// Must be first: loads the entity graph before a service pulls an entity.
				const entities = require('../core/entities/internal');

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
					Contact: entities.Contact,
					RequestContext: require('../core/context/request-context').RequestContext,
					ContactService: require('./contact.service').ContactService,
					TypeOrmContactRepository: require('./repository/type-orm-contact.repository')
						.TypeOrmContactRepository,
					MikroOrmContactRepository: require('./repository/mikro-orm-contact.repository')
						.MikroOrmContactRepository
				};

				// TypeORM creates the tables, as the migrations do in an installation; both ORMs then use them.
				dataSource = new DataSource({
					type: 'better-sqlite3',
					database: file,
					entities: coreEntities,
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
					autoJoinRefsForFilters: MIKRO_ORM_AUTO_JOIN_REFS_FOR_FILTERS,
					allowGlobalContext: true,
					discovery: { warnWhenNoEntities: false }
				});
			});
		} finally {
			for (const [key, value] of Object.entries(previous)) {
				if (value === undefined) delete process.env[key];
				else process.env[key] = value;
			}
		}

		await dataSource.query('PRAGMA foreign_keys = OFF');

		await insert('tenant', { id: TENANT, name: 'tenant' });
		for (const userId of [ALICE_USER, BOB_USER, CAROL_USER, LEAVER_USER]) {
			await insert('user', { id: userId, tenantId: TENANT });
		}
		await insert('organization', { id: ORG, name: 'organization', tenantId: TENANT, currency: 'EUR' });
		for (const name of NAMES) {
			await insert('contact', { id: CONTACTS[name], address: name, createdByUserId: BOB_USER, ...scope });
		}
		await dataSource.query(`UPDATE "contact" SET "createdByUserId" = ? WHERE "id" = ?`, [
			ALICE_USER,
			CONTACTS.recordedByAlice
		]);
		await insert('employee', { id: id('d001'), userId: ALICE_USER, contactId: CONTACTS.alice, ...scope });
		await insert('employee', { id: BOB, userId: BOB_USER, contactId: CONTACTS.bob, ...scope });
		await insert('employee', {
			id: id('d004'),
			userId: LEAVER_USER,
			contactId: CONTACTS.removedEmployee,
			deletedAt: '2026-01-01 00:00:00.000',
			...scope
		});
		await insert('candidate', {
			id: id('d003'),
			userId: CAROL_USER,
			contactId: CONTACTS.carolTheCandidate,
			...scope
		});
		await insert('organization_contact', { id: id('d005'), name: 'Client', contactId: CONTACTS.client, ...scope });
	}, TIMEOUT);

	afterAll(async () => {
		await orm?.close(true);
		await dataSource?.destroy();
		try {
			fs.unlinkSync(file);
		} catch {
			// The file is the operating system's temporary directory's to reclaim.
		}
	});

	afterEach(() => jest.restoreAllMocks());

	describe.each(CASES)('$reader, on $orm', ({ orm: ormType, granted, reads }) => {
		beforeEach(() => asAlice(granted));

		it('lists, pages and counts those contacts only', async () => {
			expect(named(await service(ormType).findAll())).toEqual(reads);
			expect(named(await service(ormType).findAll({ where: [] }))).toEqual(reads);

			const page = await service(ormType).paginate({ take: 100 });
			expect(named(page)).toEqual(reads);
			expect(page.total).toBe(reads.length);

			expect(await service(ormType).countBy()).toBe(reads.length);
		});

		it.each(NAMES)('answers %s by id, or as a contact that is not there', async (name) => {
			const isReadable = reads.includes(name);
			const read = service(ormType).findReadableById(CONTACTS[name]);

			if (isReadable) {
				expect((await read).address).toBe(name);
			} else {
				await expect(read).rejects.toMatchObject({ status: 404 });
			}
			expect(await service(ormType).countBy({ id: CONTACTS[name] })).toBe(Number(isReadable));
		});
	});

	describe.each(ORMS)('a filter the caller states, on %s', (ormType) => {
		it('narrows what they may read and never widens it', async () => {
			asAlice([PROFILE_EDIT, ORG_CONTACT_VIEW]);

			const byId = { where: { id: CONTACTS.bob } };
			expect(named(await service(ormType).findAll(byId))).toEqual([]);

			const byOwner = { where: { employee: { id: BOB } } };
			expect(named(await service(ormType).findAll(byOwner))).toEqual([]);

			const either = { where: [{ id: CONTACTS.bob }, { id: CONTACTS.client }] };
			expect(named(await service(ormType).findAll(either))).toEqual(['client']);
		});

		it('answers nothing, rather than their own contact, for the contact of another user', async () => {
			asAlice([PROFILE_EDIT]);

			const others = { where: { employee: { userId: BOB_USER } } };
			expect(named(await service(ormType).findAll(others))).toEqual([]);

			const own = { where: { employee: { userId: ALICE_USER } } };
			expect(named(await service(ormType).findAll(own))).toEqual(['alice']);
		});

		it('answers nothing when the filter contradicts every owner', async () => {
			asAlice([PROFILE_EDIT, ORG_CONTACT_VIEW]);

			const where = {
				employee: { userId: BOB_USER },
				candidate: { userId: BOB_USER },
				createdByUser: { id: BOB_USER },
				organizationContact: { tenantId: id('a002') }
			};
			expect(named(await service(ormType).findAll({ where }))).toEqual([]);
			expect(await service(ormType).countBy(where)).toBe(0);
		});
	});
});

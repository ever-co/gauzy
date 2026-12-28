// Only what the handler asks of these four is needed; the candidates are read and written by the real service.
jest.mock('../../../auth/auth.service', () => ({ AuthService: class AuthService {} }));
jest.mock('../../../role/role.service', () => ({ RoleService: class RoleService {} }));
jest.mock('../../../user-organization/user-organization.services', () => ({
	UserOrganizationService: class UserOrganizationService {}
}));
jest.mock('../../../email-send/email.service', () => ({ EmailService: class EmailService {} }));

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { randomUUID } from 'crypto';
import { PermissionsEnum } from '@gauzy/contracts';

/**
 * `POST /candidate` and `POST /candidate/bulk` pass their body on unchecked, and a save that names a stored row writes
 * that row. A create files a new candidate: a stored one, removed or not, is edited through the update. The GraphQL
 * mutations dispatch the same two commands. Each case runs the real handlers and `CandidateService` over the real
 * entities on both ORMs, against one better-sqlite3 file.
 */

const TIMEOUT = 15 * 60 * 1000;

type Row = Record<string, any>;
type Orm = 'typeorm' | 'mikro-orm';

const ORMS: Orm[] = ['typeorm', 'mikro-orm'];

const id = (suffix: string) => `7e3f1a42-0000-4000-8000-00000000${suffix}`;

const TENANT = id('a001');
const ORG = id('b001');
const CALLER = id('c001');
const STORED_USER = id('c002');
const REMOVED_USER = id('c003');
const CALLER_EMPLOYEE = id('d001');
const OTHER_EMPLOYEE = id('d002');
const STORED = id('e001');
const REMOVED = id('e002');
const UNUSED = id('e003');

const scope = { tenantId: TENANT, organizationId: ORG };

const NAMED = ORMS.flatMap((orm) => [
	{ orm, kind: 'stored', named: STORED },
	{ orm, kind: 'removed', named: REMOVED }
]);

describe('a candidate create never writes a stored candidate, on TypeORM and on MikroORM', () => {
	const file = path.join(os.tmpdir(), `gauzy-candidate-create-${process.pid}-${Date.now()}.sqlite3`);

	let loaded: Row = {};
	let dataSource: any;
	let orm: any;

	const insert = async (table: string, row: Row): Promise<void> => {
		const columns = Object.keys(row);
		const names = columns.map((column) => `"${column}"`).join(', ');
		const values = columns.map(() => '?').join(', ');
		await dataSource.query(
			`INSERT INTO "${table}" (${names}) VALUES (${values})`,
			columns.map((column) => row[column])
		);
	};

	const storedCandidate = async (candidateId: string): Promise<Row> => {
		const [row] = await dataSource.query(
			`SELECT "userId", "candidateLevel", "status", "deletedAt" FROM "candidate" WHERE "id" = ?`,
			[candidateId]
		);
		return row;
	};

	const countOf = async (table: string): Promise<number> => {
		const [{ total }] = await dataSource.query(`SELECT COUNT(*) AS "total" FROM "${table}"`);
		return Number(total);
	};

	/** The two create handlers on the ORM named, behind a bus that files the user of a candidate as a row. */
	const handlers = (ormType: Orm): { create: Row; bulk: Row } => {
		const service = new loaded.CandidateService(
			new loaded.TypeOrmCandidateRepository(dataSource.getRepository(loaded.Candidate)),
			// A fork per call, so one case's identity map never answers for another's rows.
			new loaded.MikroOrmCandidateRepository(orm.em.fork(), loaded.Candidate)
		);
		// The ORM is a module constant of the CRUD base, read when the registry loaded.
		Object.defineProperty(service, 'ormType', { get: () => ormType });

		const bus: Row = {};
		const create = new loaded.CandidateCreateHandler(
			bus,
			{ getPasswordHash: async () => 'digest' },
			service,
			{ findOneByWhereOptions: async () => ({ id: id('f001') }) },
			{ addUserToOrganization: async () => undefined },
			{ welcomeUser: () => undefined }
		);
		bus.execute = async (command: Row) => {
			if (command instanceof loaded.CandidateCreateCommand) {
				return await create.execute(command);
			}
			const user = { id: randomUUID(), tenantId: TENANT, email: command.input.email };
			await insert('user', user);
			return user;
		};
		return { create, bulk: new loaded.CandidateBulkCreateHandler(bus) };
	};

	const body = (stated: Row = {}): Row => ({
		user: { email: 'ada@example.com' },
		password: 'not-a-real-password',
		candidateLevel: 'junior',
		...scope,
		...stated
	});

	const signIn = (employeeId: string | null) => {
		const context = loaded.RequestContext;
		const user = {
			id: CALLER,
			tenantId: TENANT,
			lastOrganizationId: ORG,
			role: { tenantId: TENANT },
			...(employeeId ? { employeeId } : {})
		};
		jest.spyOn(context, 'currentUser').mockReturnValue(user);
		jest.spyOn(context, 'currentUserId').mockReturnValue(CALLER);
		jest.spyOn(context, 'currentTenantId').mockReturnValue(TENANT);
		jest.spyOn(context, 'currentOrganizationId').mockReturnValue(ORG);
		jest.spyOn(context, 'currentEmployeeId').mockReturnValue(employeeId);
		jest.spyOn(context, 'hasRoles').mockReturnValue(false);
		jest.spyOn(context, 'hasPermission').mockImplementation(
			(permission: PermissionsEnum) =>
				permission !== PermissionsEnum.CHANGE_SELECTED_EMPLOYEE || employeeId === null
		);
		jest.spyOn(context, 'hasAnyPermission').mockReturnValue(true);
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
				const entities = require('../../../core/entities/internal');

				const { coreEntities } = require('../../../core/entities');
				const { DataSource } = require('typeorm');
				const { MikroORM, EntityCaseNamingStrategy } = require('@mikro-orm/core');
				const { BetterSqliteDriver } = require('@mikro-orm/better-sqlite');
				const { SoftDeleteHandler } = require('mikro-orm-soft-delete');
				const {
					MIKRO_ORM_AUTO_JOIN_REFS_FOR_FILTERS,
					TYPEORM_INVALID_WHERE_VALUES_BEHAVIOR
				} = require('@gauzy/config');

				loaded = {
					Candidate: entities.Candidate,
					RequestContext: require('../../../core/context/request-context').RequestContext,
					CandidateService: require('../../candidate.service').CandidateService,
					CandidateCreateCommand: require('../candidate.create.command').CandidateCreateCommand,
					CandidateBulkCreateCommand: require('../candidate.bulk.create.command').CandidateBulkCreateCommand,
					CandidateCreateHandler: require('./candidate.create.handler').CandidateCreateHandler,
					CandidateBulkCreateHandler: require('./candidate.bulk.create.handler').CandidateBulkCreateHandler,
					TypeOrmCandidateRepository: require('../../repository/type-orm-candidate.repository')
						.TypeOrmCandidateRepository,
					MikroOrmCandidateRepository: require('../../repository/mikro-orm-candidate.repository')
						.MikroOrmCandidateRepository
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
				if (value === undefined) {
					delete process.env[key];
				} else {
					process.env[key] = value;
				}
			}
		}

		await dataSource.query('PRAGMA foreign_keys = OFF');
		await insert('tenant', { id: TENANT, name: 'tenant' });
		await insert('organization', { id: ORG, name: 'organization', tenantId: TENANT, currency: 'EUR' });
	}, TIMEOUT);

	beforeEach(async () => {
		jest.spyOn(console, 'error').mockImplementation(() => undefined);
		await dataSource.query(`DELETE FROM "candidate"`);
		await dataSource.query(`DELETE FROM "user"`);
		for (const userId of [CALLER, STORED_USER, REMOVED_USER]) {
			await insert('user', { id: userId, tenantId: TENANT });
		}

		const senior = { candidateLevel: 'senior', status: 'INTERVIEW', ...scope };
		await insert('candidate', { id: STORED, userId: STORED_USER, employeeId: OTHER_EMPLOYEE, ...senior });
		await insert('candidate', {
			id: REMOVED,
			userId: REMOVED_USER,
			deletedAt: '2026-01-01 00:00:00.000',
			...senior
		});
		signIn(null);
	});

	afterEach(() => jest.restoreAllMocks());

	afterAll(async () => {
		await orm?.close(true);
		await dataSource?.destroy();
		try {
			fs.unlinkSync(file);
		} catch {
			// The file is the operating system's temporary data; a handle still open leaves it to be cleaned there.
		}
	});

	it.each(NAMED)('$orm: refuses a body that names a $kind candidate', async ({ orm: ormType, named }) => {
		const before = await storedCandidate(named);

		const filing = handlers(ormType).create.execute(new loaded.CandidateCreateCommand(body({ id: named })));

		await expect(filing).rejects.toMatchObject({ status: 400, message: expect.stringContaining('already exists') });
		expect(await storedCandidate(named)).toEqual(before);
		// The caller and the two candidates: no account is left behind.
		expect(await countOf('user')).toBe(3);
	});

	it.each(NAMED)('$orm: refuses a bulk body that names a $kind candidate', async ({ orm: ormType, named }) => {
		const before = await storedCandidate(named);

		const filing = handlers(ormType).bulk.execute(new loaded.CandidateBulkCreateCommand([body({ id: named })]));

		await expect(filing).rejects.toMatchObject({ status: 400, message: expect.stringContaining('already exists') });
		expect(await storedCandidate(named)).toEqual(before);
		expect(await countOf('user')).toBe(3);
	});

	it.each(ORMS)('CONTROL, %s: a candidate hidden from the caller is not written either', async (ormType) => {
		signIn(CALLER_EMPLOYEE);
		const before = await storedCandidate(STORED);

		const filing = handlers(ormType).create.execute(new loaded.CandidateCreateCommand(body({ id: STORED })));

		await expect(filing).rejects.toMatchObject({ status: 400 });
		expect(await storedCandidate(STORED)).toEqual(before);
	});

	it.each(ORMS)('CONTROL, %s: files a new candidate under an id no candidate has', async (ormType) => {
		const filed = await handlers(ormType).create.execute(new loaded.CandidateCreateCommand(body({ id: UNUSED })));

		expect(filed.id).toBe(UNUSED);
		expect(await storedCandidate(UNUSED)).toMatchObject({ userId: filed.user.id, candidateLevel: 'junior' });
	});

	it.each(ORMS)('CONTROL, %s: files a list of new candidates that name no id', async (ormType) => {
		const list = [body(), body({ user: { email: 'grace@example.com' } })];

		const filed = await handlers(ormType).bulk.execute(new loaded.CandidateBulkCreateCommand(list));

		expect(filed).toHaveLength(2);
		expect(await countOf('candidate')).toBe(4);
	});
});

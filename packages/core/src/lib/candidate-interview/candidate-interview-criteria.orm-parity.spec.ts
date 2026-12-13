import { randomUUID } from 'node:crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/**
 * A candidate reads and changes the technologies and personal qualities of their own interviews only, on both ORMs,
 * over one database whose tables TypeORM created.
 *
 * The routes and GraphQL fields of both resources admit CANDIDATE beside the two admin roles and checked no more than
 * the role. `CandidateInterviewCriteriaService` now
 * keeps a candidate to the rows of the interviews of their own candidate record, and leaves a tenant admin's reach
 * as it was.
 *
 * Each case runs the real services (and the bulk update handler) over the real entities on both ORMs, against one
 * better-sqlite3 file: candidate Alice and candidate Bob each have one interview, with a technology and a personal
 * quality on it, and the organization has one of each with no interview.
 */

const TIMEOUT = 15 * 60 * 1000;

type Row = Record<string, any>;
type Orm = 'typeorm' | 'mikro-orm';

const ORMS: Orm[] = ['typeorm', 'mikro-orm'];

const TENANT = '3b5d7f90-0000-4000-8000-00000000a001';
const ORG = '3b5d7f90-0000-4000-8000-00000000b001';
const ALICE_USER = '3b5d7f90-0000-4000-8000-00000000c001';
const BOB_USER = '3b5d7f90-0000-4000-8000-00000000c002';
const ADMIN_USER = '3b5d7f90-0000-4000-8000-00000000c003';
const ALICE = '3b5d7f90-0000-4000-8000-00000000d001';
const BOB = '3b5d7f90-0000-4000-8000-00000000d002';
const ALICE_INTERVIEW = '3b5d7f90-0000-4000-8000-00000000e001';
const BOB_INTERVIEW = '3b5d7f90-0000-4000-8000-00000000e002';

const scope = { tenantId: TENANT, organizationId: ORG };

/** The two resources, by table and by the reader each service names for one interview. */
const RESOURCES = [
	{ table: 'candidate_technology', service: 'technologies', byInterview: 'getTechnologiesByInterviewId' },
	{ table: 'candidate_personal_quality', service: 'qualities', byInterview: 'getPersonalQualitiesByInterviewId' }
] as const;

const CASES = ORMS.flatMap((orm) => RESOURCES.map((resource) => ({ orm, ...resource })));

describe('CandidateInterviewCriteriaService keeps a candidate to their own interviews, on TypeORM and on MikroORM', () => {
	const file = path.join(os.tmpdir(), `gauzy-interview-criteria-parity-${process.pid}-${Date.now()}.sqlite3`);

	let loaded: Row = {};
	let dataSource: any;
	let orm: any;

	/** The services over both ORMs' repositories, as the modules build them, answering on the ORM named. */
	const services = (ormType: Orm): Row => {
		const build = (Service: any, TypeOrmRepository: any, MikroOrmRepository: any, Entity: any) => {
			const instance = new Service(
				new TypeOrmRepository(dataSource.getRepository(Entity)),
				// A fork per call, so one case's identity map never answers for another's rows.
				new MikroOrmRepository(orm.em.fork(), Entity)
			);
			// The ORM is a module constant of the CRUD base, read when the registry loaded; each instance states its own
			// so one registry runs both halves over the same mapping.
			Object.defineProperty(instance, 'ormType', { get: () => ormType });
			return instance;
		};
		return {
			technologies: build(
				loaded.CandidateTechnologiesService,
				loaded.TypeOrmCandidateTechnologiesRepository,
				loaded.MikroOrmCandidateTechnologiesRepository,
				loaded.CandidateTechnologies
			),
			qualities: build(
				loaded.CandidatePersonalQualitiesService,
				loaded.TypeOrmCandidatePersonalQualitiesRepository,
				loaded.MikroOrmCandidatePersonalQualitiesRepository,
				loaded.CandidatePersonalQualities
			)
		};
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

	/** A new row of one resource, on the interview named (or none). */
	const criterion = async (table: string, interviewId: string | null, row: Row = {}): Promise<string> => {
		const id = randomUUID();
		await insert(table, { id, name: `criterion ${id.slice(0, 8)}`, interviewId, ...scope, ...row });
		return id;
	};

	const stored = async (table: string, id: string): Promise<Row | undefined> =>
		(await dataSource.query(`SELECT * FROM "${table}" WHERE "id" = ?`, [id]))[0];

	/** Acts as the user named, holding the role named, in the organization. */
	const actAs = (userId: string, role: string) => {
		const context = loaded.RequestContext;
		const user = { id: userId, tenantId: TENANT, lastOrganizationId: ORG, role: { name: role, tenantId: TENANT } };
		jest.spyOn(context, 'currentUser').mockReturnValue(user);
		jest.spyOn(context, 'currentUserId').mockReturnValue(userId);
		jest.spyOn(context, 'currentTenantId').mockReturnValue(TENANT);
		jest.spyOn(context, 'currentOrganizationId').mockReturnValue(ORG);
		jest.spyOn(context, 'currentEmployeeId').mockReturnValue(null);
		jest.spyOn(context, 'currentRoleName').mockReturnValue(role);
		jest.spyOn(context, 'hasPermission').mockReturnValue(false);
		jest.spyOn(context, 'hasRoles').mockImplementation((roles: string[]) => roles.includes(role));
	};
	const asAlice = () => actAs(ALICE_USER, 'CANDIDATE');
	const asAdmin = () => actAs(ADMIN_USER, 'ADMIN');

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
					CandidateTechnologies: entities.CandidateTechnologies,
					CandidatePersonalQualities: entities.CandidatePersonalQualities,
					RequestContext: require('../core/context/request-context').RequestContext,
					CandidateTechnologiesService: require('../candidate-technologies/candidate-technologies.service')
						.CandidateTechnologiesService,
					TypeOrmCandidateTechnologiesRepository:
						require('../candidate-technologies/repository/type-orm-candidate-technologies.repository')
							.TypeOrmCandidateTechnologiesRepository,
					MikroOrmCandidateTechnologiesRepository:
						require('../candidate-technologies/repository/mikro-orm-candidate-technologies.repository')
							.MikroOrmCandidateTechnologiesRepository,
					CandidatePersonalQualitiesService:
						require('../candidate-personal-qualities/candidate-personal-qualities.service')
							.CandidatePersonalQualitiesService,
					TypeOrmCandidatePersonalQualitiesRepository:
						require('../candidate-personal-qualities/repository/type-orm-candidate-personal-qualities.repository')
							.TypeOrmCandidatePersonalQualitiesRepository,
					MikroOrmCandidatePersonalQualitiesRepository:
						require('../candidate-personal-qualities/repository/mikro-orm-candidate-personal-qualities.repository')
							.MikroOrmCandidatePersonalQualitiesRepository,
					CandidateTechnologiesBulkUpdateHandler:
						require('../candidate-technologies/commands/handlers/candidate-technologies.bulk.update.handler')
							.CandidateTechnologiesBulkUpdateHandler,
					CandidateTechnologiesBulkUpdateCommand:
						require('../candidate-technologies/commands/candidate-technologies.bulk.update.command')
							.CandidateTechnologiesBulkUpdateCommand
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

		// TypeORM's connection follows no key here; MikroORM's own connection to the file does, so the users a write
		// stamps as its author exist.
		await dataSource.query('PRAGMA foreign_keys = OFF');

		await insert('tenant', { id: TENANT, name: 'tenant' });
		for (const userId of [ALICE_USER, BOB_USER, ADMIN_USER]) {
			await insert('user', { id: userId, tenantId: TENANT });
		}
		await insert('organization', { id: ORG, name: 'organization', tenantId: TENANT, currency: 'EUR' });
		await insert('candidate', { id: ALICE, userId: ALICE_USER, ...scope });
		await insert('candidate', { id: BOB, userId: BOB_USER, ...scope });
		await insert('candidate_interview', { id: ALICE_INTERVIEW, title: 'Alice', candidateId: ALICE, ...scope });
		await insert('candidate_interview', { id: BOB_INTERVIEW, title: 'Bob', candidateId: BOB, ...scope });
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

	describe.each(CASES)('$service on $orm', ({ orm: ormType, table, service: name, byInterview }) => {
		let own: string;
		let others: string;
		let organizations: string;

		beforeEach(async () => {
			own = await criterion(table, ALICE_INTERVIEW);
			others = await criterion(table, BOB_INTERVIEW);
			organizations = await criterion(table, null);
		});

		const service = () => services(ormType)[name];
		const listed = (answer: { items: Row[] }) => answer.items.map(({ id }) => id);
		const mine = (ids: string[]) => ids.filter((id) => [own, others, organizations].includes(id));

		it('lists, pages and counts the rows of her own interviews only', async () => {
			asAlice();
			expect(mine(listed(await service().findAll()))).toEqual([own]);
			expect(mine(listed(await service().paginate({ take: 100 })))).toEqual([own]);
			expect(mine((await service().find()).map(({ id }: Row) => id))).toEqual([own]);
			// Her interview's rows from the earlier cases count too; none of Bob's or the organization's does.
			const hers = Number(
				(
					await dataSource.query(
						`SELECT COUNT(*) AS "n" FROM "${table}" WHERE "interviewId" = ? AND "deletedAt" IS NULL`,
						[ALICE_INTERVIEW]
					)
				)[0].n
			);
			expect(await service().countBy()).toBe(hers);
			expect(await service().count()).toBe(hers);
		});

		it('answers nothing for a filter on another interview, or on the organization’s rows', async () => {
			asAlice();
			expect(listed(await service().findAll({ where: { interviewId: BOB_INTERVIEW } }))).toEqual([]);
			expect(listed(await service().findAll({ where: { id: others } }))).toEqual([]);
			expect(listed(await service().findAll({ where: { id: organizations } }))).toEqual([]);
			expect(await service().countBy({ id: others })).toBe(0);
			expect(listed(await service().findAll({ where: { id: own } }))).toEqual([own]);
		});

		it('reads an empty list of conditions as no condition: her own rows only', async () => {
			asAlice();
			expect(mine(listed(await service().findAll({ where: [] })))).toEqual([own]);
			expect(mine((await service().find({ where: [] })).map(({ id }: Row) => id))).toEqual([own]);
			expect(mine(listed(await service().paginate({ where: [], take: 100 })))).toEqual([own]);
		});

		it('joins no relation for her, so the panel’s ratings and the interview stay out of the answer', async () => {
			asAlice();
			const [row] = (
				await service().findAll({ where: { id: own }, relations: ['interview', 'criterionsRatings'] })
			).items;
			expect(row.id).toBe(own);
			expect(row.interview?.title).toBeUndefined();
			expect(row.criterionsRatings).toBeUndefined();
		});

		it('answers a row of another interview, or of none, as a row that does not exist', async () => {
			asAlice();
			expect((await service().findOneByIdString(own)).id).toBe(own);
			await expect(service().findOneByIdString(others)).rejects.toMatchObject({ status: 404 });
			await expect(service().findOneByIdString(organizations)).rejects.toMatchObject({ status: 404 });
			expect(await service()[byInterview](BOB_INTERVIEW)).toEqual([]);
			expect((await service()[byInterview](ALICE_INTERVIEW)).map(({ id }: Row) => id)).toContain(own);
		});

		it('refuses a new row on another interview, or on none, and writes it on her own', async () => {
			asAlice();
			await expect(
				service().create({ name: 'smuggled', interviewId: BOB_INTERVIEW, organizationId: ORG })
			).rejects.toMatchObject({ status: 403 });
			await expect(
				service().create({ name: 'smuggled', interviewId: null, organizationId: ORG })
			).rejects.toMatchObject({
				status: 403
			});
			await expect(
				service().createBulk([{ name: 'smuggled', interviewId: BOB_INTERVIEW, organizationId: ORG }])
			).rejects.toMatchObject({ status: 403 });
			// An id makes it an upsert of Bob's row.
			await expect(
				service().create({ id: others, name: 'smuggled', interviewId: ALICE_INTERVIEW, organizationId: ORG })
			).rejects.toMatchObject({ status: 403 });
			expect(
				Number(
					(await dataSource.query(`SELECT COUNT(*) AS "n" FROM "${table}" WHERE "name" = 'smuggled'`))[0].n
				)
			).toBe(0);
			expect((await stored(table, others)).interviewId).toBe(BOB_INTERVIEW);

			const created = await service().create({ name: 'hers', interviewId: ALICE_INTERVIEW, organizationId: ORG });
			expect((await stored(table, created.id)).interviewId).toBe(ALICE_INTERVIEW);
		});

		it('refuses a row or a change that carries ratings, which are the panel’s', async () => {
			asAlice();
			await expect(
				service().create({
					name: 'rated',
					interviewId: ALICE_INTERVIEW,
					organizationId: ORG,
					criterionsRatings: [{ rating: 5 }]
				})
			).rejects.toMatchObject({ status: 403 });
			await expect(service().update(own, { criterionsRatings: [] })).rejects.toMatchObject({ status: 403 });
			expect(
				Number((await dataSource.query(`SELECT COUNT(*) AS "n" FROM "${table}" WHERE "name" = 'rated'`))[0].n)
			).toBe(0);
		});

		it('refuses to change another interview’s row, or to move her own onto it', async () => {
			asAlice();
			const before = await stored(table, others);
			await expect(service().update(others, { name: 'renamed', rating: 1 })).rejects.toMatchObject({
				status: 404
			});
			await expect(service().update(organizations, { name: 'renamed' })).rejects.toMatchObject({ status: 404 });
			await expect(service().update(own, { interviewId: BOB_INTERVIEW })).rejects.toMatchObject({ status: 403 });
			expect(await stored(table, others)).toEqual(before);
			expect((await stored(table, own)).interviewId).toBe(ALICE_INTERVIEW);

			await service().update(own, { name: 'renamed by her' });
			expect((await stored(table, own)).name).toBe('renamed by her');
		});

		it('removes, retires and restores her own rows only', async () => {
			asAlice();
			await expect(service().delete(others)).rejects.toMatchObject({ status: 404 });
			await expect(service().softRemove(others)).rejects.toMatchObject({ status: 404 });
			await dataSource.query(`UPDATE "${table}" SET "deletedAt" = '2026-01-02 00:00:00.000' WHERE "id" = ?`, [
				organizations
			]);
			await expect(service().softRecover(organizations)).rejects.toMatchObject({ status: 404 });
			expect((await stored(table, others)).deletedAt).toBeNull();
			expect((await stored(table, organizations)).deletedAt).not.toBeNull();

			await service().deleteMany([own, others]);
			expect(await stored(table, own)).toBeUndefined();
			expect(await stored(table, others)).toBeDefined();
		});

		it('leaves a tenant admin the whole tenant, as before', async () => {
			asAdmin();
			expect(mine(listed(await service().findAll())).sort()).toEqual([own, others, organizations].sort());
			expect((await service().findOneByIdString(others)).id).toBe(others);
			await service().update(others, { name: 'renamed by an admin' });
			expect((await stored(table, others)).name).toBe('renamed by an admin');
		});
	});

	it.each(ORMS)(
		'refuses a bulk re-rating of another interview’s technology to the caller, on %s',
		async (ormType) => {
			const own = await criterion('candidate_technology', ALICE_INTERVIEW, { rating: 1 });
			const others = await criterion('candidate_technology', BOB_INTERVIEW, { rating: 1 });
			const handler = new loaded.CandidateTechnologiesBulkUpdateHandler(services(ormType).technologies);
			asAlice();

			await expect(
				handler.execute(new loaded.CandidateTechnologiesBulkUpdateCommand([{ id: others, rating: 5 }]))
			).rejects.toMatchObject({ status: 404 });
			expect(Number((await stored('candidate_technology', others)).rating)).toBe(1);

			await handler.execute(new loaded.CandidateTechnologiesBulkUpdateCommand([{ id: own, rating: 5 }]));
			expect(Number((await stored('candidate_technology', own)).rating)).toBe(5);
		}
	);
});

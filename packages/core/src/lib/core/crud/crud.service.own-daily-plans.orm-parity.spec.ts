import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DailyPlanStatusEnum, PermissionsEnum } from '@gauzy/contracts';

/**
 * A filter by what a daily plan holds is open to an employee for their own plans. Each case runs the real
 * `CrudService` over the real entities on both ORMs, against one better-sqlite3 file. The caller and a colleague each
 * have a plan on the same task and in the same team, so a filter that met its two conditions on two different plans
 * would answer the task and the team.
 */

const TIMEOUT = 15 * 60 * 1000;

type Row = Record<string, any>;
type Orm = 'typeorm' | 'mikro-orm';
type Holder = 'Task' | 'OrganizationTeam' | 'Employee';

const ORMS: Orm[] = ['typeorm', 'mikro-orm'];

const id = (suffix: string) => `7f2b6c10-0000-4000-8000-00000000${suffix}`;

const TENANT = id('00a1');
const ORG = id('00b1');
const CALLER = id('00c1');
const COLLEAGUE = id('00c2');
const PLAN_OF_CALLER = id('00d1');
const PLAN_OF_COLLEAGUE = id('00d2');
const TASK = id('00e1');
const TEAM = id('00f1');
const NOBODY = id('ffff');

const OWN_HOURS = 4;
const COLLEAGUE_HOURS = 8;

const HOLDERS: { holder: Holder; row: string }[] = [
	{ holder: 'Task', row: TASK },
	{ holder: 'OrganizationTeam', row: TEAM },
	{ holder: 'Employee', row: CALLER }
];

const ON_EACH_ORM = ORMS.flatMap((orm) => HOLDERS.map((holder) => ({ orm, ...holder })));

const ownPlan = (content: Row): Row => ({ dailyPlans: { employeeId: CALLER, ...content } });
const ownPlanByRelation = (content: Row): Row => ({ dailyPlans: { employee: { id: CALLER }, ...content } });
const anyPlan = (content: Row): Row => ({ dailyPlans: content });

const OWN_CONTENT: Row = { workTimePlanned: OWN_HOURS };
const COLLEAGUE_CONTENT: Row = { workTimePlanned: COLLEAGUE_HOURS };

const REFUSED: [string, Row][] = [
	['no employee', { where: anyPlan(COLLEAGUE_CONTENT) }],
	['another employee', { where: anyPlan({ employeeId: COLLEAGUE, ...COLLEAGUE_CONTENT }) }],
	[
		'another employee through the relation',
		{ where: anyPlan({ employee: { id: COLLEAGUE }, ...COLLEAGUE_CONTENT }) }
	],
	['a list of employees', { where: anyPlan({ employeeId: [CALLER, COLLEAGUE], ...COLLEAGUE_CONTENT }) }],
	['an operator on the employee', { where: anyPlan({ employeeId: { $ne: CALLER }, ...COLLEAGUE_CONTENT }) }],
	['the employee in one alternative only', { where: [ownPlan(OWN_CONTENT), anyPlan(COLLEAGUE_CONTENT)] }],
	['the employee in another alternative', { where: [ownPlan({}), anyPlan(COLLEAGUE_CONTENT)] }],
	['the employee in another part of the filter', { where: { $and: [ownPlan({}), anyPlan(COLLEAGUE_CONTENT)] } }],
	['the employee as one of the choices', { where: anyPlan({ $or: [{ employeeId: CALLER }, COLLEAGUE_CONTENT] }) }],
	['the employee beside the plans', { where: { employeeId: CALLER, ...anyPlan(COLLEAGUE_CONTENT) } }],
	['the content under a joined key', { where: { ...ownPlan({}), 'dailyPlans.workTimePlanned': COLLEAGUE_HOURS } }],
	['a turned around filter', { where: { $not: ownPlan(OWN_CONTENT) } }],
	['a condition on the whole list of plans', { where: ownPlan({ $some: COLLEAGUE_CONTENT }) }],
	['the plans a plan of theirs leads to', { where: ownPlan({ tasks: anyPlan(COLLEAGUE_CONTENT) }) }],
	['a sort', { where: ownPlan(OWN_CONTENT), order: anyPlan({ workTimePlanned: 'DESC' }) }]
];

describe('conditions on the own daily plans', () => {
	const file = path.join(os.tmpdir(), `gauzy-own-daily-plans-${process.pid}-${Date.now()}.sqlite3`);

	let loaded: Row = {};
	let dataSource: any;
	let orm: any;
	let request: { query?: unknown };

	const service = (ormType: Orm, holder: Holder): Row => {
		const entity = loaded.entities[holder];
		const instance = new loaded.CrudService(
			dataSource.getRepository(entity),
			// A fork per call, so one case's identity map never answers for another's rows
			new loaded.MikroOrmBaseEntityRepository(orm.em.fork(), entity)
		);
		// The ORM is a module constant of the CRUD base, read when the registry loaded
		Object.defineProperty(instance, 'ormType', { get: () => ormType });
		return instance;
	};

	/** What the holder's list answers when the caller sends these options. */
	const idsOf = async (ormType: Orm, holder: Holder, options: Row): Promise<string[]> => {
		request = { query: options };
		const { items } = await service(ormType, holder).findAll(options);
		return items.map((item: Row) => item.id);
	};

	const insert = async (table: string, row: Row): Promise<void> => {
		const columns = Object.keys(row);
		const names = columns.map((column) => `"${column}"`).join(', ');
		const values = columns.map(() => '?').join(', ');
		await dataSource.query(
			`INSERT INTO "${table}" (${names}) VALUES (${values})`,
			columns.map((column) => row[column])
		);
	};

	const actAs = (employeeId: string | undefined, granted: PermissionsEnum[]) => {
		const context = loaded.RequestContext;
		const user = { id: id('0001'), tenantId: TENANT, employeeId };
		jest.spyOn(context, 'currentRequestContext').mockReturnValue({ _req: {} });
		jest.spyOn(context, 'currentRequest').mockImplementation(() => request);
		jest.spyOn(context, 'currentUser').mockReturnValue(user);
		jest.spyOn(context, 'hasPermission').mockImplementation((permission: PermissionsEnum) =>
			granted.includes(permission)
		);
		jest.spyOn(context, 'hasAnyPermission').mockImplementation((permissions: PermissionsEnum[]) =>
			permissions.some((permission) => granted.includes(permission))
		);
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

				// Must be first: loads the entity graph before a service pulls an entity
				const entities = require('../entities/internal');

				const { coreEntities } = require('../entities');
				const { DataSource } = require('typeorm');
				const { MikroORM, EntityCaseNamingStrategy } = require('@mikro-orm/core');
				const { BetterSqliteDriver } = require('@mikro-orm/better-sqlite');
				const { SoftDeleteHandler } = require('mikro-orm-soft-delete');
				const {
					MIKRO_ORM_AUTO_JOIN_REFS_FOR_FILTERS,
					TYPEORM_INVALID_WHERE_VALUES_BEHAVIOR
				} = require('@gauzy/config');

				loaded = {
					entities,
					RequestContext: require('../context/request-context').RequestContext,
					CrudService: require('./crud.service').CrudService,
					MikroOrmBaseEntityRepository: require('../repository/mikro-orm-base-entity.repository')
						.MikroOrmBaseEntityRepository
				};

				// TypeORM creates the tables, as the migrations do in an installation; both ORMs then use them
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

		const scope = { tenantId: TENANT, organizationId: ORG };
		await insert('tenant', { id: TENANT, name: 'tenant' });
		await insert('organization', { id: ORG, name: 'organization', tenantId: TENANT, currency: 'EUR' });
		await insert('organization_team', { id: TEAM, name: 'team', ...scope });
		await insert('task', { id: TASK, title: 'task', status: 'open', ...scope });
		for (const [employeeId, planId, workTimePlanned] of [
			[CALLER, PLAN_OF_CALLER, OWN_HOURS],
			[COLLEAGUE, PLAN_OF_COLLEAGUE, COLLEAGUE_HOURS]
		]) {
			await insert('employee', { id: employeeId, userId: employeeId, ...scope });
			await insert('daily_plan', {
				id: planId,
				employeeId,
				organizationTeamId: TEAM,
				date: '2026-12-28 00:00:00.000',
				workTimePlanned,
				status: DailyPlanStatusEnum.OPEN,
				...scope
			});
			await insert('daily_plan_task', { dailyPlanId: planId, taskId: TASK });
		}
	}, TIMEOUT);

	afterAll(async () => {
		await orm?.close(true);
		await dataSource?.destroy();
		try {
			fs.unlinkSync(file);
		} catch {
			// The file is the operating system's temporary directory's to reclaim
		}
	});

	beforeEach(() => actAs(CALLER, [PermissionsEnum.DAILY_PLAN_READ]));

	afterEach(() => jest.restoreAllMocks());

	describe.each(ON_EACH_ORM)('from $holder, on $orm', ({ orm: ormType, holder, row }) => {
		it.each([
			['employeeId', ownPlan],
			['employee.id', ownPlanByRelation]
		])('matches the plan of the employee named by %s, and no other', async (_label, planWith) => {
			await expect(idsOf(ormType, holder, { where: planWith(OWN_CONTENT) })).resolves.toEqual([row]);
			await expect(idsOf(ormType, holder, { where: planWith(COLLEAGUE_CONTENT) })).resolves.toEqual([]);
		});

		it('matches it on a page that loads the plans too', async () => {
			const page = { take: 5, skip: 0, relations: { dailyPlans: true } };

			await expect(idsOf(ormType, holder, { ...page, where: ownPlan(OWN_CONTENT) })).resolves.toEqual([row]);
			await expect(idsOf(ormType, holder, { ...page, where: ownPlan(COLLEAGUE_CONTENT) })).resolves.toEqual([]);
		});

		it('takes alternatives that each name the employee, or no plan content', async () => {
			const matching = [ownPlan(COLLEAGUE_CONTENT), ownPlan(OWN_CONTENT)];
			const missing = [ownPlan(COLLEAGUE_CONTENT), { id: NOBODY }, { dailyPlans: { id: NOBODY } }];

			await expect(idsOf(ormType, holder, { where: matching })).resolves.toEqual([row]);
			await expect(idsOf(ormType, holder, { where: missing })).resolves.toEqual([]);
		});

		it.each(REFUSED)('refuses %s', async (_label, options) => {
			await expect(idsOf(ormType, holder, options)).rejects.toMatchObject({ status: 403 });
		});
	});

	describe.each(HOLDERS)('from $holder, with the operators of MikroORM', ({ holder, row }) => {
		it.each([
			['a comparison', ownPlan({ workTimePlanned: { $lt: 5 } }), ownPlan({ workTimePlanned: { $gt: 5 } })],
			[
				'a choice',
				ownPlan({ $or: [OWN_CONTENT] }),
				ownPlan({ $or: [COLLEAGUE_CONTENT, { workTimePlanned: 9 }] })
			],
			['a group', ownPlan({ $and: [OWN_CONTENT] }), ownPlan({ $and: [COLLEAGUE_CONTENT] })],
			['a negation', ownPlan({ $not: COLLEAGUE_CONTENT }), ownPlan({ $not: OWN_CONTENT })],
			[
				'parts that each name the employee',
				{ $and: [ownPlan(OWN_CONTENT), ownPlan({ status: DailyPlanStatusEnum.OPEN })] },
				{ $and: [ownPlan(OWN_CONTENT), ownPlan(COLLEAGUE_CONTENT)] }
			]
		])('keeps %s to the own plan', async (_label, matching, missing) => {
			await expect(idsOf('mikro-orm', holder, { where: matching })).resolves.toEqual([row]);
			await expect(idsOf('mikro-orm', holder, { where: missing })).resolves.toEqual([]);
		});
	});

	it('says how to filter by the own plans', async () => {
		await expect(idsOf('typeorm', 'Task', { where: anyPlan(OWN_CONTENT) })).rejects.toThrow(
			/add your own employeeId to the filter/
		);
	});

	it('refuses a caller without an employee', async () => {
		actAs(undefined, [PermissionsEnum.DAILY_PLAN_READ]);

		await expect(
			idsOf('typeorm', 'Task', { where: anyPlan({ employeeId: undefined, ...COLLEAGUE_CONTENT }) })
		).rejects.toMatchObject({ status: 403 });
	});
});

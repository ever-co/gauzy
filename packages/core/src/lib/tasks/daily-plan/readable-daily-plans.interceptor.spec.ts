// Must stay first: loads the entity graph before an entity is read (see user.create.handler.spec.ts).
import '../../core/entities/internal';

import { CallHandler, ExecutionContext } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { lastValueFrom, of } from 'rxjs';
import { DataSource, Table } from 'typeorm';
import { ID, PermissionsEnum } from '@gauzy/contracts';
import { coreEntities } from '../../core/entities';
import { DailyPlan, Employee } from '../../core/entities/internal';
import { RequestContext } from '../../core/context';
import { DailyPlanModule } from './daily-plan.module';
import { DailyPlanService } from './daily-plan.service';
import { ReadableDailyPlansInterceptor } from './readable-daily-plans.interceptor';

const TIMEOUT = 5 * 60 * 1000;
const id = (suffix: string): ID => `4d000000-0000-4000-8000-0000000000${suffix}`;
const TENANT = id('a1');
const ORGANIZATION = id('a2');
const MARIE = id('b1');
const PAUL = id('b2');
const SHARED_TEAM = id('c1');
const OTHER_TEAM = id('c2');
const OWN_PLAN = id('d1');
const PLAN_IN_SHARED_TEAM = id('d2');
const PLAN_IN_OTHER_TEAM = id('d3');
const PLAN_WITHOUT_TEAM = id('d4');

/** The daily plans an employee is read with, as a caller who asks for that relation receives them. SQLite. */
describe('ReadableDailyPlansInterceptor', () => {
	let dataSource: DataSource;
	let interceptor: ReadableDailyPlansInterceptor;
	let granted: PermissionsEnum[];
	let callerEmployeeId: ID | null;
	let isMemberOfTeam: jest.Mock;
	let canManageEmployee: jest.Mock;

	beforeAll(async () => {
		dataSource = new DataSource({
			type: 'better-sqlite3',
			database: ':memory:',
			entities: coreEntities,
			synchronize: false,
			logging: false
		});
		await dataSource.initialize();
		// Only the tables these reads join exist, so the keys that point at the others are not checked
		await dataSource.query('PRAGMA foreign_keys = OFF');
		const queryRunner = dataSource.createQueryRunner();
		for (const name of ['Employee', 'DailyPlan']) {
			await queryRunner.createTable(Table.create(dataSource.getMetadata(name), dataSource.driver));
		}

		const scope = { tenantId: TENANT, organizationId: ORGANIZATION };
		await dataSource.getRepository('Employee').insert([
			{ id: MARIE, ...scope, userId: id('e1') },
			{ id: PAUL, ...scope, userId: id('e2') }
		]);
		const day = { ...scope, date: new Date('2026-12-01T00:00:00Z'), workTimePlanned: 4, status: 'open' };
		await dataSource.getRepository('DailyPlan').insert([
			{ id: OWN_PLAN, ...day, employeeId: MARIE, organizationTeamId: OTHER_TEAM },
			{ id: PLAN_IN_SHARED_TEAM, ...day, employeeId: PAUL, organizationTeamId: SHARED_TEAM },
			{ id: PLAN_IN_OTHER_TEAM, ...day, employeeId: PAUL, organizationTeamId: OTHER_TEAM },
			{ id: PLAN_WITHOUT_TEAM, ...day, employeeId: PAUL, organizationTeamId: null }
		]);
	}, TIMEOUT);

	afterAll(async () => {
		if (dataSource?.isInitialized) {
			await dataSource.destroy();
		}
	});

	beforeEach(() => {
		granted = [PermissionsEnum.DAILY_PLAN_READ];
		callerEmployeeId = MARIE;
		isMemberOfTeam = jest.fn(async (_employeeId: ID, teamId: ID) => teamId === SHARED_TEAM);
		canManageEmployee = jest.fn(async () => false);
		const service = new DailyPlanService(
			dataSource.getRepository(DailyPlan) as never,
			{} as never,
			{} as never,
			{} as never,
			{ isMemberOfTeam, canManageEmployee } as never
		);
		interceptor = new ReadableDailyPlansInterceptor(service);

		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(TENANT);
		jest.spyOn(RequestContext, 'currentUser').mockImplementation(() => ({ employeeId: callerEmployeeId }) as never);
		jest.spyOn(RequestContext, 'hasPermission').mockImplementation((permission: PermissionsEnum) =>
			granted.includes(permission)
		);
		jest.spyOn(RequestContext, 'hasAnyPermission').mockImplementation((permissions: PermissionsEnum[]) =>
			permissions.some((permission) => granted.includes(permission))
		);
	});

	afterEach(() => jest.restoreAllMocks());

	/** The employees of a list read with their plans, before anything is left out. */
	async function employeesWithPlans(): Promise<Employee[]> {
		return await dataSource.getRepository(Employee).find({ relations: { dailyPlans: true }, order: { id: 'ASC' } });
	}

	async function intercept(answer: unknown, query: object, type = 'http'): Promise<any> {
		const request = { query, body: {} };
		const context = { getType: () => type, switchToHttp: () => ({ getRequest: () => request }) };
		const next: CallHandler = { handle: () => of(answer) };
		return await lastValueFrom(interceptor.intercept(context as unknown as ExecutionContext, next));
	}

	/** The ids of the plans answered for Marie and for Paul, reached as the members of a team. */
	async function answeredPlans(): Promise<{ marie: ID[]; paul: ID[] }> {
		const [marie, paul] = await employeesWithPlans();
		const team = { members: [{ employee: marie }, { employee: paul }] };
		const answer = await intercept({ items: [team], total: 1 }, { relations: ['members.employee.dailyPlans'] });
		const [first, second] = answer.items[0].members;
		const idsOf = (employee: Employee) => employee.dailyPlans.map((plan) => plan.id).sort();
		return { marie: idsOf(first.employee), paul: idsOf(second.employee) };
	}

	it('is registered for every route of the application', () => {
		const providers = Reflect.getMetadata('providers', DailyPlanModule);

		expect(providers).toContainEqual({ provide: APP_INTERCEPTOR, useClass: ReadableDailyPlansInterceptor });
	});

	it('answers a member their own plans and those of a team they belong to, of all the read loads', async () => {
		const [, paul] = await employeesWithPlans();
		expect(paul.dailyPlans).toHaveLength(3);

		expect(await answeredPlans()).toEqual({ marie: [OWN_PLAN], paul: [PLAN_IN_SHARED_TEAM] });
	});

	it('answers a plan of no team to a manager of its employee', async () => {
		canManageEmployee.mockResolvedValue(true);

		expect((await answeredPlans()).paul).toEqual([PLAN_IN_SHARED_TEAM, PLAN_WITHOUT_TEAM]);
		expect(canManageEmployee).toHaveBeenCalledWith(PAUL, undefined, ORGANIZATION);
	});

	it('answers only their own plans to a member without a grant of the plan routes', async () => {
		granted = [];

		expect(await answeredPlans()).toEqual({ marie: [OWN_PLAN], paul: [] });
	});

	it.each([
		['may act for any employee', [PermissionsEnum.DAILY_PLAN_READ, PermissionsEnum.CHANGE_SELECTED_EMPLOYEE], MARIE],
		['views the whole organization without being an employee', [PermissionsEnum.ALL_ORG_VIEW], null]
	])('answers every plan to a caller who %s', async (_caller, permissions, employeeId) => {
		granted = permissions;
		callerEmployeeId = employeeId;

		expect((await answeredPlans()).paul).toHaveLength(3);
	});

	it('answers no plan to a caller without an employee who does not view the whole organization', async () => {
		callerEmployeeId = null;

		expect(await answeredPlans()).toEqual({ marie: [], paul: [] });
	});

	it('leaves out a plan read without its id', async () => {
		const answer = await intercept(
			{ dailyPlans: [{ workTimePlanned: 4 }, null] },
			{ relations: { dailyPlans: 'true' } }
		);

		expect(answer).toEqual({ dailyPlans: [] });
	});

	it('looks each team up once', async () => {
		await answeredPlans();

		expect(isMemberOfTeam.mock.calls.map(([, teamId]) => teamId).sort()).toEqual([SHARED_TEAM, OTHER_TEAM]);
	});

	it('leaves the answer of a request that does not name the plans as it is', async () => {
		const [, paul] = await employeesWithPlans();

		const answer = await intercept(paul, { relations: ['user'] });

		expect(answer).toBe(paul);
		expect(answer.dailyPlans).toHaveLength(3);
		expect(isMemberOfTeam).not.toHaveBeenCalled();
	});
});

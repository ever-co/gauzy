// Must stay first: loads the entity graph before an entity is read (see user.create.handler.spec.ts).
import '../entities/internal';

import { ForbiddenException } from '@nestjs/common';
import { DataSource, Table } from 'typeorm';
import { DailyPlanStatusEnum, PermissionsEnum } from '@gauzy/contracts';
import { coreEntities } from '../entities';
import { DailyPlan, Employee } from '../entities/internal';
import { RequestContext } from '../context';
import { MultiORMEnum } from '../utils';
import { CrudService } from './crud.service';

const TIMEOUT = 5 * 60 * 1000;
const TENANT = '6e000000-0000-4000-8000-0000000000a1';
const CALLER = '6e000000-0000-4000-8000-0000000000b1';
const COLLEAGUE = '6e000000-0000-4000-8000-0000000000b2';
const PLAN_OF_CALLER = '6e000000-0000-4000-8000-0000000000c1';
const PLAN_OF_COLLEAGUE = '6e000000-0000-4000-8000-0000000000c2';

const { ALL_ORG_VIEW, CHANGE_SELECTED_EMPLOYEE, DAILY_PLAN_READ } = PermissionsEnum;

class Employees extends CrudService<Employee> {}

type Conditions = Record<string, unknown>;

/**
 * The daily plans loaded beside a record are answered without those the caller may not read. A filter or a sort cannot
 * leave them out, so it takes the right to read them all, or the own employee named beside the content (see
 * `crud.service.own-daily-plans.orm-parity.spec.ts`).
 */
describe('conditions through the daily plans', () => {
	let dataSource: DataSource;
	let employees: Employees;
	let granted: PermissionsEnum[];
	let employeeId: string | undefined;
	let request: { query?: unknown };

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

		for (const [id, planId, workTimePlanned] of [
			[CALLER, PLAN_OF_CALLER, 4],
			[COLLEAGUE, PLAN_OF_COLLEAGUE, 8]
		] as const) {
			await dataSource.getRepository(Employee).insert({ id, tenantId: TENANT, userId: id });
			await dataSource.getRepository(DailyPlan).insert({
				id: planId,
				tenantId: TENANT,
				employeeId: id,
				date: new Date('2026-12-28T00:00:00.000Z'),
				workTimePlanned,
				status: DailyPlanStatusEnum.OPEN
			});
		}

		employees = new Employees(dataSource.getRepository(Employee), {} as never);
	}, TIMEOUT);

	afterAll(() => dataSource?.destroy());

	beforeEach(() => {
		granted = [DAILY_PLAN_READ];
		employeeId = CALLER;
		request = {};
		jest.spyOn(RequestContext, 'currentRequestContext').mockReturnValue({ _req: {} } as never);
		jest.spyOn(RequestContext, 'currentRequest').mockImplementation(() => request as never);
		jest.spyOn(RequestContext, 'currentUser').mockImplementation(() => ({ employeeId }) as never);
		jest.spyOn(RequestContext, 'hasPermission').mockImplementation((permission) => granted.includes(permission));
		jest.spyOn(RequestContext, 'hasAnyPermission').mockImplementation((permissions) =>
			permissions.some((permission) => granted.includes(permission))
		);
	});

	afterEach(() => jest.restoreAllMocks());

	async function idsOf(options: Conditions, service = employees): Promise<string[]> {
		request = { query: options };
		const { items } = await service.findAll(options as never);
		return items.map(({ id }) => id);
	}

	const CONTENT_CONDITIONS: [string, Conditions][] = [
		['a filter', { where: { dailyPlans: { workTimePlanned: 8 } } }],
		['a filter through what a plan leads to', { where: { dailyPlans: { employee: { id: COLLEAGUE } } } }],
		['a sort', { order: { dailyPlans: { workTimePlanned: 'desc' } } }]
	];

	it.each(CONTENT_CONDITIONS)('refuses %s to a caller who reads only some of the plans', async (_label, options) => {
		await expect(idsOf(options)).rejects.toThrow(ForbiddenException);
	});

	it.each(CONTENT_CONDITIONS)('refuses %s under MikroORM too, before the read', async (_label, options) => {
		const findAndCount = jest.fn();
		const underMikroOrm = new Employees(dataSource.getRepository(Employee), { findAndCount } as never);
		Object.defineProperty(underMikroOrm, 'ormType', { value: MultiORMEnum.MikroORM });

		await expect(idsOf(options, underMikroOrm)).rejects.toThrow(ForbiddenException);
		expect(findAndCount).not.toHaveBeenCalled();
	});

	it('answers a caller who may act for any employee', async () => {
		granted = [DAILY_PLAN_READ, CHANGE_SELECTED_EMPLOYEE];

		await expect(idsOf({ where: { dailyPlans: { workTimePlanned: 8 } } })).resolves.toEqual([COLLEAGUE]);
	});

	it('answers a caller who views the whole organization without being an employee', async () => {
		granted = [ALL_ORG_VIEW];
		employeeId = undefined;

		await expect(idsOf({ where: { dailyPlans: { workTimePlanned: 8 } } })).resolves.toEqual([COLLEAGUE]);
	});

	it('keeps the filter on the id of a plan open', async () => {
		await expect(idsOf({ where: { dailyPlans: { id: PLAN_OF_CALLER } } })).resolves.toEqual([CALLER]);
	});

	it('keeps a condition the server builds', async () => {
		request = { query: { where: { tenantId: TENANT } } };

		const { items } = await employees.findAll({ where: { dailyPlans: { workTimePlanned: 4 } } } as never);

		expect(items.map(({ id }) => id)).toEqual([CALLER]);
	});
});

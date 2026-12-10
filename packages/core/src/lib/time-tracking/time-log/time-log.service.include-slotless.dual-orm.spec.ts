import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/**
 * The entry list (`GET /timesheet/time-log`) beside the project budget that counts the same time, on one SQLite
 * database with the tables TypeORM creates, read through both ORMs.
 *
 * The budget counts every worked log of the project in the range; through TypeORM the entry list keeps to the logs
 * that hold a live time slot, so the details of a budget listed less time than the budget states (ever-co/gauzy#12400):
 * imported or restored time, and a timer that has not sent its first slot, hold none. The list answers those logs when
 * the request asks (`includeSlotless`), and only then:
 *
 * - without the opt-in (left out, or false) the list is the one it always was, through each ORM;
 * - with it the list holds every worked log of the project in the range, with or without a slot, and adds up to the
 *   budget's spent time; never a break, a deleted log, another project's log or one outside the range;
 * - a request that also names an activity range keeps to the logs with a slot in it;
 * - the daily report, which shares the list's filters, answers the same with and without it.
 *
 * The MikroORM list never required a slot (only an activity range holds it to one), so the opt-in changes nothing there.
 *
 * The comparison with the budget stands on a project whose live logs are all worked logs of the range. Through TypeORM
 * the budget line adds every live log of a project it lists: the `timeLogs` relation it sums is joined apart from the
 * join its range, type and employee conditions filter, which only decide whether the project is listed. A break or a
 * log outside the range on that project would be in its spent time and not in any list of the range; they are on the
 * second project here, where the list's own bounds are shown.
 */
const TIMEOUT = 15 * 60 * 1000;

const TENANT = '11111111-1111-4111-8111-111111111111';
const ORGANIZATION = '22222222-2222-4222-8222-222222222222';
const USERS = ['44444444-4444-4444-8444-444444444441', '44444444-4444-4444-8444-444444444442'];
const EMPLOYEES = ['55555555-5555-4555-8555-555555555551', '55555555-5555-4555-8555-555555555552'];
const PROJECT = '66666666-6666-4666-8666-666666666661';
const OTHER_PROJECT = '66666666-6666-4666-8666-666666666662';
const TRACKED = '77777777-7777-4777-8777-777777777771';
const IMPORTED = '77777777-7777-4777-8777-777777777772';
const RESTORED = '77777777-7777-4777-8777-777777777773';
const BREAK = '77777777-7777-4777-8777-777777777774';
const DELETED = '77777777-7777-4777-8777-777777777775';
const TRACKED_LATER = '77777777-7777-4777-8777-777777777776';
const OTHER_IMPORTED = '77777777-7777-4777-8777-777777777777';
const OTHER_NEXT_MONTH = '77777777-7777-4777-8777-777777777778';
const SLOTS = [
	'88888888-8888-4888-8888-888888888881',
	'88888888-8888-4888-8888-888888888882',
	'88888888-8888-4888-8888-888888888883'
];

/** The seconds each log of the project lasts. */
const SECONDS: Record<string, number> = {
	[TRACKED]: 3600,
	[IMPORTED]: 3600,
	[RESTORED]: 1800,
	[TRACKED_LATER]: 1200
};

interface OrmReads {
	/** The ids the list answers, in its order. */
	plain: string[];
	explicitlyOff: string[];
	withSlotless: string[];
	withSlotlessInActivityRange: string[];
	/** The list of the second project with the opt-in: its break and its log outside the range stay out. */
	otherProjectWithSlotless: string[];
	/** The whole answers, as the API serializes them, to compare the list without the opt-in with itself. */
	plainAnswer: unknown;
	explicitlyOffAnswer: unknown;
	/** With the opt-in and the `timeSlots` relation: how many slots each log brings, and its duration. */
	slotsByLog: Record<string, number>;
	durationByLog: Record<string, number>;
	/** The project's budget line. */
	budget: any[];
	/** The daily report's total per day, without and with the opt-in. */
	dailyPlain: unknown;
	dailyWithSlotless: unknown;
}

interface Measured {
	mikroOrm: OrmReads;
	typeOrm: OrmReads;
	/** The TypeORM list reads' own SELECT on `time_log`, without and with the opt-in. */
	typeOrmStatements: { plain: string; withSlotless: string };
}

async function measure(): Promise<Measured> {
	const previous = { DB_ORM: process.env.DB_ORM, DB_TYPE: process.env.DB_TYPE };
	process.env.DB_ORM = 'mikro-orm';
	process.env.DB_TYPE = 'better-sqlite3';
	const file = path.join(os.tmpdir(), `gauzy-time-log-include-slotless-${process.pid}-${Date.now()}.sqlite3`);
	const measured = { typeOrmStatements: {} } as Measured;
	let dataSource: any;

	try {
		await jest.isolateModulesAsync(async () => {
			const { coreEntities } = require('../../core/entities');
			const { dbMikroOrmConnectionConfig } = require('@gauzy/config');
			const { DataSource } = require('typeorm');
			const { MikroORM } = require('@mikro-orm/core');
			const { instanceToPlain } = require('class-transformer');
			const { MultiORMEnum } = require('../../core/utils');
			const { CrudService } = require('../../core/crud/crud.service');
			const { RequestContext } = require('../../core/context');
			const { TimeLog } = require('./time-log.entity');
			const { TimeLogService } = require('./time-log.service');
			const { MikroOrmTimeLogRepository } = require('./repository/mikro-orm-time-log.repository');
			const { OrganizationProject } = require('../../organization-project/organization-project.entity');
			const { OrganizationContact } = require('../../organization-contact/organization-contact.entity');
			const { GetTimeLogGroupByDateCommand } = require('./commands');
			const { GetTimeLogGroupByDateHandler } = require('./commands/handlers/get-time-log-group-by-date.handler');

			const statements: string[] = [];
			dataSource = new DataSource({
				type: 'better-sqlite3',
				database: file,
				entities: coreEntities,
				synchronize: true,
				logging: true,
				logger: {
					logQuery: (query: string) => statements.push(query),
					logQueryError: () => undefined,
					logQuerySlow: () => undefined,
					logSchemaBuild: () => undefined,
					logMigration: () => undefined,
					log: () => undefined
				}
			});
			await dataSource.initialize();

			// The custom-fields placeholder column the migrations add, which synchronize leaves out.
			for (const table of ['employee', 'time_log', 'time_slot', 'organization_project', 'organization_contact']) {
				const columns: any[] = await dataSource.query(`PRAGMA table_info("${table}")`);
				const hasPlaceholder = columns.some((column) => column.name === 'fix_relational_custom_fields');
				if (!hasPlaceholder) {
					await dataSource.query(`ALTER TABLE "${table}" ADD COLUMN "fix_relational_custom_fields" boolean`);
				}
			}

			/** A row with the columns given, and a placeholder in every other NOT NULL column without a default. */
			const insert = async (table: string, row: Record<string, unknown>) => {
				const columns: any[] = await dataSource.query(`PRAGMA table_info("${table}")`);
				const values: Record<string, unknown> = { ...row };
				for (const column of columns) {
					const needsPlaceholder =
						!(column.name in values) && column.notnull && column.dflt_value === null && !column.pk;
					if (!needsPlaceholder) continue;
					const type = String(column.type).toLowerCase();
					let placeholder: unknown = 'x';
					if (/date|time/.test(type)) placeholder = '2026-01-01 00:00:00';
					if (/int|bool|numeric|decimal|real|float/.test(type)) placeholder = 0;
					values[column.name] = placeholder;
				}
				const keys = Object.keys(values);
				const names = keys.map((key) => `"${key}"`).join(', ');
				const marks = keys.map(() => '?').join(', ');
				await dataSource.query(
					`INSERT INTO "${table}" (${names}) VALUES (${marks})`,
					keys.map((key) => values[key])
				);
			};

			const scope = { tenantId: TENANT, organizationId: ORGANIZATION };
			await dataSource.query('PRAGMA foreign_keys = OFF');
			await insert('tenant', { id: TENANT, name: 'Tenant' });
			await insert('organization', { id: ORGANIZATION, tenantId: TENANT, name: 'Organization', currency: 'EUR' });
			// A budget of ten hours on the project
			await insert('organization_project', {
				...scope,
				id: PROJECT,
				name: 'Client Portal',
				budget: 10,
				budgetType: 'hours'
			});
			await insert('organization_project', {
				...scope,
				id: OTHER_PROJECT,
				name: 'Other',
				budget: 10,
				budgetType: 'hours'
			});
			for (const [index, name] of ['Ada', 'Grace'].entries()) {
				await insert('user', { id: USERS[index], tenantId: TENANT, firstName: name, lastName: 'L' });
				await insert('employee', { ...scope, id: EMPLOYEES[index], userId: USERS[index] });
			}

			// The logs (UTC), on 2026-03-02 unless said otherwise. On the project:
			// - TRACKED        Ada   09:00-10:00, one live slot
			// - IMPORTED       Grace 10:00-11:00 MANUAL, no slot (written by an import)
			// - RESTORED       Ada   11:00-11:30, its only slot deleted
			// - DELETED        Grace 13:00-14:00, deleted, no slot
			// - TRACKED_LATER  Grace 15:00-15:20, one live slot
			// On the other project, none with a slot:
			// - BREAK            Ada 12:00-12:15, a break: no slot by design, never spent time
			// - OTHER_IMPORTED   Ada 16:00-17:00
			// - OTHER_NEXT_MONTH Ada 2026-04-01 09:00-10:00: outside the range
			type LogRow = [string, string, string, string, string, string, string | null];
			const logs: LogRow[] = [
				[TRACKED, EMPLOYEES[0], PROJECT, '2026-03-02 09:00:00', '2026-03-02 10:00:00', 'TRACKED', null],
				[IMPORTED, EMPLOYEES[1], PROJECT, '2026-03-02 10:00:00', '2026-03-02 11:00:00', 'MANUAL', null],
				[RESTORED, EMPLOYEES[0], PROJECT, '2026-03-02 11:00:00', '2026-03-02 11:30:00', 'TRACKED', null],
				[BREAK, EMPLOYEES[0], OTHER_PROJECT, '2026-03-02 12:00:00', '2026-03-02 12:15:00', 'BREAK', null],
				[
					DELETED,
					EMPLOYEES[1],
					PROJECT,
					'2026-03-02 13:00:00',
					'2026-03-02 14:00:00',
					'TRACKED',
					'2026-03-03 00:00:00'
				],
				[TRACKED_LATER, EMPLOYEES[1], PROJECT, '2026-03-02 15:00:00', '2026-03-02 15:20:00', 'TRACKED', null],
				[
					OTHER_IMPORTED,
					EMPLOYEES[0],
					OTHER_PROJECT,
					'2026-03-02 16:00:00',
					'2026-03-02 17:00:00',
					'TRACKED',
					null
				],
				[
					OTHER_NEXT_MONTH,
					EMPLOYEES[0],
					OTHER_PROJECT,
					'2026-04-01 09:00:00',
					'2026-04-01 10:00:00',
					'TRACKED',
					null
				]
			];
			for (const [id, employeeId, projectId, startedAt, stoppedAt, logType, deletedAt] of logs) {
				await insert('time_log', {
					...scope,
					id,
					employeeId,
					projectId,
					startedAt,
					stoppedAt,
					logType,
					isBillable: 1,
					isRunning: 0,
					...(deletedAt ? { deletedAt } : {})
				});
			}
			// The slots (600 s each, half of it active): one on TRACKED, one on RESTORED but deleted, one on TRACKED_LATER
			const slots: Array<[string, string, string, string, string | null]> = [
				[SLOTS[0], TRACKED, EMPLOYEES[0], '2026-03-02 09:00:00', null],
				[SLOTS[1], RESTORED, EMPLOYEES[0], '2026-03-02 11:00:00', '2026-03-02 11:40:00'],
				[SLOTS[2], TRACKED_LATER, EMPLOYEES[1], '2026-03-02 15:00:00', null]
			];
			for (const [id, timeLogId, employeeId, startedAt, deletedAt] of slots) {
				await insert('time_slot', {
					...scope,
					id,
					employeeId,
					startedAt,
					duration: 600,
					overall: 300,
					keyboard: 0,
					mouse: 0,
					...(deletedAt ? { deletedAt } : {})
				});
				await insert('time_slot_time_logs', { timeSlotId: id, timeLogId });
			}

			// Ada, who may read every employee's time.
			jest.spyOn(RequestContext, 'currentUser').mockReturnValue({
				id: USERS[0],
				tenantId: TENANT,
				employeeId: EMPLOYEES[0]
			} as any);
			jest.spyOn(RequestContext, 'currentUserId').mockReturnValue(USERS[0]);
			jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(TENANT);
			jest.spyOn(RequestContext, 'currentOrganizationId').mockReturnValue(ORGANIZATION);
			jest.spyOn(RequestContext, 'currentEmployeeId').mockReturnValue(EMPLOYEES[0]);
			jest.spyOn(RequestContext, 'hasPermission').mockReturnValue(true);
			jest.spyOn(RequestContext, 'hasRoles').mockReturnValue(true);

			// The daily report groups through the command bus: the real group-by-date handler answers it
			const groupByDate = new GetTimeLogGroupByDateHandler();
			const commandBus = {
				execute: async (command: unknown) => {
					if (command instanceof GetTimeLogGroupByDateCommand) {
						return groupByDate.execute(command as any);
					}
					throw new Error('unexpected command');
				}
			};
			const service = (mikroOrmRepository: unknown) =>
				new TimeLogService(
					dataSource.getRepository(TimeLog),
					mikroOrmRepository,
					{} as any,
					dataSource.getRepository(OrganizationProject),
					dataSource.getRepository(OrganizationContact),
					commandBus as any,
					{ canManageEmployees: async () => true } as any
				);

			// What the budget details ask: the report's range and the project
			const request = {
				tenantId: TENANT,
				organizationId: ORGANIZATION,
				startDate: '2026-03-01T00:00:00.000Z',
				endDate: '2026-03-31T23:59:59.000Z',
				timeZone: 'Etc/UTC',
				projectIds: [PROJECT]
			};
			// As the API answers: through class-transformer (TransformInterceptor), then as JSON
			const read = async (run: () => Promise<any>) => JSON.parse(JSON.stringify(instanceToPlain(await run())));
			const ids = (logs: any[]) => logs.map((log) => log.id);
			const dayTotals = (daily: any[]) => daily.map((day) => ({ date: day.date, sum: day.sum }));

			const reads = async (target: () => any, selects?: { plain?: string; withSlotless?: string }) => {
				const listSelect = () => statements.find((sql) => /FROM "time_log" "time_log"/.test(sql));

				statements.length = 0;
				const plainAnswer = await read(() => target().getTimeLogs(request));
				if (selects) selects.plain = listSelect();
				const explicitlyOffAnswer = await read(() =>
					target().getTimeLogs({ ...request, includeSlotless: false })
				);

				statements.length = 0;
				const withSlotless = await read(() =>
					target().getTimeLogs({ ...request, includeSlotless: true, relations: ['timeSlots'] })
				);
				if (selects) selects.withSlotless = listSelect();
				const withSlotlessInActivityRange = await read(() =>
					target().getTimeLogs({ ...request, includeSlotless: true, activityLevel: { start: 0, end: 100 } })
				);
				const otherProjectWithSlotless = await read(() =>
					target().getTimeLogs({ ...request, projectIds: [OTHER_PROJECT], includeSlotless: true })
				);
				const budget = await read(() => target().getProjectBudgetLimit(request));
				const dailyPlain = await read(() => target().getDailyReport({ ...request, groupBy: 'date' }));
				const dailyWithSlotless = await read(() =>
					target().getDailyReport({ ...request, groupBy: 'date', includeSlotless: true })
				);

				const answer: OrmReads = {
					plain: ids(plainAnswer),
					explicitlyOff: ids(explicitlyOffAnswer),
					withSlotless: ids(withSlotless),
					withSlotlessInActivityRange: ids(withSlotlessInActivityRange),
					otherProjectWithSlotless: ids(otherProjectWithSlotless),
					plainAnswer,
					explicitlyOffAnswer,
					slotsByLog: Object.fromEntries(
						withSlotless.map((log: any) => [log.id, (log.timeSlots ?? []).length])
					),
					durationByLog: Object.fromEntries(withSlotless.map((log: any) => [log.id, log.duration])),
					budget,
					dailyPlain: dayTotals(dailyPlain),
					dailyWithSlotless: dayTotals(dailyWithSlotless)
				};
				return answer;
			};

			const mikroOrm = await MikroORM.init({
				...dbMikroOrmConnectionConfig,
				dbName: file,
				entities: coreEntities,
				allowGlobalContext: true,
				colors: false,
				discovery: { warnWhenNoEntities: false }
			});
			try {
				measured.mikroOrm = await reads(() =>
					service(new MikroOrmTimeLogRepository(mikroOrm.em.fork(), TimeLog))
				);
			} finally {
				await mikroOrm.close(true);
			}

			jest.spyOn(CrudService.prototype, 'ormType', 'get').mockReturnValue(MultiORMEnum.TypeORM);
			measured.typeOrm = await reads(() => service(undefined), measured.typeOrmStatements);
		});
	} finally {
		jest.restoreAllMocks();
		if (dataSource?.isInitialized) await dataSource.destroy();
		for (const [name, value] of Object.entries(previous)) {
			if (value === undefined) delete process.env[name];
			else process.env[name] = value;
		}
		try {
			fs.unlinkSync(file);
		} catch {
			// Nothing to remove: the database was never created.
		}
	}

	return measured;
}

describe('TimeLogService lists the time logs without a time slot, on request', () => {
	let measured: Measured;

	beforeAll(async () => {
		measured = await measure();
	}, TIMEOUT);

	/** The seconds of the logs listed, as the budget adds them. */
	const secondsOf = (logIds: string[]) => logIds.reduce((total, id) => total + SECONDS[id], 0);
	/** Hours as the budget line states them: two decimals. */
	const hours = (seconds: number) => parseFloat((seconds / 3600).toFixed(2));

	/** Every worked log of the project in the range, in the list's order (by start). */
	const COUNTED_BY_THE_BUDGET = [TRACKED, IMPORTED, RESTORED, TRACKED_LATER];

	describe('through TypeORM', () => {
		it('without the opt-in, lists the logs that hold a live slot, as it always did', () => {
			expect(measured.typeOrm.plain).toEqual([TRACKED, TRACKED_LATER]);
			expect(measured.typeOrmStatements.plain).toMatch(/EXISTS/);
		});

		it('answers the same list, field for field, when the opt-in is sent as false', () => {
			expect(measured.typeOrm.explicitlyOff).toEqual([TRACKED, TRACKED_LATER]);
			expect(measured.typeOrm.explicitlyOffAnswer).toEqual(measured.typeOrm.plainAnswer);
		});

		it('with the opt-in, lists every worked log of the project in the range: the imported and the restored too', () => {
			expect(measured.typeOrm.withSlotless).toEqual(COUNTED_BY_THE_BUDGET);
			expect(measured.typeOrmStatements.withSlotless).not.toMatch(/EXISTS/);
		});

		it('never lists a deleted log, a break, another project or a log outside the range, opt-in or not', () => {
			// The project's deleted log and everything of the other project stay out of the project's list
			for (const never of [DELETED, BREAK, OTHER_IMPORTED, OTHER_NEXT_MONTH]) {
				expect(measured.typeOrm.withSlotless).not.toContain(never);
			}
			// Asked for the other project, the list holds its worked log of the range only
			expect(measured.typeOrm.otherProjectWithSlotless).toEqual([OTHER_IMPORTED]);
		});

		it('brings each log its live slots, none for a log without one', () => {
			expect(measured.typeOrm.slotsByLog).toEqual({
				[TRACKED]: 1,
				[IMPORTED]: 0,
				[RESTORED]: 0,
				[TRACKED_LATER]: 1
			});
			expect(measured.typeOrm.durationByLog).toEqual(SECONDS);
		});

		it('adds up to what the project budget states as spent, which the list without the opt-in does not', () => {
			expect(measured.typeOrm.budget).toHaveLength(1);
			const [line] = measured.typeOrm.budget;
			expect(line.project.id).toBe(PROJECT);
			expect(line.spent).toBe(2.83); // 10 200 s
			expect(hours(secondsOf(measured.typeOrm.withSlotless))).toBe(line.spent);
			expect(hours(secondsOf(measured.typeOrm.plain))).toBe(1.33); // 4 800 s: what the details listed
		});

		it('keeps to the logs with a slot in the activity range when the request names one', () => {
			expect(measured.typeOrm.withSlotlessInActivityRange).toEqual([TRACKED, TRACKED_LATER]);
		});

		it('leaves the daily report as it was: it never reads the opt-in', () => {
			expect(measured.typeOrm.dailyPlain).toEqual([{ date: '2026-03-02', sum: 4800 }]);
			expect(measured.typeOrm.dailyWithSlotless).toEqual(measured.typeOrm.dailyPlain);
		});
	});

	describe('through MikroORM', () => {
		it('answers the same with and without the opt-in: its list never required a slot', () => {
			expect(measured.mikroOrm.plain).toEqual(COUNTED_BY_THE_BUDGET);
			expect(measured.mikroOrm.explicitlyOff).toEqual(measured.mikroOrm.plain);
			expect(measured.mikroOrm.explicitlyOffAnswer).toEqual(measured.mikroOrm.plainAnswer);
			expect(measured.mikroOrm.withSlotless).toEqual(measured.mikroOrm.plain);
			expect(measured.mikroOrm.otherProjectWithSlotless).toEqual([OTHER_IMPORTED]);
		});

		it('lists what the project budget states as spent', () => {
			expect(measured.mikroOrm.budget).toHaveLength(1);
			const [line] = measured.mikroOrm.budget;
			expect(line.spent).toBe(2.83);
			expect(hours(secondsOf(measured.mikroOrm.withSlotless))).toBe(line.spent);
		});

		it('leaves the daily report as it was', () => {
			expect(measured.mikroOrm.dailyWithSlotless).toEqual(measured.mikroOrm.dailyPlain);
		});
	});
});

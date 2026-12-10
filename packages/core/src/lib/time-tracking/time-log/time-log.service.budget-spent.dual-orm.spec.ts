import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/**
 * What the project and client budget reports state as spent (`GET /timesheet/time-log/project-budget-limit` and
 * `client-budget-limit`), on one SQLite database with the tables TypeORM creates, read through both ORMs.
 *
 * Spent covers exactly the time logs the request selects, the same through both ORMs: worked time (never a break)
 * that starts in the range, of the employees and the projects the request names, logged by a live employee; never a
 * deleted log.
 *
 * Through TypeORM it did not. The reports loaded the time logs they add up as a find-options relation
 * (`relations: { timeLogs: { employee: true } }`), which TypeORM joins a second time, apart from the `timeLogs` join
 * the range, type, employee and project conditions filter. The conditions therefore only decided WHICH projects
 * (or clients) are listed; the sum covered every live log of each one listed: time before and after the range,
 * breaks, the other employees under an employee filter, the other projects of a client under a project filter, and
 * the time of a deleted employee. A project with 2.83 h worked in the range, a 15-minute break and one hour the
 * month after read 4.08 h through TypeORM and 2.83 h through MikroORM. The MikroORM read was right and is unchanged.
 *
 * What both ORMs already agreed on, and still do:
 * - a project (or client) with no worked log of the range is not listed at all, rather than listed with nothing spent;
 * - a log that is archived but not deleted counts: no time report reads `isArchived` on a log;
 * - the time of a deleted employee does not count, and does not list its project either: every time report reads
 *   the logs of live employees.
 */
const TIMEOUT = 15 * 60 * 1000;

const TENANT = '11111111-1111-4111-8111-111111111111';
const ORGANIZATION = '22222222-2222-4222-8222-222222222222';
const USERS = [
	'44444444-4444-4444-8444-444444444441',
	'44444444-4444-4444-8444-444444444442',
	'44444444-4444-4444-8444-444444444443'
];
/** Ada bills 60 an hour and Grace 30; Zed's record is deleted. */
const ADA = '55555555-5555-4555-8555-555555555551';
const GRACE = '55555555-5555-4555-8555-555555555552';
const ZED = '55555555-5555-4555-8555-555555555553';

/** Ten hours; every way a log can fall outside a request is on it. */
const PORTAL = '66666666-6666-4666-8666-666666666661';
/** A cost budget of 1 000. */
const WEBSITE = '66666666-6666-4666-8666-666666666662';
/** A hundred hours; holds the deleted employee's time, an archived log and a deleted one. */
const EDGE = '66666666-6666-4666-8666-666666666663';
/** Five hours; nothing worked in March, an hour in April. */
const QUIET = '66666666-6666-4666-8666-666666666664';

/** Twenty hours; the client of the portal and the website. */
const ACME = '99999999-9999-4999-8999-999999999991';
/** A cost budget of 5 000; the client of the edge project. */
const GLOBEX = '99999999-9999-4999-8999-999999999992';
/** Three hours; the client of the quiet project. */
const UMBRELLA = '99999999-9999-4999-8999-999999999993';

/** A budget line as the report states it, without the project or client it is for. */
interface Line {
	budgetType: string;
	budget: number;
	spent: number;
	remainingBudget: number;
	spentPercentage: number;
}

/** The requests read, by name. */
type RequestName = 'march' | 'marchAda' | 'marchGrace' | 'marchZed' | 'marchPortal' | 'marchQuiet' | 'april';

interface OrmReads {
	/** Each request's lines, by project id. */
	projects: Record<RequestName, Record<string, Line>>;
	/** Each request's lines, by client id. */
	clients: Record<RequestName, Record<string, Line>>;
	/** The members of each line of the March answer, and of the project or client it carries. */
	projectLineKeys: string[][];
	projectKeys: string[][];
	clientLineKeys: string[][];
	clientKeys: string[][];
}

interface Measured {
	mikroOrm: OrmReads;
	typeOrm: OrmReads;
	/** The TypeORM reports' own SELECT for March. */
	typeOrmStatements: { projects: string; clients: string };
}

async function measure(): Promise<Measured> {
	const previous = { DB_ORM: process.env.DB_ORM, DB_TYPE: process.env.DB_TYPE };
	process.env.DB_ORM = 'mikro-orm';
	process.env.DB_TYPE = 'better-sqlite3';
	const file = path.join(os.tmpdir(), `gauzy-time-log-budget-spent-${process.pid}-${Date.now()}.sqlite3`);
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
			for (const table of ['employee', 'time_log', 'organization_project', 'organization_contact']) {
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

			const employees: Array<[string, string, number, string | null]> = [
				[ADA, 'Ada', 60, null],
				[GRACE, 'Grace', 30, null],
				[ZED, 'Zed', 100, '2026-03-10 00:00:00']
			];
			for (const [index, [id, firstName, billRateValue, deletedAt]] of employees.entries()) {
				await insert('user', { id: USERS[index], tenantId: TENANT, firstName, lastName: 'L' });
				await insert('employee', {
					...scope,
					id,
					userId: USERS[index],
					billRateValue,
					billRateCurrency: 'EUR',
					...(deletedAt ? { deletedAt } : {})
				});
			}

			const contacts: Array<[string, string, number, string]> = [
				[ACME, 'Acme', 20, 'hours'],
				[GLOBEX, 'Globex', 5000, 'cost'],
				[UMBRELLA, 'Umbrella', 3, 'hours']
			];
			for (const [id, name, budget, budgetType] of contacts) {
				await insert('organization_contact', { ...scope, id, name, budget, budgetType });
			}
			const projects: Array<[string, string, number, string]> = [
				[PORTAL, 'Client Portal', 10, 'hours'],
				[WEBSITE, 'Website', 1000, 'cost'],
				[EDGE, 'Edge', 100, 'hours'],
				[QUIET, 'Quiet', 5, 'hours']
			];
			for (const [id, name, budget, budgetType] of projects) {
				await insert('organization_project', { ...scope, id, name, budget, budgetType, currency: 'EUR' });
			}

			// The logs (UTC). The requests read March 2026, and April for the month after.
			//
			// Client Portal (Acme), 10 h:
			// - Ada   03-02 09:00-10:00  worked                  3 600 s
			// - Grace 03-02 10:00-11:30  worked (manual)         5 400 s
			// - Ada   03-03 09:00-09:20  worked                  1 200 s   -> 10 200 s worked in March: 2.83 h
			// - Ada   03-02 12:00-12:15  a break                   900 s
			// - Grace 04-01 09:00-10:00  worked, the month after 3 600 s
			// - Grace 03-02 13:00-14:00  worked, deleted         3 600 s
			// Website (Acme), cost 1 000:
			// - Ada   03-04 09:00-11:00  worked, 2 h at 60: 120
			// - Grace 03-04 11:00-12:00  worked, 1 h at 30: 30            -> 150 in March
			// - Ada   02-27 09:00-10:00  worked, the month before: 60
			// - Grace 03-04 12:00-12:30  a break: 15 if it were priced
			// Edge (Globex, cost 5 000), 100 h:
			// - Ada 03-05 09:00-10:00  worked                         3 600 s
			// - Ada 03-05 13:00-13:30  worked, archived, not deleted  1 800 s   -> 5 400 s in March: 1.5 h, 90 at 60
			// - Zed 03-05 10:00-12:00  worked by the deleted employee, storing its rate of 100: 7 200 s, 200
			// - Ada 03-05 14:00-18:00  worked, deleted                14 400 s
			// Quiet (Umbrella, 3 h), 5 h:
			// - Grace 03-06 12:00-12:15  a break
			// - Grace 03-06 09:00-10:00  worked, deleted
			// - Grace 04-02 09:00-10:00  worked, the month after 3 600 s
			interface LogRow {
				employeeId: string;
				projectId: string;
				organizationContactId: string;
				startedAt: string;
				stoppedAt: string;
				logType?: string;
				deletedAt?: string;
				isArchived?: number;
				ratesStored?: number;
				billRateValue?: number;
				billRateCurrency?: string;
			}
			const onPortal = { projectId: PORTAL, organizationContactId: ACME };
			const onWebsite = { projectId: WEBSITE, organizationContactId: ACME };
			const onEdge = { projectId: EDGE, organizationContactId: GLOBEX };
			const onQuiet = { projectId: QUIET, organizationContactId: UMBRELLA };
			const logs: LogRow[] = [
				{ ...onPortal, employeeId: ADA, startedAt: '2026-03-02 09:00:00', stoppedAt: '2026-03-02 10:00:00' },
				{
					...onPortal,
					employeeId: GRACE,
					startedAt: '2026-03-02 10:00:00',
					stoppedAt: '2026-03-02 11:30:00',
					logType: 'MANUAL'
				},
				{ ...onPortal, employeeId: ADA, startedAt: '2026-03-03 09:00:00', stoppedAt: '2026-03-03 09:20:00' },
				{
					...onPortal,
					employeeId: ADA,
					startedAt: '2026-03-02 12:00:00',
					stoppedAt: '2026-03-02 12:15:00',
					logType: 'BREAK'
				},
				{ ...onPortal, employeeId: GRACE, startedAt: '2026-04-01 09:00:00', stoppedAt: '2026-04-01 10:00:00' },
				{
					...onPortal,
					employeeId: GRACE,
					startedAt: '2026-03-02 13:00:00',
					stoppedAt: '2026-03-02 14:00:00',
					deletedAt: '2026-03-03 00:00:00'
				},

				{ ...onWebsite, employeeId: ADA, startedAt: '2026-03-04 09:00:00', stoppedAt: '2026-03-04 11:00:00' },
				{ ...onWebsite, employeeId: GRACE, startedAt: '2026-03-04 11:00:00', stoppedAt: '2026-03-04 12:00:00' },
				{ ...onWebsite, employeeId: ADA, startedAt: '2026-02-27 09:00:00', stoppedAt: '2026-02-27 10:00:00' },
				{
					...onWebsite,
					employeeId: GRACE,
					startedAt: '2026-03-04 12:00:00',
					stoppedAt: '2026-03-04 12:30:00',
					logType: 'BREAK'
				},

				{ ...onEdge, employeeId: ADA, startedAt: '2026-03-05 09:00:00', stoppedAt: '2026-03-05 10:00:00' },
				{
					...onEdge,
					employeeId: ADA,
					startedAt: '2026-03-05 13:00:00',
					stoppedAt: '2026-03-05 13:30:00',
					isArchived: 1
				},
				{
					...onEdge,
					employeeId: ZED,
					startedAt: '2026-03-05 10:00:00',
					stoppedAt: '2026-03-05 12:00:00',
					ratesStored: 1,
					billRateValue: 100,
					billRateCurrency: 'EUR'
				},
				{
					...onEdge,
					employeeId: ADA,
					startedAt: '2026-03-05 14:00:00',
					stoppedAt: '2026-03-05 18:00:00',
					deletedAt: '2026-03-06 00:00:00'
				},

				{
					...onQuiet,
					employeeId: GRACE,
					startedAt: '2026-03-06 12:00:00',
					stoppedAt: '2026-03-06 12:15:00',
					logType: 'BREAK'
				},
				{
					...onQuiet,
					employeeId: GRACE,
					startedAt: '2026-03-06 09:00:00',
					stoppedAt: '2026-03-06 10:00:00',
					deletedAt: '2026-03-07 00:00:00'
				},
				{ ...onQuiet, employeeId: GRACE, startedAt: '2026-04-02 09:00:00', stoppedAt: '2026-04-02 10:00:00' }
			];
			for (const [index, log] of logs.entries()) {
				await insert('time_log', {
					...scope,
					id: `77777777-7777-4777-8777-7777777777${String(index).padStart(2, '0')}`,
					logType: 'TRACKED',
					isBillable: 1,
					isRunning: 0,
					...log
				});
			}

			// Ada, who may read every employee's time.
			jest.spyOn(RequestContext, 'currentUser').mockReturnValue({
				id: USERS[0],
				tenantId: TENANT,
				employeeId: ADA
			} as any);
			jest.spyOn(RequestContext, 'currentUserId').mockReturnValue(USERS[0]);
			jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(TENANT);
			jest.spyOn(RequestContext, 'currentOrganizationId').mockReturnValue(ORGANIZATION);
			jest.spyOn(RequestContext, 'currentEmployeeId').mockReturnValue(ADA);
			jest.spyOn(RequestContext, 'hasPermission').mockReturnValue(true);
			jest.spyOn(RequestContext, 'hasRoles').mockReturnValue(true);

			const service = (mikroOrmRepository: unknown) =>
				new TimeLogService(
					dataSource.getRepository(TimeLog),
					mikroOrmRepository,
					{} as any,
					dataSource.getRepository(OrganizationProject),
					dataSource.getRepository(OrganizationContact),
					{} as any,
					{ canManageEmployees: async () => true } as any
				);

			const march = {
				tenantId: TENANT,
				organizationId: ORGANIZATION,
				startDate: '2026-03-01T00:00:00.000Z',
				endDate: '2026-03-31T23:59:59.000Z',
				timeZone: 'Etc/UTC'
			};
			const requests: Record<RequestName, Record<string, unknown>> = {
				march,
				marchAda: { ...march, employeeIds: [ADA] },
				marchGrace: { ...march, employeeIds: [GRACE] },
				marchZed: { ...march, employeeIds: [ZED] },
				marchPortal: { ...march, projectIds: [PORTAL] },
				marchQuiet: { ...march, projectIds: [QUIET] },
				april: { ...march, startDate: '2026-04-01T00:00:00.000Z', endDate: '2026-04-30T23:59:59.000Z' }
			};
			// As the API answers: through class-transformer (TransformInterceptor), then as JSON
			const read = async (run: () => Promise<any>) => JSON.parse(JSON.stringify(instanceToPlain(await run())));
			const byId = (answer: any[], target: 'project' | 'organizationContact') =>
				Object.fromEntries(
					answer.map(({ [target]: row, ...line }) => {
						const { budgetType, budget, spent, remainingBudget, spentPercentage } = line;
						return [row.id, { budgetType, budget, spent, remainingBudget, spentPercentage }];
					})
				);
			const keys = (rows: any[]) => rows.map((row) => Object.keys(row).sort());

			const reads = async (target: () => any, selects?: { projects?: string; clients?: string }) => {
				const answer = { projects: {}, clients: {} } as OrmReads;
				for (const name of Object.keys(requests) as RequestName[]) {
					statements.length = 0;
					const projectLines = await read(() => target().getProjectBudgetLimit(requests[name]));
					const clientLines = await read(() => target().getClientBudgetLimit(requests[name]));
					answer.projects[name] = byId(projectLines, 'project');
					answer.clients[name] = byId(clientLines, 'organizationContact');
					if (name !== 'march') continue;

					answer.projectLineKeys = keys(projectLines);
					answer.projectKeys = keys(projectLines.map((line: any) => line.project));
					answer.clientLineKeys = keys(clientLines);
					answer.clientKeys = keys(clientLines.map((line: any) => line.organizationContact));
					if (selects) {
						selects.projects = statements.find((sql) => /FROM "organization_project" /.test(sql));
						selects.clients = statements.find((sql) => /FROM "organization_contact" /.test(sql));
					}
				}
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

describe('TimeLogService budget reports state as spent the time the request selects', () => {
	let measured: Measured;

	beforeAll(async () => {
		measured = await measure();
	}, TIMEOUT);

	const hours = (budget: number, spent: number, remainingBudget: number, spentPercentage: number): Line => ({
		budgetType: 'hours',
		budget,
		spent,
		remainingBudget,
		spentPercentage
	});
	const cost = (budget: number, spent: number, remainingBudget: number, spentPercentage: number): Line => ({
		budgetType: 'cost',
		budget,
		spent,
		remainingBudget,
		spentPercentage
	});

	describe.each<['MikroORM' | 'TypeORM', 'mikroOrm' | 'typeOrm']>([
		['MikroORM', 'mikroOrm'],
		['TypeORM', 'typeOrm']
	])('%s', (_name, orm) => {
		/** The members of a project or client as each ORM answers them: TypeORM adds its eager `image` relation. */
		const alsoImage = (keys: string[]) => (orm === 'typeOrm' ? [...keys, 'image'].sort() : keys);

		describe('project budgets', () => {
			it('count the worked time of the range: not the break, the month after, the month before or a deleted log', () => {
				expect(measured[orm].projects.march).toEqual({
					// 10 200 s of the 14 700 s its live logs hold
					[PORTAL]: hours(10, 2.83, 7.17, 28.33),
					// 120 + 30 of the 225 its live logs would cost
					[WEBSITE]: cost(1000, 150, 850, 15),
					[EDGE]: hours(100, 1.5, 98.5, 1.5)
				});
			});

			it('count the time of the employees the request names, and list the projects they worked on', () => {
				expect(measured[orm].projects.marchAda).toEqual({
					[PORTAL]: hours(10, 1.33, 8.67, 13.33),
					[WEBSITE]: cost(1000, 120, 880, 12),
					[EDGE]: hours(100, 1.5, 98.5, 1.5)
				});
				expect(measured[orm].projects.marchGrace).toEqual({
					[PORTAL]: hours(10, 1.5, 8.5, 15),
					[WEBSITE]: cost(1000, 30, 970, 3)
				});
			});

			it('count the projects the request names', () => {
				expect(measured[orm].projects.marchPortal).toEqual({ [PORTAL]: hours(10, 2.83, 7.17, 28.33) });
			});

			it('count an archived log that is not deleted, as every time report does', () => {
				// Ada's hour and her archived half hour; her deleted four hours are gone
				expect(measured[orm].projects.march[EDGE].spent).toBe(1.5);
			});

			it('leave out the time of a deleted employee, and do not list a project for it', () => {
				// Zed's two hours on the edge project are in no figure above; asked for alone, they list nothing
				expect(measured[orm].projects.marchZed).toEqual({});
			});

			it('do not list a project with no worked log of the range, alone or among the others', () => {
				// Its break and its deleted log of March do not list it, and neither does its hour of April
				expect(measured[orm].projects.march).not.toHaveProperty(QUIET);
				expect(measured[orm].projects.marchQuiet).toEqual({});
			});

			it('count another range from its own logs alone', () => {
				expect(measured[orm].projects.april).toEqual({
					[PORTAL]: hours(10, 1, 9, 10),
					[QUIET]: hours(5, 1, 4, 20)
				});
			});

			it('answer the line and its project with the members they always had, and never the logs added up', () => {
				const lineKeys = ['budget', 'budgetType', 'project', 'remainingBudget', 'spent', 'spentPercentage'];
				expect(measured[orm].projectLineKeys).toEqual([lineKeys, lineKeys, lineKeys]);
				const projectKeys = alsoImage([
					'budget',
					'budgetType',
					'color',
					'currency',
					'id',
					'imageUrl',
					'membersCount',
					'name'
				]);
				expect(measured[orm].projectKeys).toEqual([projectKeys, projectKeys, projectKeys]);
			});
		});

		describe('client budgets', () => {
			it('count the worked time of the range on every project of the client', () => {
				expect(measured[orm].clients.march).toEqual({
					// The portal's 10 200 s and the website's 10 800 s, of the 30 900 s the client's live logs hold
					[ACME]: hours(20, 5.83, 14.17, 29.17),
					// Ada's hour and a half at 60; not the two hours the deleted employee stored at 100
					[GLOBEX]: cost(5000, 90, 4910, 1.8)
				});
			});

			it('count the time of the employees the request names', () => {
				expect(measured[orm].clients.marchAda).toEqual({
					[ACME]: hours(20, 3.33, 16.67, 16.67),
					[GLOBEX]: cost(5000, 90, 4910, 1.8)
				});
				expect(measured[orm].clients.marchGrace).toEqual({ [ACME]: hours(20, 2.5, 17.5, 12.5) });
				expect(measured[orm].clients.marchZed).toEqual({});
			});

			it('count the projects the request names, not the client’s other projects', () => {
				expect(measured[orm].clients.marchPortal).toEqual({ [ACME]: hours(20, 2.83, 17.17, 14.17) });
			});

			it('do not list a client with no worked log of the range', () => {
				expect(measured[orm].clients.march).not.toHaveProperty(UMBRELLA);
				expect(measured[orm].clients.marchQuiet).toEqual({});
			});

			it('count another range from its own logs alone', () => {
				expect(measured[orm].clients.april).toEqual({
					[ACME]: hours(20, 1, 19, 5),
					[UMBRELLA]: hours(3, 1, 2, 33.33)
				});
			});

			it('answer the line and its client with the members they always had, and never the logs added up', () => {
				const lineKeys = [
					'budget',
					'budgetType',
					'organizationContact',
					'remainingBudget',
					'spent',
					'spentPercentage'
				];
				expect(measured[orm].clientLineKeys).toEqual([lineKeys, lineKeys]);
				const clientKeys = alsoImage(['budget', 'id', 'name']);
				expect(measured[orm].clientKeys).toEqual([clientKeys, clientKeys]);
			});
		});
	});

	it('states the same lines through both ORMs, for every request', () => {
		expect(measured.typeOrm.projects).toEqual(measured.mikroOrm.projects);
		expect(measured.typeOrm.clients).toEqual(measured.mikroOrm.clients);
	});

	it('joins the time logs once through TypeORM: the join the conditions filter is the one added up', () => {
		const timeLogJoins = (sql: string) => (sql.match(/JOIN "time_log" /g) ?? []).length;

		expect(timeLogJoins(measured.typeOrmStatements.projects)).toBe(1);
		expect(timeLogJoins(measured.typeOrmStatements.clients)).toBe(1);
	});
});

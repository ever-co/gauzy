import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/**
 * The entries filed under another project than their task's, and their refile, on a real SQLite database with each ORM:
 * the real time log service scopes the report, the real member check decides whose time the caller may change, and the
 * real update handler writes each entry with its history. Everything is measured in `beforeAll`, on a database of its
 * own per ORM, since the refile writes.
 *
 * November holds the report's entries: 52 of Marie's and one of Paul's under another project than their task's, and
 * around them the entries that are no mismatch or not to be listed. December holds one entry per case of the refile.
 */

const TIMEOUT = 20 * 60 * 1000;

const TENANT = '11111111-1111-4111-8111-111111111111';
const OTHER_TENANT = '11111111-1111-4111-8111-111111111112';
const ORGANIZATION = '22222222-2222-4222-8222-222222222221';
const OTHER_ORGANIZATION = '22222222-2222-4222-8222-222222222222';
const MARIE_USER = '33333333-3333-4333-8333-333333333331';
const PAUL_USER = '33333333-3333-4333-8333-333333333332';
const MARIE = '44444444-4444-4444-8444-444444444441';
const PAUL = '44444444-4444-4444-8444-444444444442';
const WEBSITE = '55555555-5555-4555-8555-555555555551';
const MOBILE_APP = '55555555-5555-4555-8555-555555555552';
/** A project deleted since: time is still filed under it, and a task still names it. */
const DELETED_PROJECT = '55555555-5555-4555-8555-555555555553';
/** A project of the other organization, which a task of this one names all the same. */
const FOREIGN_PROJECT = '55555555-5555-4555-8555-555555555554';
const WEBSITE_TASK = '66666666-6666-4666-8666-666666666661';
const APP_TASK = '66666666-6666-4666-8666-666666666662';
const OTHER_WEBSITE_TASK = '66666666-6666-4666-8666-666666666666';
const TASK_WITHOUT_PROJECT = '66666666-6666-4666-8666-666666666663';
const TASK_OF_DELETED_PROJECT = '66666666-6666-4666-8666-666666666664';
const TASK_OF_FOREIGN_PROJECT = '66666666-6666-4666-8666-666666666665';

/** An id of its own per number, in the order of the numbers. */
const idOf = (kind: string, index: number) => `${kind}0000000-0000-4000-8000-${String(index).padStart(12, '0')}`;

/** Marie's mismatches of November, by the day they are on: two of them start at the same moment, at a page's end. */
const MARIE_MISMATCHES = Array.from({ length: 52 }, (_value, index) => idOf('a', index + 1));
const PAUL_MISMATCH = idOf('a', 100);

/** The entries of December, one per case of the refile. */
const REFILE = {
	underAnotherProject: idOf('b', 1),
	withoutProject: idOf('b', 2),
	billedByVoidInvoice: idOf('b', 3),
	alreadyRight: idOf('b', 4),
	running: idOf('b', 5),
	approved: idOf('b', 6),
	locked: idOf('b', 7),
	billedTimesheet: idOf('b', 8),
	invoiced: idOf('b', 9),
	withoutTask: idOf('b', 10),
	taskWithoutProject: idOf('b', 11),
	taskOfDeletedProject: idOf('b', 12),
	ofSomeoneElse: idOf('b', 13),
	ofOtherOrganization: idOf('b', 14),
	deleted: idOf('b', 15),
	ofOtherTenant: idOf('b', 16),
	taskOfForeignProject: idOf('b', 17),
	breakOnTask: idOf('b', 18)
};
const UNKNOWN = idOf('b', 99);
/** Entries of December the caller changes one at a time, each while something else happens to it. */
const RACE = {
	approvedMeanwhile: idOf('c', 1),
	taskMovedMeanwhile: idOf('c', 2),
	givenAwayMeanwhile: idOf('c', 3),
	failing: idOf('c', 4),
	afterFailing: idOf('c', 5),
	refusedByFeature: idOf('c', 6),
	taskReplacedMeanwhile: idOf('c', 7),
	projectReplacedMeanwhile: idOf('c', 8),
	failingOnceSaved: idOf('c', 9),
	refiledMeanwhile: idOf('c', 10)
};

const TIMESHEETS = {
	open: idOf('d', 1),
	approved: idOf('d', 2),
	locked: idOf('d', 3),
	billed: idOf('d', 4),
	approvedMeanwhile: idOf('d', 5)
};
const INVOICE_LINE = idOf('e', 1);
const VOID_INVOICE_LINE = idOf('e', 2);

/** What one call answered, or how it was refused. */
type Answer = any;

interface IMeasured {
	firstPage: Answer;
	secondPage: Answer;
	ofPaul: Answer;
	underWebsite: Answer;
	ownPages: Answer[];
	asksForPaul: Answer;
	withoutEmployee: Answer;
	foreignCursor: Answer;
	preview: Answer;
	historyAfterPreview: Answer;
	projectsAfterPreview: Answer;
	applied: Answer;
	historyAfterApply: Answer;
	projectsAfterApply: Answer;
	projectsReadByOrm: Answer;
	appliedAgain: Answer;
	historyAfterSecondApply: Answer;
	approvedMeanwhile: Answer;
	taskMovedMeanwhile: Answer;
	givenAwayMeanwhile: Answer;
	taskReplacedMeanwhile: Answer;
	projectReplacedMeanwhile: Answer;
	refiledMeanwhile: Answer;
	failing: Answer;
	failingOnceSaved: Answer;
	refusedByFeature: Answer;
	projectsAfterRaces: Answer;
	ofSomeoneElseByManager: Answer;
	listedWithControlsOff: Answer;
	refiledWithControlsOff: Answer;
}

async function measure(orm: 'mikro-orm' | 'typeorm'): Promise<IMeasured> {
	const previous = { DB_ORM: process.env.DB_ORM, DB_TYPE: process.env.DB_TYPE };
	// The entities keep the metadata of both ORMs; which one the platform runs on is stated below
	process.env.DB_ORM = 'mikro-orm';
	process.env.DB_TYPE = 'better-sqlite3';
	const file = path.join(os.tmpdir(), `gauzy-project-mismatch-${orm}-${process.pid}-${Date.now()}.sqlite3`);
	const measured = {} as IMeasured;
	let dataSource: any;
	let mikroOrm: any;

	try {
		await jest.isolateModulesAsync(async () => {
			const { coreEntities } = require('../../core/entities');
			const { dbMikroOrmConnectionConfig } = require('@gauzy/config');
			const { PermissionsEnum } = require('@gauzy/contracts');
			const { DataSource } = require('typeorm');
			const { MikroORM } = require('@mikro-orm/core');
			const { Logger } = require('@nestjs/common');
			const { RequestContext } = require('../../core/context');
			const { CrudService } = require('../../core/crud/crud.service');
			const { MultiORMEnum } = require('../../core/utils');
			const { ManagedEmployeeService } = require('../../employee/managed-employee.service');
			const { OrganizationContact } = require('../../organization-contact/organization-contact.entity');
			const { OrganizationProject } = require('../../organization-project/organization-project.entity');
			const {
				OrganizationProjectEmployee
			} = require('../../organization-project/organization-project-employee.entity');
			const {
				OrganizationTeamEmployee
			} = require('../../organization-team-employee/organization-team-employee.entity');
			const { TimeSlot } = require('../time-slot/time-slot.entity');
			const { generateTimeSlots } = require('../time-slot/utils');
			const { FindTimeLogRatesCommand, TimeLogUpdateCommand } = require('./commands');
			const { FindTimeLogRatesHandler } = require('./commands/handlers/find-time-log-rates.handler');
			const { TimeLogUpdateHandler } = require('./commands/handlers/time-log-update.handler');
			const { MikroOrmTimeLogRepository } = require('./repository/mikro-orm-time-log.repository');
			const { TimeLog } = require('./time-log.entity');
			const { TimeLogProjectMismatchService } = require('./time-log-project-mismatch.service');
			const { TimeLogService } = require('./time-log.service');

			dataSource = new DataSource({
				type: 'better-sqlite3',
				database: file,
				entities: coreEntities,
				synchronize: true
			});
			await dataSource.initialize();
			// The placeholders below name rows that do not exist: what is read here is the time and what it is filed under
			await dataSource.query('PRAGMA foreign_keys = OFF');
			for (const table of ['employee', 'organization_project', 'organization_contact', 'tag']) {
				const columns: any[] = await dataSource.query(`PRAGMA table_info("${table}")`);
				if (!columns.some((column) => column.name === 'fix_relational_custom_fields')) {
					await dataSource.query(`ALTER TABLE "${table}" ADD COLUMN "fix_relational_custom_fields" boolean`);
				}
			}

			// A row with the columns given, and a placeholder in every other NOT NULL column without a default.
			const columnsOf = new Map<string, any[]>();
			const insert = async (table: string, row: Record<string, unknown>) => {
				if (!columnsOf.has(table)) {
					columnsOf.set(table, await dataSource.query(`PRAGMA table_info("${table}")`));
				}
				const values: Record<string, unknown> = { ...row };
				for (const column of columnsOf.get(table)) {
					if (column.name in values || !column.notnull || column.dflt_value !== null || column.pk) continue;
					const type = String(column.type).toLowerCase();
					values[column.name] = /int|bool|numeric|decimal|real|float/.test(type)
						? 0
						: /date|time/.test(type)
							? '2026-01-01 00:00:00'
							: 'x';
				}
				const keys = Object.keys(values);
				await dataSource.query(
					`INSERT INTO "${table}" (${keys.map((key) => `"${key}"`).join(', ')}) VALUES (${keys
						.map(() => '?')
						.join(', ')})`,
					keys.map((key) => values[key])
				);
			};

			const scope = { tenantId: TENANT, organizationId: ORGANIZATION };
			await insert('tenant', { id: TENANT, name: 'Tenant' });
			await insert('organization', { id: ORGANIZATION, tenantId: TENANT, name: 'Organization', currency: 'EUR' });
			await insert('organization', { id: OTHER_ORGANIZATION, tenantId: TENANT, name: 'Other', currency: 'EUR' });
			await insert('user', { id: MARIE_USER, tenantId: TENANT, firstName: 'Marie', lastName: 'Curie' });
			await insert('user', { id: PAUL_USER, tenantId: TENANT, firstName: 'Paul', lastName: 'Martin' });
			await insert('employee', { ...scope, id: MARIE, userId: MARIE_USER });
			await insert('employee', { ...scope, id: PAUL, userId: PAUL_USER });
			await insert('organization_project', { ...scope, id: WEBSITE, name: 'Website' });
			await insert('organization_project', { ...scope, id: MOBILE_APP, name: 'Mobile app' });
			await insert('organization_project', {
				...scope,
				id: DELETED_PROJECT,
				name: 'Old site',
				deletedAt: '2026-10-01 00:00:00'
			});
			await insert('organization_project', {
				...scope,
				id: FOREIGN_PROJECT,
				organizationId: OTHER_ORGANIZATION,
				name: 'Project of the other organization'
			});
			const tasks: Array<[string, string, string | null]> = [
				[WEBSITE_TASK, 'Write the home page', WEBSITE],
				[OTHER_WEBSITE_TASK, 'Write the contact page', WEBSITE],
				[APP_TASK, 'Draw the icon', MOBILE_APP],
				[TASK_WITHOUT_PROJECT, 'Clean the desk', null],
				[TASK_OF_DELETED_PROJECT, 'Close the old site', DELETED_PROJECT],
				[TASK_OF_FOREIGN_PROJECT, 'Help the other organization', FOREIGN_PROJECT]
			];
			for (const [id, title, projectId] of tasks) {
				await insert('task', { ...scope, id, title, projectId });
			}
			const timesheets: Array<[string, Record<string, unknown>]> = [
				[TIMESHEETS.open, { status: 'PENDING' }],
				[TIMESHEETS.approved, { status: 'APPROVED' }],
				[TIMESHEETS.locked, { status: 'PENDING', lockedAt: '2026-12-20 00:00:00' }],
				[TIMESHEETS.billed, { status: 'PENDING', isBilled: 1 }],
				[TIMESHEETS.approvedMeanwhile, { status: 'PENDING' }]
			];
			for (const [id, state] of timesheets) {
				await insert('timesheet', { ...scope, id, employeeId: MARIE, isBilled: 0, ...state });
			}
			const invoices: Array<[string, string, string]> = [
				[INVOICE_LINE, idOf('f', 1), 'SENT'],
				[VOID_INVOICE_LINE, idOf('f', 2), 'VOID']
			];
			for (const [line, invoiceId, status] of invoices) {
				await insert('invoice', { ...scope, id: invoiceId, status });
				await insert('invoice_item', { ...scope, id: line, invoiceId });
			}

			// An hour of Marie's under the mobile app, on a task of the website, with a slot: a mismatch, unless told else
			let slots = 0;
			const log = async (id: string, startedAt: string, row: Record<string, unknown> = {}, hasSlot = true) => {
				const start = new Date(`${startedAt.replace(' ', 'T')}Z`);
				await insert('time_log', {
					...scope,
					id,
					employeeId: MARIE,
					projectId: MOBILE_APP,
					taskId: WEBSITE_TASK,
					timesheetId: TIMESHEETS.open,
					startedAt,
					stoppedAt: new Date(start.getTime() + 3600 * 1000).toISOString().slice(0, 19).replace('T', ' '),
					logType: 'TRACKED',
					source: 'TEAMS',
					isRunning: 0,
					isActive: 1,
					isArchived: 0,
					...row
				});
				if (!hasSlot) return;
				slots++;
				const slot = idOf('9', slots);
				const { employeeId = MARIE, organizationId = ORGANIZATION } = row;
				await insert('time_slot', { ...scope, id: slot, employeeId, organizationId, startedAt });
				await insert('time_slot_time_logs', { timeSlotId: slot, timeLogId: id });
			};

			// November: 52 mismatches, two a day; where Marie's own first page ends, two start together
			for (const [index, id] of MARIE_MISMATCHES.entries()) {
				const day = String(Math.floor(index / 2) + 2).padStart(2, '0');
				const hour = index === 50 || index === 49 ? '16' : index % 2 === 0 ? '08' : '14';
				const startedAt = `2026-11-${index === 50 ? '26' : day} ${hour}:00:00`;
				await log(id, startedAt, index === 0 ? { projectId: DELETED_PROJECT } : {});
			}
			await log(PAUL_MISMATCH, '2026-11-01 08:00:00', {
				employeeId: PAUL,
				projectId: WEBSITE,
				taskId: APP_TASK
			});
			const notListed: Array<[string, Record<string, unknown>, boolean?]> = [
				['2026-11-02 18:00:00', { projectId: WEBSITE }],
				['2026-11-02 19:00:00', { projectId: null }],
				['2026-11-02 20:00:00', { taskId: null }],
				['2026-11-02 21:00:00', { taskId: TASK_WITHOUT_PROJECT }],
				['2026-11-02 22:00:00', { taskId: TASK_OF_DELETED_PROJECT }],
				['2026-10-31 08:00:00', {}],
				['2026-11-03 18:00:00', { organizationId: OTHER_ORGANIZATION }],
				['2026-11-03 19:00:00', { deletedAt: '2026-11-04 00:00:00' }],
				['2026-11-03 22:00:00', { tenantId: OTHER_TENANT }],
				['2026-11-03 23:00:00', { taskId: TASK_OF_FOREIGN_PROJECT }],
				// As on the timesheet pages, a break and an entry without a time slot
				['2026-11-03 21:00:00', { logType: 'BREAK' }],
				['2026-11-03 20:00:00', {}, false]
			];
			for (const [index, [startedAt, row, hasSlot]] of notListed.entries()) {
				await log(idOf('a', 200 + index), startedAt, row, hasSlot ?? true);
			}

			// December: one entry per case of the refile
			const december: Array<[string, Record<string, unknown>]> = [
				[REFILE.underAnotherProject, {}],
				[REFILE.withoutProject, { projectId: null }],
				[REFILE.billedByVoidInvoice, { invoiceItemId: VOID_INVOICE_LINE }],
				[REFILE.alreadyRight, { projectId: WEBSITE, timesheetId: TIMESHEETS.approved }],
				[REFILE.running, { isRunning: 1 }],
				[REFILE.approved, { timesheetId: TIMESHEETS.approved }],
				[REFILE.locked, { timesheetId: TIMESHEETS.locked }],
				[REFILE.billedTimesheet, { timesheetId: TIMESHEETS.billed }],
				[REFILE.invoiced, { invoiceItemId: INVOICE_LINE }],
				[REFILE.withoutTask, { taskId: null }],
				[REFILE.taskWithoutProject, { taskId: TASK_WITHOUT_PROJECT }],
				[REFILE.taskOfDeletedProject, { taskId: TASK_OF_DELETED_PROJECT }],
				[REFILE.ofSomeoneElse, { employeeId: PAUL }],
				[REFILE.ofOtherOrganization, { organizationId: OTHER_ORGANIZATION }],
				[REFILE.deleted, { deletedAt: '2026-12-02 00:00:00' }],
				[REFILE.ofOtherTenant, { tenantId: OTHER_TENANT }],
				[REFILE.taskOfForeignProject, { taskId: TASK_OF_FOREIGN_PROJECT }],
				[REFILE.breakOnTask, { logType: 'BREAK' }],
				[RACE.approvedMeanwhile, { timesheetId: TIMESHEETS.approvedMeanwhile }],
				[RACE.taskMovedMeanwhile, {}],
				[RACE.givenAwayMeanwhile, {}],
				[RACE.failing, {}],
				[RACE.afterFailing, {}],
				[RACE.refusedByFeature, {}],
				[RACE.taskReplacedMeanwhile, {}],
				[RACE.projectReplacedMeanwhile, {}],
				[RACE.failingOnceSaved, {}],
				[RACE.refiledMeanwhile, {}]
			];
			for (const [index, [id, row]] of december.entries()) {
				await log(id, `2026-12-${String(index + 1).padStart(2, '0')} 08:00:00`, row);
			}

			// The caller, as the guards leave them on the request
			let caller = { id: MARIE_USER, tenantId: TENANT, employeeId: MARIE as string | null };
			let seesEveryone = false;
			jest.spyOn(RequestContext, 'currentUser').mockImplementation(() => caller as any);
			jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(TENANT);
			jest.spyOn(RequestContext, 'hasPermission').mockImplementation(
				(permission: unknown) => permission === PermissionsEnum.CHANGE_SELECTED_EMPLOYEE && seesEveryone
			);
			// The one failure provoked below is logged; the entry it belongs to answers it
			jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

			const ormType = orm === 'mikro-orm' ? MultiORMEnum.MikroORM : MultiORMEnum.TypeORM;
			jest.spyOn(CrudService.prototype, 'ormType', 'get').mockReturnValue(ormType);
			if (orm === 'mikro-orm') {
				mikroOrm = await MikroORM.init({
					...dbMikroOrmConnectionConfig,
					dbName: file,
					entities: coreEntities,
					allowGlobalContext: true,
					colors: false,
					discovery: { warnWhenNoEntities: false }
				});
			}
			const mikroOrmRepository = () =>
				mikroOrm ? new MikroOrmTimeLogRepository(mikroOrm.em.fork(), TimeLog) : undefined;

			// What happens to an entry between its read and its write, for the races
			let beforeWrite: ((id: string) => Promise<void>) | undefined;
			let afterWrite: (() => Promise<void>) | undefined;
			const timeLogRepository = dataSource.getRepository(TimeLog);
			const ratesHandler = new FindTimeLogRatesHandler(timeLogRepository);
			const commandBus: any = {
				execute: async (command: any) => {
					if (command instanceof FindTimeLogRatesCommand) {
						return ratesHandler.execute(command);
					}
					if (command instanceof TimeLogUpdateCommand) {
						await beforeWrite?.(command.id);
						const updated = await updateHandler.execute(command);
						await afterWrite?.();
						return updated;
					}
					throw new Error(`Unexpected command ${command.constructor.name}`);
				}
			};
			const updateHandler: any = new TimeLogUpdateHandler(
				commandBus,
				timeLogRepository,
				dataSource.getRepository(TimeSlot),
				{} as any,
				{ generateTimeSlots } as any,
				dataSource
			);
			updateHandler.ormType = ormType;
			const managedEmployees = new ManagedEmployeeService(
				dataSource.getRepository(OrganizationTeamEmployee),
				dataSource.getRepository(OrganizationProjectEmployee)
			);
			const timeLogs = new TimeLogService(
				timeLogRepository,
				mikroOrmRepository(),
				{} as any,
				dataSource.getRepository(OrganizationProject),
				dataSource.getRepository(OrganizationContact),
				commandBus,
				managedEmployees
			);
			let controlsOn = true;
			const features = {
				isFeatureEnabledIn: async (_flag: unknown, { organizationId }: { organizationId: string }) =>
					controlsOn && organizationId === ORGANIZATION
			};
			let writeGuard: any;
			const service = new TimeLogProjectMismatchService(
				timeLogRepository,
				timeLogs,
				managedEmployees,
				commandBus,
				features as any,
				{ beforeUpdate: (check: unknown) => writeGuard?.(check) }
			);

			const answer = async (run: () => Promise<unknown>): Promise<Answer> => {
				try {
					return JSON.parse(JSON.stringify(await run()));
				} catch (error) {
					const failure = error as { message: string; getStatus?: () => number };
					return { error: failure.message, status: failure.getStatus?.() };
				}
			};
			const november = {
				organizationId: ORGANIZATION,
				startDate: '2026-11-01T00:00:00.000Z',
				endDate: '2026-12-01T00:00:00.000Z'
			};
			const list = (query: Record<string, unknown> = {}) =>
				answer(() => service.findMismatches({ ...november, ...query }));
			const refile = (timeLogIds: string[], preview?: boolean) =>
				answer(() => service.refileToTaskProject({ organizationId: ORGANIZATION, timeLogIds, preview }));
			const projectsOf = async (ids: string[]) => {
				const rows: any[] = await dataSource.query(
					`SELECT "id", "projectId", "editedAt" FROM "time_log" WHERE "id" IN (${ids.map(() => '?').join(', ')})`,
					ids
				);
				return Object.fromEntries(
					rows.map(({ id, projectId, editedAt }) => [id, { projectId, isEdited: !!editedAt }])
				);
			};
			const history = async () => {
				const rows: any[] = await dataSource.query(
					`SELECT "entityId", "employeeId", "action", "data", "previousValues", "updatedValues"
					FROM "activity_log" WHERE "entity" = 'TimeLog' ORDER BY "entityId"`
				);
				return rows.map((row) => ({
					...row,
					data: JSON.parse(row.data),
					previousValues: JSON.parse(row.previousValues),
					updatedValues: JSON.parse(row.updatedValues)
				}));
			};

			// Someone who sees everyone's time
			seesEveryone = true;
			measured.firstPage = await list();
			measured.secondPage = await list({ cursor: measured.firstPage.nextCursor });
			measured.ofPaul = await list({ employeeIds: [PAUL] });
			measured.underWebsite = await list({ projectIds: [WEBSITE] });
			measured.foreignCursor = await list({ cursor: 'bm90IG91cnM' });

			// Marie, who manages nobody
			seesEveryone = false;
			const first = await list();
			measured.ownPages = [first, await list({ cursor: first.nextCursor })];
			measured.asksForPaul = await list({ employeeIds: [PAUL], projectIds: [WEBSITE] });
			// A caller who may not see everyone's time and has no employee record
			caller = { ...caller, employeeId: null };
			measured.withoutEmployee = await list();
			caller = { ...caller, employeeId: MARIE };

			// Marie refiles: one entry is named twice, once in capitals
			const asked = [...Object.values(REFILE), UNKNOWN, REFILE.underAnotherProject.toUpperCase()];
			measured.preview = await refile(asked);
			measured.historyAfterPreview = await history();
			measured.projectsAfterPreview = await projectsOf(asked);
			measured.applied = await refile(asked, false);
			measured.historyAfterApply = await history();
			measured.projectsAfterApply = await projectsOf(asked);
			const readBack =
				orm === 'mikro-orm'
					? await mikroOrmRepository().find({ id: { $in: Object.values(REFILE) } } as any)
					: await timeLogRepository.find();
			measured.projectsReadByOrm = Object.fromEntries(
				readBack.map((entry: any) => [entry.id, entry.projectId ?? null])
			);
			measured.appliedAgain = await refile(asked, false);
			measured.historyAfterSecondApply = await history();

			// Between an entry's read and its write
			beforeWrite = async () => {
				await dataSource.query(`UPDATE "timesheet" SET "status" = 'APPROVED' WHERE "id" = ?`, [
					TIMESHEETS.approvedMeanwhile
				]);
			};
			measured.approvedMeanwhile = await refile([RACE.approvedMeanwhile], false);
			beforeWrite = async () => {
				await dataSource.query(`UPDATE "time_log" SET "employeeId" = ? WHERE "id" = ?`, [
					PAUL,
					RACE.givenAwayMeanwhile
				]);
			};
			measured.givenAwayMeanwhile = await refile([RACE.givenAwayMeanwhile], false);
			beforeWrite = async () => {
				await insert('organization_project', { ...scope, id: idOf('5', 9), name: 'Shop' });
				await dataSource.query(`UPDATE "task" SET "projectId" = ? WHERE "id" = ?`, [
					idOf('5', 9),
					WEBSITE_TASK
				]);
			};
			measured.taskMovedMeanwhile = await refile([RACE.taskMovedMeanwhile], false);
			await dataSource.query(`UPDATE "task" SET "projectId" = ? WHERE "id" = ?`, [WEBSITE, WEBSITE_TASK]);
			beforeWrite = async () => {
				await dataSource.query(`UPDATE "time_log" SET "taskId" = ? WHERE "id" = ?`, [
					OTHER_WEBSITE_TASK,
					RACE.taskReplacedMeanwhile
				]);
			};
			measured.taskReplacedMeanwhile = await refile([RACE.taskReplacedMeanwhile], false);
			beforeWrite = async () => {
				await dataSource.query(`UPDATE "time_log" SET "projectId" = NULL WHERE "id" = ?`, [
					RACE.projectReplacedMeanwhile
				]);
			};
			measured.projectReplacedMeanwhile = await refile([RACE.projectReplacedMeanwhile], false);
			beforeWrite = async () => {
				await dataSource.query(`UPDATE "time_log" SET "projectId" = ? WHERE "id" = ?`, [
					WEBSITE,
					RACE.refiledMeanwhile
				]);
			};
			measured.refiledMeanwhile = await refile([RACE.refiledMeanwhile], false);
			beforeWrite = async (id) => {
				if (id === RACE.failing) throw new Error('The database went away');
			};
			measured.failing = await refile([RACE.failing, RACE.afterFailing], false);
			beforeWrite = undefined;
			afterWrite = async () => {
				throw new Error('The entry could not be read back');
			};
			measured.failingOnceSaved = await refile([RACE.failingOnceSaved], false);
			afterWrite = undefined;
			writeGuard = () => ({ code: 'TIMESHEET_LOCKED', message: 'The period is locked' });
			measured.refusedByFeature = await refile([RACE.refusedByFeature], false);
			writeGuard = undefined;
			measured.projectsAfterRaces = await projectsOf(Object.values(RACE));

			// Someone who may change everyone's time
			seesEveryone = true;
			measured.ofSomeoneElseByManager = await refile([REFILE.ofSomeoneElse], false);
			controlsOn = false;
			measured.listedWithControlsOff = await list();
			measured.refiledWithControlsOff = await refile([RACE.refusedByFeature], false);
		});
	} finally {
		jest.restoreAllMocks();
		await mikroOrm?.close(true);
		if (dataSource?.isInitialized) {
			await dataSource.destroy();
		}
		for (const [name, value] of Object.entries(previous)) {
			if (value === undefined) delete process.env[name];
			else process.env[name] = value;
		}
		fs.rmSync(file, { force: true });
	}

	return measured;
}

/** The ids of a page's entries, in its order. */
const idsOf = (page: Answer): string[] => page.items.map((item: any) => item.id);

/** What became of each entry of a refile, by entry: `REFILED`, or the reason it was skipped for. */
const outcomes = (result: Answer): Record<string, string> =>
	Object.fromEntries(result.items.map((item: any) => [item.timeLogId, item.reason ?? item.status]));

/** What the refile makes of each December entry, for Marie. */
const EXPECTED = {
	[REFILE.underAnotherProject]: 'REFILED',
	[REFILE.withoutProject]: 'REFILED',
	[REFILE.billedByVoidInvoice]: 'REFILED',
	[REFILE.alreadyRight]: 'NOTHING_TO_CHANGE',
	[REFILE.running]: 'RUNNING',
	[REFILE.approved]: 'TIMESHEET_APPROVED',
	[REFILE.locked]: 'TIMESHEET_LOCKED',
	[REFILE.billedTimesheet]: 'TIMESHEET_LOCKED',
	[REFILE.invoiced]: 'INVOICED',
	[REFILE.withoutTask]: 'NO_TASK_PROJECT',
	[REFILE.taskWithoutProject]: 'NO_TASK_PROJECT',
	[REFILE.taskOfDeletedProject]: 'NO_TASK_PROJECT',
	[REFILE.ofSomeoneElse]: 'NOT_ALLOWED',
	[REFILE.ofOtherOrganization]: 'NOT_FOUND',
	[REFILE.deleted]: 'NOT_FOUND',
	[REFILE.ofOtherTenant]: 'NOT_FOUND',
	[REFILE.taskOfForeignProject]: 'NO_TASK_PROJECT',
	[REFILE.breakOnTask]: 'NO_TASK_PROJECT',
	[UNKNOWN]: 'NOT_FOUND'
};
const REFILED_IDS = [REFILE.underAnotherProject, REFILE.withoutProject, REFILE.billedByVoidInvoice];

describe.each<['MikroORM' | 'TypeORM', 'mikro-orm' | 'typeorm']>([
	['MikroORM', 'mikro-orm'],
	['TypeORM', 'typeorm']
])("Time filed under another project than its task's, on %s", (_name, orm) => {
	let measured: IMeasured;

	beforeAll(async () => {
		measured = await measure(orm);
	}, TIMEOUT);

	describe('the report', () => {
		it('lists the mismatches of the period and nothing else, oldest first, 50 a page', () => {
			const { firstPage, secondPage } = measured;
			expect(firstPage.error).toBeUndefined();
			expect(firstPage.items).toHaveLength(50);
			expect(firstPage.nextCursor).toEqual(expect.any(String));
			expect(secondPage.nextCursor).toBeNull();
			// Each once, the two that start together included
			expect([...idsOf(firstPage), ...idsOf(secondPage)]).toEqual([PAUL_MISMATCH, ...MARIE_MISMATCHES]);
		});

		it('answers each with its person, time, project and task project', () => {
			const [ofPaul, underDeletedProject, ofMarie] = measured.firstPage.items;
			expect(ofPaul).toEqual({
				id: PAUL_MISMATCH,
				employee: { id: PAUL, fullName: 'Paul Martin', imageUrl: null },
				startedAt: '2026-11-01T08:00:00.000Z',
				stoppedAt: '2026-11-01T09:00:00.000Z',
				duration: 3600,
				isRunning: false,
				project: { id: WEBSITE, name: 'Website' },
				task: { id: APP_TASK, title: 'Draw the icon', project: { id: MOBILE_APP, name: 'Mobile app' } }
			});
			expect(underDeletedProject.project).toEqual({ id: DELETED_PROJECT, name: null });
			expect(ofMarie.project).toEqual({ id: MOBILE_APP, name: 'Mobile app' });
			expect(ofMarie.task.project).toEqual({ id: WEBSITE, name: 'Website' });
		});

		it('keeps to the people and the projects asked for', () => {
			expect(idsOf(measured.ofPaul)).toEqual([PAUL_MISMATCH]);
			expect(idsOf(measured.underWebsite)).toEqual([PAUL_MISMATCH]);
		});

		it('shows an employee their own entries only, whoever they ask for', () => {
			const [first, second] = measured.ownPages;
			expect([...idsOf(first), ...idsOf(second)]).toEqual(MARIE_MISMATCHES);
			expect(measured.asksForPaul).toEqual({ items: [], nextCursor: null });
			expect(measured.withoutEmployee).toEqual({ items: [], nextCursor: null });
		});

		it('refuses a cursor it did not make', () => {
			expect(measured.foreignCursor.status).toBe(400);
		});

		it('is not found while the controls are off in the organization', () => {
			expect(measured.listedWithControlsOff.status).toBe(404);
		});
	});

	describe('the refile', () => {
		it('previews what would change, one answer per entry, and writes nothing', () => {
			const { preview, historyAfterPreview, projectsAfterPreview } = measured;
			expect(preview.error).toBeUndefined();
			expect(outcomes(preview)).toEqual(EXPECTED);
			expect(preview).toMatchObject({ preview: true, refiled: 3, skipped: 16 });
			expect(historyAfterPreview).toEqual([]);
			expect(projectsAfterPreview[REFILE.underAnotherProject]).toEqual({
				projectId: MOBILE_APP,
				isEdited: false
			});
			expect(projectsAfterPreview[REFILE.withoutProject]).toEqual({ projectId: null, isEdited: false });
		});

		it('names where each entry is and where it goes, but nothing of an entry the caller may not change', () => {
			const itemOf = (id: string) => measured.preview.items.find((item: any) => item.timeLogId === id);
			const website = { id: WEBSITE, name: 'Website' };
			expect(itemOf(REFILE.underAnotherProject)).toEqual({
				timeLogId: REFILE.underAnotherProject,
				status: 'REFILED',
				project: { id: MOBILE_APP, name: 'Mobile app' },
				task: { id: WEBSITE_TASK, title: 'Write the home page', project: website }
			});
			expect(itemOf(REFILE.approved)).toMatchObject({ status: 'SKIPPED', task: { project: website } });
			// Nor of a project another organization holds
			expect(itemOf(REFILE.taskOfForeignProject).task.project).toBeNull();
			expect(itemOf(REFILE.ofSomeoneElse)).toEqual({
				timeLogId: REFILE.ofSomeoneElse,
				status: 'SKIPPED',
				reason: 'NOT_ALLOWED'
			});
		});

		it("files the entries under their task's project and leaves every skipped one as it was", () => {
			const { applied, projectsAfterApply, projectsAfterPreview, projectsReadByOrm } = measured;
			expect(outcomes(applied)).toEqual(EXPECTED);
			expect(applied).toMatchObject({ preview: false, refiled: 3, skipped: 16 });
			for (const id of Object.values(REFILE)) {
				const refiled = REFILED_IDS.includes(id);
				expect(projectsAfterApply[id]).toEqual(
					refiled ? { projectId: WEBSITE, isEdited: true } : projectsAfterPreview[id]
				);
			}
			for (const id of REFILED_IDS) {
				expect(projectsReadByOrm[id]).toBe(WEBSITE);
			}
		});

		it('writes one history row per refiled entry: the caller, the reason and both projects', () => {
			const rows = measured.historyAfterApply;
			expect(rows.map((row: any) => row.entityId)).toEqual(REFILED_IDS);
			expect(rows[0]).toMatchObject({
				action: 'Updated',
				// The person who asked, not a process
				employeeId: MARIE,
				data: { employeeId: MARIE, reason: 'REFILED_TO_TASK_PROJECT' },
				previousValues: [{ projectId: MOBILE_APP }],
				updatedValues: [{ projectId: WEBSITE }]
			});
			expect(rows[0].data).not.toHaveProperty('actor');
		});

		it('has nothing to change the second time', () => {
			const { appliedAgain, historyAfterApply, historyAfterSecondApply } = measured;
			for (const id of REFILED_IDS) {
				expect(outcomes(appliedAgain)[id]).toBe('NOTHING_TO_CHANGE');
			}
			expect(appliedAgain.refiled).toBe(0);
			expect(historyAfterSecondApply).toEqual(historyAfterApply);
		});

		it('judges an entry again under its lock: what changed since it was read leaves it as it was', () => {
			const { projectsAfterRaces } = measured;
			expect(outcomes(measured.approvedMeanwhile)).toEqual({ [RACE.approvedMeanwhile]: 'TIMESHEET_APPROVED' });
			expect(outcomes(measured.taskMovedMeanwhile)).toEqual({ [RACE.taskMovedMeanwhile]: 'CHANGED' });
			expect(outcomes(measured.givenAwayMeanwhile)).toEqual({ [RACE.givenAwayMeanwhile]: 'CHANGED' });
			for (const id of [RACE.approvedMeanwhile, RACE.taskMovedMeanwhile, RACE.givenAwayMeanwhile]) {
				expect(projectsAfterRaces[id]).toEqual({ projectId: MOBILE_APP, isEdited: false });
			}
		});

		it('leaves an entry whose task or project was replaced meanwhile, since the answer names both', () => {
			const { taskReplacedMeanwhile, projectReplacedMeanwhile, projectsAfterRaces } = measured;
			expect(outcomes(taskReplacedMeanwhile)).toEqual({ [RACE.taskReplacedMeanwhile]: 'CHANGED' });
			expect(outcomes(projectReplacedMeanwhile)).toEqual({ [RACE.projectReplacedMeanwhile]: 'CHANGED' });
			expect(projectsAfterRaces[RACE.taskReplacedMeanwhile]).toEqual({ projectId: MOBILE_APP, isEdited: false });
			expect(projectsAfterRaces[RACE.projectReplacedMeanwhile]).toEqual({ projectId: null, isEdited: false });
			// Also when it was put right: the answer names the project it was under
			expect(outcomes(measured.refiledMeanwhile)).toEqual({ [RACE.refiledMeanwhile]: 'CHANGED' });
			expect(projectsAfterRaces[RACE.refiledMeanwhile]).toEqual({ projectId: WEBSITE, isEdited: false });
		});

		it('answers an entry as refiled when it was saved and only what follows failed', () => {
			expect(outcomes(measured.failingOnceSaved)).toEqual({ [RACE.failingOnceSaved]: 'REFILED' });
			expect(measured.failingOnceSaved).toMatchObject({ refiled: 1, skipped: 0 });
			expect(measured.projectsAfterRaces[RACE.failingOnceSaved].projectId).toBe(WEBSITE);
		});

		it('goes on after an entry that could not be saved', () => {
			expect(outcomes(measured.failing)).toEqual({ [RACE.failing]: 'FAILED', [RACE.afterFailing]: 'REFILED' });
			expect(measured.projectsAfterRaces[RACE.failing].projectId).toBe(MOBILE_APP);
			expect(measured.projectsAfterRaces[RACE.afterFailing].projectId).toBe(WEBSITE);
		});

		it('asks the feature that rules on time entries, as any other edit does', () => {
			expect(outcomes(measured.refusedByFeature)).toEqual({ [RACE.refusedByFeature]: 'TIMESHEET_LOCKED' });
			expect(measured.projectsAfterRaces[RACE.refusedByFeature].projectId).toBe(MOBILE_APP);
		});

		it("refiles a colleague's entry for someone who may change everyone's time", () => {
			expect(outcomes(measured.ofSomeoneElseByManager)).toEqual({ [REFILE.ofSomeoneElse]: 'REFILED' });
		});

		it('is not found while the controls are off in the organization', () => {
			expect(measured.refiledWithControlsOff.status).toBe(404);
		});
	});
});

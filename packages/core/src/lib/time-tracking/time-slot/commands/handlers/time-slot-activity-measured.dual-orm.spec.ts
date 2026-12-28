import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * The "not measured" mark on real tables, through both ORMs: what the merge that follows every slot write makes of it,
 * and what an older client's upload leaves behind in an organization that does not measure activity.
 *
 * One better-sqlite3 database whose tables TypeORM created from the platform's own mapping, the real handlers, the real
 * `TimeSlot` and `Organization` repositories of each ORM. Only the rest of the command bus (activities, timesheet and
 * worked-hours recalculation) and the feature's state stand in.
 *
 * The desktop's upload (`CreateTimeSlotHandler`) runs on TypeORM only: on MikroORM its insert leaves out the slot's
 * employee, and is refused, whatever the organization measures. The slot created on its own runs on both.
 */

const TIMEOUT = 15 * 60 * 1000;

const TENANT = '13220000-0000-4000-8000-000000000001';
const MEASURING_ORGANIZATION = '13220000-0000-4000-8000-000000000002';
const ORGANIZATION = '13220000-0000-4000-8000-000000000003';
const USER = '13220000-0000-4000-8000-000000000004';

type Orm = 'mikro-orm' | 'typeorm';

/** Each ORM writes the time of its own employee, so that neither reads the other's dates. */
const EMPLOYEES: Record<Orm, string> = {
	'mikro-orm': '13220000-0000-4000-8000-000000000011',
	typeorm: '13220000-0000-4000-8000-000000000012'
};

/** What an older client sends for ten minutes. */
const SENT = { duration: 600, keyboard: 120, mouse: 300, overall: 420 };

/** The raw data it sends along, as the text this store's column holds. */
const RAW = JSON.stringify({ keyboard: [7], mouse: [8] });

const UNMEASURED = { keyboard: 0, mouse: 0, overall: 0, activityMeasured: 0 };
const MEASURED = { keyboard: 40, mouse: 60, overall: 100, activityMeasured: null as null };

/** The two slots of each ten-minute group, in the order they were written: the first one is kept. */
const GROUPS = {
	unmeasuredThenMeasured: { hour: '09', slots: [UNMEASURED, MEASURED] },
	measuredThenUnmeasured: { hour: '10', slots: [MEASURED, UNMEASURED] },
	allUnmeasured: { hour: '11', slots: [UNMEASURED, UNMEASURED] },
	neverMarked: { hour: '12', slots: [MEASURED, MEASURED] }
} as const;
type Group = keyof typeof GROUPS;

/** A stored slot's figures. */
interface IStoredSlot {
	duration: number;
	keyboard: number;
	mouse: number;
	overall: number;
	activityMeasured: number | null;
	kbMouseActivity: unknown;
}

/** The slots written for the organization that measures activity, and for the one that does not. */
interface IByOrganization {
	measuring: IStoredSlot[];
	notMeasuring: IStoredSlot[];
}

/** What each ORM left behind. */
interface IOutcome {
	merged: Record<Group, IStoredSlot[]>;
	/** The slot an integration creates on its own. */
	created: IByOrganization;
	/** The slot of an older client's upload, on TypeORM. */
	uploaded?: IByOrganization;
}

async function writeOnBothOrms(): Promise<Record<Orm, IOutcome>> {
	const previous = { DB_ORM: process.env.DB_ORM, DB_TYPE: process.env.DB_TYPE };
	process.env.DB_ORM = 'mikro-orm';
	process.env.DB_TYPE = 'better-sqlite3';

	const database = join(tmpdir(), `time-slot-activity-measured-${process.pid}-${Date.now()}.sqlite`);
	const outcomes = {} as Record<Orm, IOutcome>;

	try {
		await jest.isolateModulesAsync(async () => {
			const { coreEntities } = require('../../../../core/entities');
			const { DataSource } = require('typeorm');
			const { DateUtils } = require('typeorm/util/DateUtils');
			const { MikroORM, EntityCaseNamingStrategy } = require('@mikro-orm/core');
			const { BetterSqliteDriver } = require('@mikro-orm/better-sqlite');
			const { SoftDeleteHandler } = require('mikro-orm-soft-delete');
			const { MIKRO_ORM_AUTO_JOIN_REFS_FOR_FILTERS } = require('@gauzy/config');
			const { RequestContext } = require('../../../../core/context/request-context');
			const { Organization } = require('../../../../organization/organization.entity');
			const {
				MikroOrmOrganizationRepository
			} = require('../../../../organization/repository/mikro-orm-organization.repository');
			const { TimeLog } = require('../../../time-log/time-log.entity');
			const { MikroOrmTimeLogRepository } = require('../../../time-log/repository/mikro-orm-time-log.repository');
			const { ActivityMeasurement } = require('../../activity-measurement');
			const { TimeSlot } = require('../../time-slot.entity');
			const { MikroOrmTimeSlotRepository } = require('../../repository/mikro-orm-time-slot.repository');
			const { CreateTimeSlotCommand } = require('../create-time-slot.command');
			const { TimeSlotCreateCommand } = require('../time-slot-create.command');
			const { TimeSlotMergeCommand } = require('../time-slot-merge.command');
			const { CreateTimeSlotHandler } = require('./create-time-slot.handler');
			const { TimeSlotCreateHandler } = require('./time-slot-create.handler');
			const { TimeSlotMergeHandler } = require('./time-slot-merge.handler');

			const dataSource = new DataSource({
				type: 'better-sqlite3',
				database,
				entities: coreEntities,
				synchronize: true,
				migrationsRun: false,
				logging: false
			});
			await dataSource.initialize();

			let orm: any;
			try {
				orm = await MikroORM.init({
					driver: BetterSqliteDriver,
					dbName: database,
					entities: coreEntities,
					persistOnCreate: true,
					extensions: [SoftDeleteHandler],
					autoJoinRefsForFilters: MIKRO_ORM_AUTO_JOIN_REFS_FOR_FILTERS,
					namingStrategy: EntityCaseNamingStrategy,
					allowGlobalContext: true,
					discovery: { warnWhenNoEntities: false }
				});

				// The placeholder column of the custom-fields embeddables, which the migrations add and `synchronize`
				// does not (see `time-slot-merge.handler.mikro-orm.spec.ts`).
				for (const table of ['employee', 'organization_project']) {
					await dataSource.query(`ALTER TABLE "${table}" ADD "fix_relational_custom_fields" boolean`);
				}

				/** A date as each ORM stores and compares it on this store. */
				const storedDate: Record<Orm, (iso: string) => unknown> = {
					'mikro-orm': (iso) => orm.em.getPlatform().processDateProperty(new Date(iso)),
					typeorm: (iso) => DateUtils.mixedDateToUtcDatetimeString(new Date(iso))
				};

				// A row with the columns given, and a placeholder in every other NOT NULL column without a default.
				const insert = async (table: string, row: Record<string, unknown>) => {
					const columns: any[] = await dataSource.query(`PRAGMA table_info("${table}")`);
					const values: Record<string, unknown> = { ...row };
					for (const column of columns) {
						if (column.name in values || !column.notnull || column.dflt_value !== null || column.pk)
							continue;
						const type = String(column.type).toLowerCase();
						values[column.name] = /int|bool|numeric|decimal|real|float/.test(type)
							? 0
							: /date|time/.test(type)
								? '2026-10-12 09:00:00'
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

				await dataSource.query('PRAGMA foreign_keys = OFF');
				await insert('tenant', { id: TENANT, name: 'Tenant' });
				await insert('organization', { id: MEASURING_ORGANIZATION, tenantId: TENANT, name: 'Measuring' });
				await insert('organization', {
					id: ORGANIZATION,
					tenantId: TENANT,
					name: 'Not measuring',
					measureActivityLevel: 0
				});
				await insert('user', { id: USER, tenantId: TENANT, firstName: 'Ada' });
				for (const id of Object.values(EMPLOYEES)) {
					await insert('employee', { id, tenantId: TENANT, organizationId: ORGANIZATION, userId: USER });
				}

				jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(TENANT);
				jest.spyOn(RequestContext, 'hasPermission').mockReturnValue(true);

				for (const ormType of ['mikro-orm', 'typeorm'] as const) {
					const employeeId = EMPLOYEES[ormType];
					const user = { id: USER, tenantId: TENANT, employeeId };
					jest.spyOn(RequestContext, 'currentUser').mockReturnValue(user);

					for (const { hour, slots } of Object.values(GROUPS)) {
						for (const [index, slot] of slots.entries()) {
							const at = `2026-10-12T${hour}:0${index * 5}:00.000Z`;
							await insert('time_slot', {
								id: `13220000-0000-4000-8${ormType === 'typeorm' ? 1 : 2}${hour}-00000000000${index}`,
								tenantId: TENANT,
								organizationId: ORGANIZATION,
								employeeId,
								startedAt: storedDate[ormType](at),
								createdAt: storedDate[ormType](at),
								updatedAt: storedDate[ormType](at),
								duration: 200,
								...slot
							});
						}
					}

					// One request's entity manager, shared by the handlers as the request context shares it
					const em = orm.em.fork();
					const commandBus = {
						execute: async (command: unknown): Promise<unknown> =>
							command instanceof TimeSlotMergeCommand ? await merge.execute(command) : []
					};
					const measurement = Object.assign(
						new ActivityMeasurement(
							dataSource.getRepository(Organization),
							new MikroOrmOrganizationRepository(em, Organization),
							{ isFeatureEnabledIn: async () => true }
						),
						{ ormType }
					);
					const mikroOrmTimeSlots = new MikroOrmTimeSlotRepository(em, TimeSlot);
					const merge = Object.assign(
						new TimeSlotMergeHandler(dataSource.getRepository(TimeSlot), mikroOrmTimeSlots, commandBus),
						{ ormType }
					);
					const create = Object.assign(
						new CreateTimeSlotHandler(
							dataSource.getRepository(TimeSlot),
							mikroOrmTimeSlots,
							dataSource.getRepository(TimeLog),
							new MikroOrmTimeLogRepository(em, TimeLog),
							{},
							commandBus,
							measurement
						),
						{ ormType }
					);
					const createSingle = new TimeSlotCreateHandler(dataSource.getRepository(TimeSlot), measurement);

					/** The employee's live slots of one hour of an organization, as stored. */
					const read = async (organizationId: string, hour: string): Promise<IStoredSlot[]> => {
						const rows: any[] = await dataSource.query(
							`SELECT "startedAt", "duration", "keyboard", "mouse", "overall", "activityMeasured", "kbMouseActivity"
								FROM "time_slot"
								WHERE "employeeId" = ? AND "organizationId" = ? AND "deletedAt" IS NULL`,
							[employeeId, organizationId]
						);
						const isInHour = ({ startedAt }: any) => {
							// TypeORM stores a date here as UTC text without a zone, which would read back as local time
							const date = new Date(
								typeof startedAt === 'number' ? startedAt : `${startedAt.replace(' ', 'T')}Z`
							);
							return date.toISOString().startsWith(`2026-10-12T${hour}`);
						};
						return rows.filter(isInHour).map(({ startedAt, ...figures }) => figures);
					};

					const merged = {} as Record<Group, IStoredSlot[]>;
					for (const [group, { hour }] of Object.entries(GROUPS)) {
						const at = new Date(`2026-10-12T${hour}:00:00.000Z`);
						await merge.execute(new TimeSlotMergeCommand(ORGANIZATION, employeeId, at, at));
						merged[group as Group] = await read(ORGANIZATION, hour);
					}

					/** Writes one slot for each organization, and reads both back. */
					const forBoth = async (
						hour: string,
						write: (organizationId: string, startedAt: Date) => Promise<unknown>
					): Promise<IByOrganization> => {
						for (const organizationId of [ORGANIZATION, MEASURING_ORGANIZATION]) {
							await write(organizationId, new Date(`2026-10-12T${hour}:00:00.000Z`));
						}
						return {
							measuring: await read(MEASURING_ORGANIZATION, hour),
							notMeasuring: await read(ORGANIZATION, hour)
						};
					};

					// The slot goes through TypeORM on both, as this handler writes it; the switch is read by each ORM
					const outcome: IOutcome = {
						merged,
						created: await forBoth('16', (organizationId, startedAt) =>
							createSingle.execute(
								new TimeSlotCreateCommand({
									organizationId,
									employeeId,
									startedAt,
									time_slot: startedAt,
									...SENT
								})
							)
						)
					};
					if (ormType === 'typeorm') {
						outcome.uploaded = await forBoth('14', (organizationId, startedAt) =>
							create.execute(
								new CreateTimeSlotCommand({
									organizationId,
									employeeId,
									startedAt,
									...SENT,
									kbMouseActivity: RAW
								})
							)
						);
					}
					outcomes[ormType] = outcome;
				}
			} finally {
				jest.restoreAllMocks();
				// Each is closed whatever happens to the other: an open connection keeps the file from being removed
				try {
					await orm?.close(true);
				} finally {
					await dataSource.destroy();
				}
			}
		});
	} finally {
		for (const [name, value] of Object.entries(previous)) {
			if (value === undefined) delete process.env[name];
			else process.env[name] = value;
		}
		for (const file of [database, `${database}-wal`, `${database}-shm`]) {
			rmSync(file, { force: true });
		}
	}

	return outcomes;
}

describe('time slots of an organization that does not measure activity, on real tables', () => {
	let outcomes: Record<Orm, IOutcome>;

	beforeAll(async () => {
		outcomes = await writeOnBothOrms();
	}, TIMEOUT);

	describe.each<[string, Orm]>([
		['TypeORM', 'typeorm'],
		['MikroORM', 'mikro-orm']
	])('%s', (_name, ormType) => {
		const measuredTotals = { duration: 400, keyboard: 40, mouse: 60, overall: 100, activityMeasured: null as null };

		it('a group with one measured slot stays measured with the counts it has, whichever slot is kept', () => {
			const { unmeasuredThenMeasured, measuredThenUnmeasured } = outcomes[ormType].merged;
			expect(unmeasuredThenMeasured).toEqual([expect.objectContaining(measuredTotals)]);
			expect(measuredThenUnmeasured).toEqual([expect.objectContaining(measuredTotals)]);
		});

		it('a group of unmeasured slots stays unmeasured, with its time', () => {
			expect(outcomes[ormType].merged.allUnmeasured).toEqual([
				expect.objectContaining({ duration: 400, ...UNMEASURED })
			]);
		});

		it('a group without a mark merges as before', () => {
			expect(outcomes[ormType].merged.neverMarked).toEqual([
				expect.objectContaining({ ...measuredTotals, overall: 200 })
			]);
		});

		it('a slot created on its own is stored without counts, and with them where activity is measured', () => {
			const { measuring, notMeasuring } = outcomes[ormType].created;
			expect(notMeasuring).toEqual([{ duration: 600, ...UNMEASURED, kbMouseActivity: null }]);
			expect(measuring).toEqual([{ ...SENT, activityMeasured: null, kbMouseActivity: null }]);
		});
	});

	it("an older client's upload keeps its time and none of its counts", () => {
		expect(outcomes.typeorm.uploaded.notMeasuring).toEqual([
			{ duration: 600, ...UNMEASURED, kbMouseActivity: null }
		]);
	});

	it('an organization that measures activity stores the upload as sent', () => {
		const { measuring } = outcomes.typeorm.uploaded;
		expect(measuring).toEqual([{ ...SENT, activityMeasured: null, kbMouseActivity: RAW }]);
	});
});

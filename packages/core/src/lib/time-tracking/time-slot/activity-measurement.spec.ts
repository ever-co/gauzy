// Must stay first: loads the entity graph before any handler pulls an entity (see activity.controller.spec.ts).
import '../../core/entities/internal';

import { Logger } from '@nestjs/common';
import { FeatureEnum, ITimeSlot, PermissionsEnum } from '@gauzy/contracts';
import { RequestContext } from '../../core/context';
import { IntegrationMapSyncTimeSlotCommand } from '../../integration-map/commands/integration-map.sync-time-slot.command';
import { IntegrationMapSyncTimeSlotHandler } from '../../integration-map/commands/handlers/integration-map.sync-time-slot.handler';
import { BulkActivitiesSaveCommand } from '../activity/commands';
import { BulkActivitiesSaveHandler } from '../activity/commands/handlers/bulk-activities-save.handler';
import { ActivityMeasurement, countActivityValues, isInputRecord, mergedActivityMark } from './activity-measurement';
import { CreateTimeSlotCommand } from './commands/create-time-slot.command';
import { TimeSlotBulkCreateCommand } from './commands/time-slot-bulk-create.command';
import { TimeSlotBulkCreateOrUpdateCommand } from './commands/time-slot-bulk-create-or-update.command';
import { TimeSlotCreateCommand } from './commands/time-slot-create.command';
import { UpdateTimeSlotCommand } from './commands/update-time-slot.command';
import { CreateTimeSlotHandler } from './commands/handlers/create-time-slot.handler';
import { TimeSlotBulkCreateHandler } from './commands/handlers/time-slot-bulk-create.handler';
import { TimeSlotBulkCreateOrUpdateHandler } from './commands/handlers/time-slot-bulk-create-or-update.handler';
import { TimeSlotCreateHandler } from './commands/handlers/time-slot-create.handler';
import { UpdateTimeSlotHandler } from './commands/handlers/update-time-slot.handler';

/**
 * An organization that does not measure activity levels stores no keyboard or mouse counts, whatever the client sends:
 * an older desktop app keeps counting, and its slots are stored with zeros and marked as not measured. The time, the
 * screenshots and the apps and pages used are stored as sent. The switch counts only while the time tracking controls
 * are on for the organization the slot belongs to.
 *
 * Every handler that writes a slot runs here for real, over fake repositories that keep what they are asked to store.
 */
const TENANT = 'tenant-1';
const ORGANIZATION = 'organization-1';
const EMPLOYEE = 'employee-1';
const SCOPE = { tenantId: TENANT, organizationId: ORGANIZATION };

/** What an older client counts in ten minutes, whatever the organization's switch says. */
const COUNTS = { keyboard: 120, mouse: 300, overall: 420 };
const RAW_ACTIVITY = { keyboard: [7], mouse: [8] };
const NOT_MEASURED = { keyboard: 0, mouse: 0, overall: 0, activityMeasured: false };

/** What the agent app sends beside the apps used: the keys and the clicks of the slot, as an activity of its own. */
const INPUT_RECORD: any = {
	title: 'Keyboard and Mouse',
	type: 'APP',
	duration: 420,
	metaData: [{ kbPressCount: 2, kbSequence: [30, 48], mouseLeftClickCount: 1, mouseEvents: [{ x: 7, y: 8 }] }]
};
const APP_USED: any = {
	title: 'Editor',
	type: 'APP',
	duration: 60,
	metaData: { title: 'notes.txt', platform: 'linux' }
};

const sentSlot = (minute = '00'): any => ({
	startedAt: `2026-10-12T10:${minute}:00.000Z`,
	duration: 600,
	...COUNTS,
	kbMouseActivity: { ...RAW_ACTIVITY }
});

/** The organization's stored switch, and whether the controls are on (`undefined`: there is no feature service). */
interface IOrganizationState {
	measures: boolean;
	controlsOn: boolean | undefined;
}

const NOT_MEASURING: IOrganizationState = { measures: false, controlsOn: true };

/** The organizations every slot is stored as sent for. */
const MEASURING: Array<[string, IOrganizationState]> = [
	['the time tracking controls are off', { measures: false, controlsOn: false }],
	['the organization measures activity', { measures: true, controlsOn: true }],
	['there is no feature service', { measures: false, controlsOn: undefined }]
];

const measurementOf = ({ measures, controlsOn }: IOrganizationState) => {
	const findOne = jest.fn(async ({ where }: any) =>
		where.id === ORGANIZATION && where.tenantId === TENANT
			? { id: ORGANIZATION, measureActivityLevel: measures }
			: null
	);
	const isFeatureEnabledIn = jest.fn(async () => controlsOn);
	const measurement = new ActivityMeasurement(
		{ findOne } as never,
		{} as never,
		controlsOn === undefined ? undefined : ({ isFeatureEnabledIn } as never)
	);
	Object.assign(measurement, { ormType: 'typeorm' });
	return { measurement, findOne, isFeatureEnabledIn };
};

/** `POST /timesheet/time-slot`, the desktop timer's and the agents' upload. */
async function createSlot(measurement: ActivityMeasurement, sent = sentSlot(), execute = jest.fn(async () => [])) {
	const stored: any[] = [];
	const missing: any = {
		alias: 'q',
		leftJoinAndSelect: () => missing,
		where: () => missing,
		andWhere: () => missing,
		addOrderBy: () => missing,
		limit: () => missing,
		getQueryAndParameters: () => ['', []],
		getOneOrFail: async () => Promise.reject(new Error('EntityNotFound')),
		getMany: async () => []
	};
	const timeSlots = {
		createQueryBuilder: () => missing,
		save: async (slot: any) => stored.push({ ...slot }),
		findOne: async () => stored[0]
	};
	const handler = new CreateTimeSlotHandler(
		timeSlots as never,
		{} as never,
		{ createQueryBuilder: () => missing } as never,
		{} as never,
		{} as never,
		{ execute } as never,
		measurement
	);
	Object.assign(handler, { ormType: 'typeorm' });
	await handler.execute(new CreateTimeSlotCommand({ organizationId: ORGANIZATION, ...sent }));
	return stored;
}

/** The slot an integration, a screenshot or an activity creates on its own. */
async function createSingleSlot(measurement: ActivityMeasurement) {
	const stored: any[] = [];
	await singleCreateHandler(measurement, stored).execute(
		new TimeSlotCreateCommand({ ...SCOPE, employeeId: EMPLOYEE, ...sentSlot() })
	);
	return stored;
}

function singleCreateHandler(measurement: ActivityMeasurement, stored: any[]) {
	const timeSlots = {
		create: (slot: any) => slot,
		save: async (slot: any) => {
			stored.push(slot);
			return { id: 'slot-1', ...slot };
		}
	};
	return new TimeSlotCreateHandler(timeSlots as never, measurement);
}

/** A slot the Hubstaff sync has not mapped yet: the sync creates it through the single create. */
async function syncSlot(measurement: ActivityMeasurement) {
	const stored: any[] = [];
	const single = singleCreateHandler(measurement, stored);
	const execute = async (command: unknown) =>
		command instanceof TimeSlotCreateCommand ? await single.execute(command) : { id: 'map-1' };
	const handler = new IntegrationMapSyncTimeSlotHandler(
		{ execute } as never,
		{ findOneByWhereOptions: async () => Promise.reject(new Error('not mapped')) } as never
	);
	await handler.execute(
		new IntegrationMapSyncTimeSlotCommand({
			entity: { employeeId: EMPLOYEE, tracked: 600, time_slot: sentSlot().startedAt, ...COUNTS } as never,
			sourceId: '42',
			integrationId: 'integration-1',
			organizationId: ORGANIZATION
		})
	);
	return stored;
}

/** `PUT /timesheet/time-slot/:id`. */
async function updateSlot(measurement: ActivityMeasurement, body: any = sentSlot(), stored: any = {}) {
	const updates: any[] = [];
	const timeSlots = {
		findOne: async () => ({ id: 'slot-1', employeeId: EMPLOYEE, ...SCOPE, ...COUNTS, ...stored }),
		update: async (_where: unknown, changes: any) => updates.push(changes)
	};
	const handler = new UpdateTimeSlotHandler(timeSlots as never, {} as never, measurement);
	await handler.execute(new UpdateTimeSlotCommand('slot-1', body));
	return updates;
}

const sentSlots = (): any[] => [sentSlot('00'), sentSlot('10')];

/** The slots of a time log: a manual entry, a tracker's offline upload, an integration's log. */
async function bulkCreateSlots(measurement: ActivityMeasurement, existing: any[] = [], sent = sentSlots()) {
	const stored: any[] = [];
	const timeSlots = {
		// The stored slots are at the first starts asked for, as the handler normalized them
		find: async ({ where }: any) =>
			existing.map((slot, index) => Object.assign(slot, { startedAt: where.startedAt.value[index] })),
		save: async (slots: any[]) => stored.push(...slots)
	};
	const handler = new TimeSlotBulkCreateHandler(
		{ find: async () => [] } as never,
		timeSlots as never,
		{ execute: async () => [] } as never,
		measurement
	);
	await handler.execute(new TimeSlotBulkCreateCommand(sent, EMPLOYEE, ORGANIZATION, TENANT));
	return stored;
}

async function bulkCreateOrUpdateSlots(measurement: ActivityMeasurement, existing: any[] = [], sent = sentSlots()) {
	const stored: any[] = [];
	const handler = new TimeSlotBulkCreateOrUpdateHandler(
		{ find: async () => [] } as never,
		{ find: async () => existing, save: async (slots: any[]) => stored.push(...slots) } as never,
		{} as never,
		{ execute: async () => [] } as never,
		measurement
	);
	await handler.execute(new TimeSlotBulkCreateOrUpdateCommand(sent, EMPLOYEE, ORGANIZATION, TENANT));
	return stored;
}

/** Fake activities that keep what they are asked to store. */
function activityStore() {
	const stored: any[] = [];
	const repository = {
		find: async (): Promise<unknown[]> => [],
		save: async (activities: any[]) => {
			stored.push(...activities);
			return activities;
		},
		metadata: { findRelationWithPropertyPath: (): undefined => undefined },
		manager: {}
	};
	return { stored, repository };
}

/** The activities of `POST /timesheet/time-slot` and `POST /timesheet/activity/bulk`. */
async function saveActivities(measurement: ActivityMeasurement, activities: any[]) {
	const { stored, repository } = activityStore();
	const employees = { findOneBy: async () => ({ id: EMPLOYEE, ...SCOPE }) };
	const handler = new BulkActivitiesSaveHandler(repository as never, employees as never, measurement);
	// The organization sent is another one: the activities are filed under the employee's
	await handler.execute(new BulkActivitiesSaveCommand({ organizationId: 'organization-sent', activities } as never));
	return stored;
}

/** The activities of `PUT /timesheet/time-slot/:id`. */
async function updateActivities(measurement: ActivityMeasurement, activities: any[]) {
	const { stored, repository } = activityStore();
	const timeSlots = { findOne: async () => ({ id: 'slot-1', employeeId: EMPLOYEE, ...SCOPE }) };
	const handler = new UpdateTimeSlotHandler(timeSlots as never, repository as never, measurement);
	await handler.execute(new UpdateTimeSlotCommand('slot-1', { activities } as never));
	return stored;
}

const WRITES: Array<[string, number, (measurement: ActivityMeasurement) => Promise<Array<Partial<ITimeSlot>>>]> = [
	['create', 1, createSlot],
	['single create', 1, createSingleSlot],
	['integration sync', 1, syncSlot],
	['update', 1, updateSlot],
	['bulk create', 2, bulkCreateSlots],
	['bulk create or update', 2, bulkCreateOrUpdateSlots]
];

describe('time slot activity in an organization that does not measure it', () => {
	let log: jest.SpyInstance;

	beforeEach(() => {
		log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(TENANT);
		// The person works in another organization than the one the slot belongs to
		jest.spyOn(RequestContext, 'currentOrganizationId').mockReturnValue('organization-of-the-request');
		jest.spyOn(RequestContext, 'currentEmployeeId').mockReturnValue(EMPLOYEE);
		jest.spyOn(RequestContext, 'currentUser').mockReturnValue({ id: 'user-1', employeeId: EMPLOYEE } as never);
		jest.spyOn(RequestContext, 'hasPermission').mockImplementation(
			(permission) => permission === PermissionsEnum.TIME_TRACKER
		);
	});

	afterEach(() => jest.restoreAllMocks());

	describe.each(WRITES)('%s', (_name, slotCount, write) => {
		it("stores an older client's counts as zeros, marks the slot as not measured and keeps the time", async () => {
			const { measurement, findOne, isFeatureEnabledIn } = measurementOf(NOT_MEASURING);

			const stored = await write(measurement);

			expect(stored).toHaveLength(slotCount);
			for (const slot of stored) {
				expect(slot).toMatchObject({ ...NOT_MEASURED, duration: 600 });
				expect(slot.kbMouseActivity ?? null).toBeNull();
			}
			// Asked once for the whole write, for the organization of the slot
			expect(findOne).toHaveBeenCalledTimes(1);
			expect(findOne.mock.calls[0][0].where).toEqual({ id: ORGANIZATION, tenantId: TENANT });
			expect(isFeatureEnabledIn).toHaveBeenCalledTimes(1);
			expect(isFeatureEnabledIn).toHaveBeenCalledWith(FeatureEnum.FEATURE_TIME_TRACKING_CONTROLS, SCOPE);
		});

		it.each(MEASURING)('stores the counts as sent, without a mark, when %s', async (_when, state) => {
			const stored = await write(measurementOf(state).measurement);

			expect(stored).toHaveLength(slotCount);
			for (const slot of stored) {
				expect(slot).toMatchObject({ ...COUNTS, duration: 600 });
				expect(slot).not.toHaveProperty('activityMeasured');
			}
			expect(log).not.toHaveBeenCalled();
		});
	});

	it('keeps the raw keyboard and mouse data of an organization that measures activity', async () => {
		const { measurement } = measurementOf({ measures: true, controlsOn: true });
		expect((await createSlot(measurement))[0].kbMouseActivity).toEqual(RAW_ACTIVITY);
		expect((await updateSlot(measurement))[0].kbMouseActivity).toEqual(RAW_ACTIVITY);
	});

	it('does not read the feature while the organization measures activity', async () => {
		const { measurement, isFeatureEnabledIn } = measurementOf({ measures: true, controlsOn: true });
		await createSlot(measurement);
		expect(isFeatureEnabledIn).not.toHaveBeenCalled();
	});

	it('stores the counts of an organization the tenant does not have, and never asks for any organization', async () => {
		const { measurement, findOne } = measurementOf(NOT_MEASURING);
		const slot = sentSlot();
		await measurement.discardUnmeasured([slot], { tenantId: 'another-tenant', organizationId: ORGANIZATION });
		expect(slot).toEqual(sentSlot());

		findOne.mockClear();
		await measurement.discardUnmeasured([slot], { tenantId: TENANT, organizationId: undefined });
		expect(findOne).not.toHaveBeenCalled();
		expect(slot).toEqual(sentSlot());
	});

	it('still stores the apps and pages used, and the other data the agents send', async () => {
		const activities = [{ title: 'Editor', duration: 60 }];
		const saved = [{ id: 'activity-1', title: 'Editor' }];
		const execute = jest.fn(async (command: unknown) =>
			command instanceof BulkActivitiesSaveCommand ? saved : []
		) as jest.Mock;

		const [slot] = await createSlot(
			measurementOf(NOT_MEASURING).measurement,
			{ ...sentSlot(), activities, locationActivity: { moves: 3 }, customActivity: { focus: 4 } },
			execute
		);

		const [bulk] = execute.mock.calls
			.map(([command]) => command)
			.filter((c) => c instanceof BulkActivitiesSaveCommand);
		expect(bulk.input.activities).toEqual(activities);
		expect(slot).toMatchObject({
			...NOT_MEASURED,
			activities: saved,
			locationActivity: { moves: 3 },
			customActivity: { focus: 4 }
		});
	});

	describe.each([
		['sent with a slot or on their own', saveActivities],
		['sent with an edit of a slot', updateActivities]
	])('activities %s', (_name, save) => {
		it("leave out the agent app's record of the keyboard and the mouse, and keep the apps used", async () => {
			const { measurement, findOne } = measurementOf(NOT_MEASURING);

			const stored = await save(measurement, [INPUT_RECORD, APP_USED]);

			expect(stored).toHaveLength(1);
			expect(stored[0]).toMatchObject(APP_USED);
			expect(findOne).toHaveBeenCalledTimes(1);
			expect(findOne.mock.calls[0][0].where).toEqual({ id: ORGANIZATION, tenantId: TENANT });
			expect(log).toHaveBeenCalledTimes(1);
			expect(log.mock.calls[0][0]).toContain('Discarded 1 ');
		});

		it.each(MEASURING)('are all stored as sent when %s', async (_when, state) => {
			const stored = await save(measurementOf(state).measurement, [INPUT_RECORD, APP_USED]);
			expect(stored).toEqual([expect.objectContaining(INPUT_RECORD), expect.objectContaining(APP_USED)]);
			expect(log).not.toHaveBeenCalled();
		});

		it('ask nothing about the organization without such a record', async () => {
			const { measurement, findOne } = measurementOf(NOT_MEASURING);
			expect(await save(measurement, [APP_USED])).toHaveLength(1);
			expect(findOne).not.toHaveBeenCalled();
		});
	});

	describe.each([
		['bulk create', bulkCreateSlots],
		['bulk create or update', bulkCreateOrUpdateSlots]
	])('activities the slots of a %s bring along', (_name, write) => {
		const sentWithActivities = () => [{ ...sentSlot('00'), activities: [INPUT_RECORD, APP_USED] }, sentSlot('10')];

		it("leave out the agent app's record of the keyboard and the mouse, and keep the apps used", async () => {
			const { measurement, findOne } = measurementOf(NOT_MEASURING);

			const [slot, bare] = await write(measurement, [], sentWithActivities());

			expect(slot).toMatchObject(NOT_MEASURED);
			expect(slot.activities).toEqual([APP_USED]);
			expect(bare).not.toHaveProperty('activities');
			expect(findOne).toHaveBeenCalledTimes(1);
			// Three counts and the raw data, of two slots, and the record
			expect(log).toHaveBeenCalledTimes(1);
			expect(log.mock.calls[0][0]).toContain('Discarded 9 ');
		});

		it.each(MEASURING)('are all stored as sent when %s', async (_when, state) => {
			const [slot] = await write(measurementOf(state).measurement, [], sentWithActivities());
			expect(slot.activities).toEqual([INPUT_RECORD, APP_USED]);
		});
	});

	it('stores zeros for a count that is no number, of a body that nothing validated', async () => {
		const sent = JSON.parse('{"keyboard":{"toString":null},"mouse":[{"valueOf":1,"toString":2}],"overall":"many"}');
		const [slot] = await createSlot(measurementOf(NOT_MEASURING).measurement, { ...sentSlot(), ...sent });
		expect(slot).toMatchObject({ ...NOT_MEASURED, duration: 600 });
	});

	it('logs how many values it discarded for the organization, and none of the values', async () => {
		await bulkCreateSlots(measurementOf(NOT_MEASURING).measurement);

		expect(log).toHaveBeenCalledTimes(1);
		const [message] = log.mock.calls[0];
		// Three counts and the raw data, of two slots
		expect(message).toContain('Discarded 8 ');
		expect(message).toContain(ORGANIZATION);
		for (const value of [...Object.values(COUNTS), EMPLOYEE]) {
			expect(message).not.toContain(String(value));
		}
	});

	it('logs nothing for a client that sent no counts', async () => {
		const [slot] = await createSlot(measurementOf(NOT_MEASURING).measurement, {
			startedAt: sentSlot().startedAt,
			duration: 600,
			keyboard: 0
		});
		expect(slot).toMatchObject(NOT_MEASURED);
		expect(log).not.toHaveBeenCalled();
	});

	describe('update of a stored slot', () => {
		it('leaves the counts it was tracked with when the body sends none', async () => {
			const { measurement, findOne } = measurementOf(NOT_MEASURING);
			expect(await updateSlot(measurement, { duration: 300 })).toEqual([{ duration: 300 }]);
			expect(findOne).not.toHaveBeenCalled();
		});

		it('empties all of its activity when the body sends one count', async () => {
			const { measurement } = measurementOf(NOT_MEASURING);
			expect(await updateSlot(measurement, { mouse: 12 })).toEqual([{ ...NOT_MEASURED, kbMouseActivity: null }]);
		});

		it('is measured again once the organization measures and counts are sent', async () => {
			const { measurement } = measurementOf({ measures: true, controlsOn: true });
			const unmeasured = { activityMeasured: false };
			expect(await updateSlot(measurement, { ...COUNTS }, unmeasured)).toEqual([
				{ ...COUNTS, activityMeasured: null }
			]);
			// Zeros measure nothing: the slot stays as it was marked
			expect(await updateSlot(measurement, { keyboard: 0, mouse: 0, overall: 0 }, unmeasured)).toEqual([
				{ keyboard: 0, mouse: 0, overall: 0 }
			]);
		});
	});

	describe('bulk writes over stored slots', () => {
		const storedSlot = (values: Record<string, unknown>) => ({
			id: 'stored',
			startedAt: new Date('2026-10-12T10:00:00.000Z'),
			timeLogs: [] as unknown[],
			keyboard: 5,
			mouse: 6,
			overall: 11,
			...values
		});

		it('bulk create or update adds no counts to a measured slot, which stays measured', async () => {
			const [slot] = await bulkCreateOrUpdateSlots(measurementOf(NOT_MEASURING).measurement, [
				storedSlot({ activityMeasured: null })
			]);
			expect(slot).toMatchObject({ id: 'stored', keyboard: 5, mouse: 6, overall: 11, activityMeasured: null });
		});

		it('bulk create or update measures an unmeasured slot again once counts are added to it', async () => {
			const [slot] = await bulkCreateOrUpdateSlots(
				measurementOf({ measures: true, controlsOn: true }).measurement,
				[storedSlot({ keyboard: 0, mouse: 0, overall: 0, activityMeasured: false })]
			);
			expect(slot).toMatchObject({ id: 'stored', ...COUNTS, activityMeasured: null });
		});

		it('bulk create changes only the slots it inserts', async () => {
			const existing = storedSlot({ activityMeasured: null });
			const stored = await bulkCreateSlots(measurementOf(NOT_MEASURING).measurement, [existing]);
			expect(stored).toHaveLength(1);
			expect(stored[0]).toMatchObject(NOT_MEASURED);
			expect(existing).toMatchObject({ keyboard: 5, mouse: 6, overall: 11, activityMeasured: null });
		});
	});
});

describe('mergedActivityMark', () => {
	it('is "not measured" only when every merged slot is', () => {
		expect(mergedActivityMark([{ activityMeasured: false }, { activityMeasured: false }])).toEqual({
			activityMeasured: false
		});
		expect(mergedActivityMark([{ activityMeasured: false }, { activityMeasured: null }])).toEqual({
			activityMeasured: null
		});
		expect(mergedActivityMark([{}, { activityMeasured: false }])).toEqual({ activityMeasured: null });
	});

	it('adds nothing when no merged slot carries a mark', () => {
		expect(mergedActivityMark([{ activityMeasured: null }, {}])).toEqual({});
	});
});

describe('countActivityValues', () => {
	it('counts the counts above zero and the raw data', () => {
		expect(countActivityValues({ ...COUNTS, kbMouseActivity: RAW_ACTIVITY })).toBe(4);
		expect(countActivityValues({ keyboard: 0, mouse: 2 })).toBe(1);
		expect(countActivityValues({ kbMouseActivity: null })).toBe(0);
	});

	it('counts a number sent as text, and nothing that is no number', () => {
		expect(countActivityValues({ keyboard: '12', mouse: 'many', overall: '' } as never)).toBe(1);
		expect(countActivityValues({ keyboard: { toString: null }, mouse: [7], overall: true } as never)).toBe(0);
	});
});

describe('isInputRecord', () => {
	it('tells the record of the keyboard and the mouse by what it holds, however it is sent', () => {
		const [fields] = INPUT_RECORD.metaData;
		for (const metaData of [[fields], fields, JSON.stringify([fields]), JSON.stringify(fields)]) {
			expect(isInputRecord({ metaData })).toBe(true);
		}
		// A client that counted nothing still sent its record
		expect(isInputRecord({ metaData: { kbPressCount: 0 } as never })).toBe(true);
	});

	it('does not take an app or a page used for one', () => {
		const used = [
			{ url: 'https://example.test', title: 'Mouse' },
			'{"title":"Keyboard"}',
			'not json',
			'',
			null,
			undefined,
			[]
		];
		for (const metaData of used) {
			expect(isInputRecord({ metaData: metaData as never })).toBe(false);
		}
		expect(isInputRecord(undefined)).toBe(false);
	});
});

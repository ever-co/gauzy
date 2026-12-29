import { BadRequestException, ConflictException, HttpException, HttpStatus, NotFoundException } from '@nestjs/common';
import {
	HubstaffAuthorizationState,
	HubstaffErrorCode,
	HubstaffRunOutcome,
	HubstaffSyncMode,
	IHubstaffSyncState,
	OperationStatus
} from '@gauzy/contracts';
import { OperationLeaseLostError, OperationService, RequestContext } from '@gauzy/core';
import { IOperationStore, typeOrmOperationStore } from '@gauzy/core/src/lib/operation/testing/operation-store.harness';
import { HUBSTAFF_SYNC_WAIT_BUDGET_MS, HubstaffWaitBudget } from './hubstaff-request-pacer';
import {
	HUBSTAFF_RUN_ISSUE_LIMIT,
	HUBSTAFF_SYNC_AGGREGATE,
	HUBSTAFF_SYNC_OPERATION,
	HUBSTAFF_SYNC_STEP_RETRY,
	HubstaffSyncStep,
	hubstaffSyncRunDefinition
} from './hubstaff-sync-run.definition';
import { HubstaffListTooLongException } from './hubstaff-error';
import { HubstaffSessionIssue } from './hubstaff-time-import';
import {
	checkedRunInput,
	HUBSTAFF_RUNS_PAGE_SIZE,
	HubstaffSyncRunService,
	isStranded,
	localDayOf,
	outcomeOf,
	scopeOf,
	submissionKeyOf
} from './hubstaff-sync-run.service';
import { HubstaffClientLinking } from './hubstaff-client-linking';

const CONNECTION = { id: 'connection-1', tenantId: 'tenant-1', organizationId: 'org-1' };
const OTHER_CONNECTION = { id: 'connection-2', tenantId: 'tenant-1', organizationId: 'org-1' };
const RANGE = { hubstaffOrganizationId: '123', start: '2026-12-01', end: '2026-12-15' };

/** The Hubstaff side of a run: every import answers at once, a page of records each. */
function hubstaffMock() {
	let sink: ((issue: unknown) => void) | undefined;
	return {
		leave: (issue: unknown) => sink?.(issue),
		accessFor: jest.fn(async (_id: string, _token: unknown, budget: HubstaffWaitBudget) => ({ budget })),
		collectIssues: jest.fn(async (issues: (issue: unknown) => void, work: () => Promise<unknown>) => {
			sink = issues;
			try {
				return await work();
			} finally {
				sink = undefined;
			}
		}),
		syncedEntitiesOf: jest.fn(async () => ({
			projects: true,
			tasks: true,
			activities: true,
			screenshots: true,
			clients: true
		})),
		importProjects: jest.fn(async (..._: unknown[]): Promise<unknown[]> => [
			{ sourceId: 11, gauzyId: 'project-a' },
			{ sourceId: 12, gauzyId: 'project-b' }
		]),
		importClients: jest.fn(async (..._: unknown[]): Promise<unknown[]> => [[{ id: 'client' }]]),
		importTasks: jest.fn(async (..._: unknown[]): Promise<unknown[]> => [
			[{ id: 'task-1' }, { id: 'task-2' }],
			[{ id: 'task-3' }]
		]),
		// Someone worked on project 11 in every window
		importTimeWindow: jest.fn(
			async ({ carried, beforeSync }: { carried: unknown[]; beforeSync?: (ids: string[]) => Promise<void> }) => {
				await beforeSync?.(['11']);
				return { timeLogs: [{ id: 'log' }], carried: [...carried, { id: carried.length + 1 }] };
			}
		),
		// Project 11 was imported before; 12 is new
		// The projects first imported since an instant: the second one is new
		mappedSourceIds: jest.fn(async (..._: unknown[]) => new Set(['12'])),
		importActivities: jest.fn(async (..._: unknown[]) => ({
			application: [[{ id: 'app' }]],
			urls: [] as unknown[]
		})),
		importScreenshots: jest.fn(async (..._: unknown[]): Promise<unknown[]> => [[{ id: 'shot' }]])
	};
}

/** Waits until `ready` holds, a turn of the event loop at a time. */
async function until(ready: () => boolean | Promise<boolean>): Promise<void> {
	for (let turn = 0; turn < 500; turn++) {
		if (await ready()) {
			return;
		}
		await new Promise((resolve) => setImmediate(resolve));
	}
	throw new Error('never ready');
}

describe('HubstaffSyncRunService (real operation runtime, SQLite)', () => {
	let store: IOperationStore;
	let hubstaff: ReturnType<typeof hubstaffMock>;
	let states: {
		connection: jest.Mock;
		stateFor: jest.Mock;
		recordRun: jest.Mock;
		recordAuthorization: jest.Mock;
		recordRunEnd: jest.Mock;
	};
	let state: Partial<IHubstaffSyncState>;
	let syncs: { recordSyncCompleted: jest.Mock };
	let features: { isFeatureEnabledIn: jest.Mock };
	let events: { runEnded: jest.Mock };
	let service: HubstaffSyncRunService;
	let drive: jest.SpyInstance;

	/** Waits for the background drive of the latest run to end. */
	const finished = async () => await drive.mock.results[drive.mock.results.length - 1].value;
	const runIds = async () => (await store.query(`SELECT "id" FROM "operation"`)).map(({ id }) => id as string);

	beforeEach(async () => {
		store = await typeOrmOperationStore();
		// A step tried again waits for nothing here
		jest.spyOn(store.service as any, 'wait').mockResolvedValue(undefined);
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue('tenant-1');
		jest.spyOn(RequestContext, 'currentOrganizationId').mockReturnValue('org-1');
		hubstaff = hubstaffMock();
		state = { syncMode: HubstaffSyncMode.RANGE, updateMarginHours: 48, fullRunEveryDays: 7 };
		states = {
			stateFor: jest.fn(async () => state),
			recordRunEnd: jest.fn(async () => undefined),
			connection: jest.fn(async (id: string) => {
				const connection = [CONNECTION, OTHER_CONNECTION].find((candidate) => candidate.id === id);
				if (!connection) {
					throw new NotFoundException('Hubstaff integration not found');
				}
				return connection;
			}),
			recordRun: jest.fn(async () => undefined),
			recordAuthorization: jest.fn(async () => undefined)
		};
		syncs = { recordSyncCompleted: jest.fn(async () => ({})) };
		features = { isFeatureEnabledIn: jest.fn(async () => true) };
		events = { runEnded: jest.fn(async () => undefined) };
		service = new HubstaffSyncRunService(
			store.registry,
			store.service,
			hubstaff as never,
			states as never,
			syncs as never,
			features as never,
			events as never
		);
		service.onModuleInit();
		drive = jest.spyOn(service as any, 'drive');
	});

	afterEach(async () => {
		await store.close();
		jest.restoreAllMocks();
	});

	it('runs every step in order, in the background, and records the run on the connection and its sync', async () => {
		const started = await service.start('connection-1', RANGE);
		await finished();

		expect(started).toEqual(
			expect.objectContaining({
				integrationId: 'connection-1',
				hubstaffOrganizationId: '123',
				start: '2026-12-01'
			})
		);
		expect(states.recordRun).toHaveBeenCalledWith(CONNECTION, started.id, null);
		const [operation] = await store.query(`SELECT * FROM "operation"`);
		expect(operation).toEqual(
			expect.objectContaining({
				type: HUBSTAFF_SYNC_OPERATION,
				aggregateType: HUBSTAFF_SYNC_AGGREGATE,
				aggregateId: 'connection-1',
				tenantId: 'tenant-1',
				organizationId: 'org-1'
			})
		);
		expect((await store.stepRows(started.id)).map(({ name, status }) => [name, status])).toEqual(
			Object.values(HubstaffSyncStep).map((name) => [name, 'COMPLETED'])
		);

		const run = await service.get('connection-1', started.id);
		expect(run).toEqual(
			expect.objectContaining({
				status: OperationStatus.COMPLETED,
				outcome: HubstaffRunOutcome.SUCCEEDED,
				counts: { project: 2, client: 1, task: 3, activity: 3, application: 1, screenshot: 1 },
				issues: [],
				issuesNotListed: 0
			})
		);
		expect(syncs.recordSyncCompleted).toHaveBeenCalledWith('connection-1', {
			tenantId: 'tenant-1',
			organizationId: 'org-1',
			counts: run.counts
		});
		expect(states.recordAuthorization).toHaveBeenCalledWith(
			expect.objectContaining({ id: 'connection-1' }),
			HubstaffAuthorizationState.OK
		);
		// Past days: the run ends at the end of its last day, and is not the last full run
		expect(states.recordRunEnd).toHaveBeenCalledWith(expect.objectContaining({ id: 'connection-1' }), {
			watermark: new Date('2026-12-16T00:00:00Z'),
			hubstaffOrganizationId: '123',
			runId: started.id
		});
		expect(run.full).toBe(true);
		// The days of the activities and screenshots reach their imports as asked, in the server's time zone, through
		// the last day: their range stops at the day after it, as the page's imports take one
		const [, , , , days] = hubstaff.importActivities.mock.calls[0] as any;
		expect([days.start.getFullYear(), days.start.getMonth(), days.start.getDate()]).toEqual([2026, 11, 1]);
		expect([days.end.getFullYear(), days.end.getMonth(), days.end.getDate()]).toEqual([2026, 11, 16]);
		// The run is recorded on its connection before it is driven
		expect(states.recordRun.mock.invocationCallOrder[0]).toBeLessThan(drive.mock.invocationCallOrder[0]);
		// Its end facts are the last step's last write, once: they name the end, by an id kept with the run
		expect(events.runEnded).toHaveBeenCalledTimes(1);
		expect(events.runEnded).toHaveBeenCalledWith(
			expect.objectContaining({ integrationId: 'connection-1' }),
			expect.objectContaining({ operationId: started.id, stepName: HubstaffSyncStep.FINISH }),
			expect.objectContaining({ counts: run.counts }),
			{ outcome: HubstaffRunOutcome.SUCCEEDED, authorizationExpired: false },
			{ endId: expect.any(String) }
		);
		expect(syncs.recordSyncCompleted.mock.invocationCallOrder[0]).toBeLessThan(
			events.runEnded.mock.invocationCallOrder[0]
		);
	});

	it('tries the last step again when its end facts cannot be written, and tells the end once it is', async () => {
		events.runEnded.mockRejectedValueOnce(new Error('connection lost'));

		const started = await service.start('connection-1', RANGE);
		await finished();

		expect((await service.get('connection-1', started.id)).outcome).toBe(HubstaffRunOutcome.SUCCEEDED);
		expect(events.runEnded.mock.calls.map(([, , , ending]) => ending.outcome)).toEqual([
			HubstaffRunOutcome.SUCCEEDED,
			HubstaffRunOutcome.SUCCEEDED
		]);
		// The attempt tried again tells the same end: the id kept before the first attempt's facts
		const [first, second] = events.runEnded.mock.calls.map((call) => (call as unknown[])[4] as { endId: string });
		expect(first.endId).toEqual(expect.any(String));
		expect(second.endId).toBe(first.endId);
		// The sync is stamped once: the attempt tried again finds the run succeeded
		expect(syncs.recordSyncCompleted).toHaveBeenCalledTimes(1);
		expect(states.recordRunEnd).toHaveBeenCalledTimes(1);
	});

	it('ends a run whose sync is stamped succeeded, though it was cancelled while its end facts failed', async () => {
		events.runEnded.mockImplementationOnce(async () => {
			const [id] = await runIds();
			await service.cancel('connection-1', id);
			throw new Error('connection lost');
		});

		const started = await service.start('connection-1', RANGE);
		await finished();

		// Too late after the stamp: the attempt tried again writes the facts, and the run succeeds
		expect(await service.get('connection-1', started.id)).toEqual(
			expect.objectContaining({ status: OperationStatus.COMPLETED, outcome: HubstaffRunOutcome.SUCCEEDED })
		);
		expect(events.runEnded).toHaveBeenCalledTimes(2);
		expect(syncs.recordSyncCompleted).toHaveBeenCalledTimes(1);
	});

	it('ends a refused run as its end facts told, though cancelled while its connection was marked', async () => {
		hubstaff.importTasks.mockRejectedValueOnce(
			new HttpException(
				{ code: HubstaffErrorCode.AUTHORIZATION_EXPIRED, message: 'refused' },
				HttpStatus.UNAUTHORIZED
			)
		);
		states.recordAuthorization.mockImplementationOnce(async () => {
			const [id] = await runIds();
			await service.cancel('connection-1', id);
			throw new Error('connection lost');
		});

		const started = await service.start('connection-1', RANGE);
		await finished();

		// The facts were written before the mark failed: the attempt tried again marks the connection, as they told
		expect(await service.get('connection-1', started.id)).toEqual(
			expect.objectContaining({ outcome: HubstaffRunOutcome.AUTHORIZATION_EXPIRED })
		);
		expect(events.runEnded).toHaveBeenCalledTimes(1);
		expect(states.recordAuthorization).toHaveBeenCalledTimes(2);
		expect(states.recordAuthorization).toHaveBeenLastCalledWith(
			expect.objectContaining({ id: 'connection-1' }),
			HubstaffAuthorizationState.EXPIRED
		);
	});

	it('ends a stamped run succeeded when its end facts fail each attempt, telling no failure', async () => {
		events.runEnded.mockRejectedValue(new Error('connection lost'));

		const started = await service.start('connection-1', RANGE);
		await finished();

		expect((await service.get('connection-1', started.id)).outcome).toBe(HubstaffRunOutcome.SUCCEEDED);
		expect(new Set(events.runEnded.mock.calls.map(([, , , ending]) => ending.outcome))).toEqual(
			new Set([HubstaffRunOutcome.SUCCEEDED])
		);
		expect(syncs.recordSyncCompleted).toHaveBeenCalledTimes(1);
	});

	it('ends a refused run as its end facts told when its connection cannot be marked, telling no more', async () => {
		hubstaff.importTasks.mockRejectedValueOnce(
			new HttpException(
				{ code: HubstaffErrorCode.AUTHORIZATION_EXPIRED, message: 'refused' },
				HttpStatus.UNAUTHORIZED
			)
		);
		states.recordAuthorization.mockRejectedValue(new Error('connection lost'));

		const started = await service.start('connection-1', RANGE);
		await finished();

		expect(await service.get('connection-1', started.id)).toEqual(
			expect.objectContaining({
				status: OperationStatus.COMPENSATED,
				outcome: HubstaffRunOutcome.AUTHORIZATION_EXPIRED
			})
		);
		expect(events.runEnded).toHaveBeenCalledTimes(1);
	});

	it('ends cancelled a retried run its operator cancels, though its earlier failure was told', async () => {
		const forGood = Object.assign(new Error('Connection terminated'), { retryable: false });
		hubstaff.importTimeWindow.mockRejectedValueOnce(forGood);
		const started = await service.start('connection-1', RANGE);
		await finished();
		expect((await service.get('connection-1', started.id)).outcome).toBe(HubstaffRunOutcome.FAILED);

		// The operator retries it, then cancels the retry before it fails again
		hubstaff.importTimeWindow.mockImplementationOnce(async () => {
			await service.cancel('connection-1', started.id);
			throw new Error('connection lost');
		});
		await store.service.retry(started.id).catch(() => undefined);

		expect(await service.get('connection-1', started.id)).toEqual(
			expect.objectContaining({ status: OperationStatus.COMPENSATED, outcome: HubstaffRunOutcome.CANCELLED })
		);
	});

	it('succeeds only once the sync is stamped, trying the last step again when the stamp fails', async () => {
		syncs.recordSyncCompleted.mockRejectedValueOnce(new Error('connection lost'));

		const started = await service.start('connection-1', RANGE);
		await finished();

		expect(syncs.recordSyncCompleted).toHaveBeenCalledTimes(2);
		expect((await service.get('connection-1', started.id)).outcome).toBe(HubstaffRunOutcome.SUCCEEDED);
		// The progress is written once, after the stamp went through
		expect(states.recordRunEnd).toHaveBeenCalledTimes(1);
		expect(states.recordRunEnd.mock.invocationCallOrder[0]).toBeGreaterThan(
			syncs.recordSyncCompleted.mock.invocationCallOrder[1]
		);
	});

	it('stamps a run once when its progress cannot be written after the stamp, and still succeeds', async () => {
		states.recordRunEnd.mockRejectedValue(new Error('connection lost'));
		jest.spyOn((service as any).logger, 'warn').mockImplementation(() => undefined);

		const started = await service.start('connection-1', RANGE);
		await finished();

		expect(syncs.recordSyncCompleted).toHaveBeenCalledTimes(1);
		expect(states.recordRunEnd).toHaveBeenCalledTimes(1);
		expect((await service.get('connection-1', started.id)).outcome).toBe(HubstaffRunOutcome.SUCCEEDED);
	});

	it('leaves the progress as it was when the stamp never goes through: the next run reads again', async () => {
		syncs.recordSyncCompleted.mockRejectedValue(new Error('connection lost'));

		const started = await service.start('connection-1', RANGE);
		await finished();

		expect(syncs.recordSyncCompleted).toHaveBeenCalledTimes(HUBSTAFF_SYNC_STEP_RETRY.maxAttempts);
		expect((await service.get('connection-1', started.id)).outcome).toBe(HubstaffRunOutcome.FAILED);
		expect(states.recordRunEnd).not.toHaveBeenCalled();
	});

	it('ends a run cancelled while its last step waited to be tried again cancelled, stamping nothing', async () => {
		syncs.recordSyncCompleted.mockImplementationOnce(async () => {
			const [id] = await runIds();
			await service.cancel('connection-1', id);
			throw new Error('connection lost');
		});

		const started = await service.start('connection-1', RANGE);
		await finished();

		expect(syncs.recordSyncCompleted).toHaveBeenCalledTimes(1);
		expect(await service.get('connection-1', started.id)).toEqual(
			expect.objectContaining({ status: OperationStatus.COMPENSATED, outcome: HubstaffRunOutcome.CANCELLED })
		);
	});

	it('tells no failure of a run cancelled while its last attempt failed, however recent its last check', async () => {
		let attempts = 0;
		syncs.recordSyncCompleted.mockImplementation(async () => {
			if (++attempts === HUBSTAFF_SYNC_STEP_RETRY.maxAttempts) {
				// Within a second of the step's own check, which answered "not cancelled"
				const [id] = await runIds();
				await service.cancel('connection-1', id);
			}
			throw new ConflictException({ code: 'INTEGRATION_GONE', message: 'removed' });
		});

		const started = await service.start('connection-1', RANGE);
		await finished();

		expect(attempts).toBe(HUBSTAFF_SYNC_STEP_RETRY.maxAttempts);
		expect((await service.get('connection-1', started.id)).outcome).toBe(HubstaffRunOutcome.CANCELLED);
		expect(events.runEnded).not.toHaveBeenCalled();
	});

	it('ends a run failed, as told, when a cancel is asked once its failure is kept', async () => {
		syncs.recordSyncCompleted.mockRejectedValue(
			new ConflictException({ code: 'INTEGRATION_GONE', message: 'removed' })
		);
		events.runEnded.mockImplementationOnce(async () => {
			const [id] = await runIds();
			await service.cancel('connection-1', id);
		});

		const started = await service.start('connection-1', RANGE);
		await finished();

		expect((await service.get('connection-1', started.id)).outcome).toBe(HubstaffRunOutcome.FAILED);
		expect(events.runEnded).toHaveBeenCalledTimes(1);
	});

	it('tells nothing of a failure by a worker that lost the run’s lease', async () => {
		const started = await service.start('connection-1', RANGE);
		await finished();
		events.runEnded.mockClear();
		const input = { integrationId: 'connection-1', tenantId: 'tenant-1', organizationId: 'org-1', ...RANGE };
		const context = (checkpointVariables: () => Promise<void>) => ({
			operationId: started.id,
			attempt: HUBSTAFF_SYNC_STEP_RETRY.maxAttempts,
			cancelRequested: async () => false,
			checkpointVariables
		});
		const lost = () => new OperationLeaseLostError(started.id, 'this-worker', 'another-worker');

		// The step's work found the lease lost, or the failure could not be kept for it
		await (service as any).tellFailed(input, context(async () => undefined), {}, lost());
		await (service as any).tellFailed(
			input,
			context(async () => {
				throw lost();
			}),
			{},
			new Error('connection reset')
		);

		expect(events.runEnded).not.toHaveBeenCalled();
	});

	it('ends a run cancelled after its last step began cancelled, while its sync is not stamped yet', async () => {
		const cancelledNow = (service as any).cancelledNow.bind(service);
		let checks = 0;
		jest.spyOn(service as any, 'cancelledNow').mockImplementation(async (context: any) => {
			const answer = await cancelledNow(context);
			if (++checks === 1) {
				// The cancel arrives right after the step's first check
				await service.cancel('connection-1', context.operationId);
			}
			return answer;
		});

		const started = await service.start('connection-1', RANGE);
		await finished();

		// The step's two checks, then the failure's own, which tells nobody of a cancelled run
		expect(checks).toBe(3);
		expect(syncs.recordSyncCompleted).not.toHaveBeenCalled();
		expect(events.runEnded).not.toHaveBeenCalled();
		expect(await service.get('connection-1', started.id)).toEqual(
			expect.objectContaining({ status: OperationStatus.COMPENSATED, outcome: HubstaffRunOutcome.CANCELLED })
		);
	});

	it('ends a run cancelled while its authorization was written cancelled, stamping nothing', async () => {
		states.recordAuthorization.mockImplementationOnce(async () => {
			const [id] = await runIds();
			await service.cancel('connection-1', id);
		});

		const started = await service.start('connection-1', RANGE);
		await finished();

		expect(syncs.recordSyncCompleted).not.toHaveBeenCalled();
		expect(await service.get('connection-1', started.id)).toEqual(
			expect.objectContaining({ status: OperationStatus.COMPENSATED, outcome: HubstaffRunOutcome.CANCELLED })
		);
	});

	it('imports nothing, and does not try again, while sync runs are off for the run', async () => {
		features.isFeatureEnabledIn.mockResolvedValue(false);

		const started = await service.start('connection-1', RANGE);
		await finished();

		expect(features.isFeatureEnabledIn).toHaveBeenCalledTimes(1);
		expect(features.isFeatureEnabledIn).toHaveBeenCalledWith('FEATURE_HUBSTAFF_SYNC_RUNS', {
			tenantId: 'tenant-1',
			organizationId: 'org-1'
		});
		expect(hubstaff.importProjects).not.toHaveBeenCalled();
		expect((await service.get('connection-1', started.id)).outcome).toBe(HubstaffRunOutcome.FAILED);
		// Turned off, sync runs tell nothing
		expect(events.runEnded).not.toHaveBeenCalled();
	});

	it('drives a run whose record on the connection could not be written', async () => {
		states.recordRun.mockRejectedValueOnce(new Error('connection lost'));

		const started = await service.start('connection-1', RANGE);
		await finished();

		expect((await service.get('connection-1', started.id)).outcome).toBe(HubstaffRunOutcome.SUCCEEDED);
	});

	it('drives a run nobody drives when another is asked for, and still answers 409', async () => {
		drive.mockImplementationOnce(async () => undefined);
		const stranded = await service.start('connection-1', RANGE);
		await store.query(`UPDATE "operation" SET "createdAt" = datetime('now', '-5 minutes')`);

		const refusal = await service.start('connection-1', RANGE).catch((error) => error);
		await finished();

		expect(refusal).toBeInstanceOf(ConflictException);
		expect(drive).toHaveBeenLastCalledWith(stranded.id);
		expect((await service.get('connection-1', stranded.id)).outcome).toBe(HubstaffRunOutcome.SUCCEEDED);
	});

	it('answers a started run though its steps cannot be read, so the answer kept for its key is the run', async () => {
		jest.spyOn(store.service, 'findSteps').mockRejectedValueOnce(new Error('connection lost'));

		const started = await service.start('connection-1', RANGE, { idempotencyKey: 'acme-december-week-5' });
		await finished();

		expect(started).toEqual(expect.objectContaining({ id: expect.any(String), status: OperationStatus.PENDING }));
		expect(started).not.toHaveProperty('step');
		expect(drive).toHaveBeenCalledWith(started.id);
	});

	it('records a run nobody drives on its connection before a keyed start sent again drives it', async () => {
		// The first start's record failed, and its drive never ran
		states.recordRun.mockRejectedValueOnce(new Error('connection lost'));
		drive.mockImplementationOnce(async () => undefined);
		const stranded = await service.start('connection-1', RANGE, { idempotencyKey: 'acme-december-week-3' });
		await store.query(`UPDATE "operation" SET "createdAt" = datetime('now', '-5 minutes')`);

		await service.start('connection-1', RANGE, { idempotencyKey: 'acme-december-week-3' });
		await finished();

		expect(states.recordRun.mock.calls).toEqual([
			[CONNECTION, stranded.id, null],
			[CONNECTION, stranded.id, null]
		]);
		expect(states.recordRun.mock.invocationCallOrder[1]).toBeLessThan(drive.mock.invocationCallOrder[1]);
	});

	it('records no stranded run in the place of a newer run its connection names', async () => {
		drive.mockImplementationOnce(async () => undefined);
		const stranded = await service.start('connection-1', RANGE, { idempotencyKey: 'acme-december-week-6' });
		await store.query(`UPDATE "operation" SET "createdAt" = datetime('now', '-5 minutes')`);
		// An attempt that read the connection once another one resumed the run, which ended, and a newer run started
		const newer = { id: 'run-newer', createdAt: new Date() };
		const findById = store.service.findById.bind(store.service);
		jest.spyOn(store.service, 'findById').mockImplementation(async (id: string) =>
			id === newer.id ? (newer as never) : await findById(id)
		);
		state = { ...state, lastRunId: newer.id };

		await service.start('connection-1', RANGE, { idempotencyKey: 'acme-december-week-6' });
		await finished();

		// The first start's record only
		expect(states.recordRun.mock.calls).toEqual([[CONNECTION, stranded.id, null]]);
	});

	it('records no run again that its connection names already', async () => {
		drive.mockImplementationOnce(async () => undefined);
		const stranded = await service.start('connection-1', RANGE);
		state = { ...state, lastRunId: stranded.id };
		await store.query(`UPDATE "operation" SET "createdAt" = datetime('now', '-5 minutes')`);

		await service.start('connection-1', RANGE).catch((error) => error);
		await finished();

		expect(states.recordRun).toHaveBeenCalledTimes(1);
		expect(drive).toHaveBeenCalledTimes(2);
	});

	it("answers a keyed start of another organization with the live run's conflict, not as its repeat", async () => {
		// A connection of no organization; the first organization's run is still going
		states.connection.mockResolvedValue({ ...CONNECTION, organizationId: null });
		let release: () => void = () => undefined;
		hubstaff.importProjects.mockImplementationOnce(() => new Promise((resolve) => (release = () => resolve([]))));
		const first = await service.start('connection-1', RANGE, { idempotencyKey: 'acme-december-week-4' });
		await until(() => hubstaff.importProjects.mock.calls.length > 0);
		jest.spyOn(RequestContext, 'currentOrganizationId').mockReturnValue('org-2');

		const refusal = await service
			.start('connection-1', RANGE, { idempotencyKey: 'acme-december-week-4' })
			.catch((error) => error);

		expect(refusal).toBeInstanceOf(ConflictException);
		expect(refusal.getResponse()).toEqual(
			expect.objectContaining({
				code: HubstaffErrorCode.SYNC_IN_PROGRESS,
				run: expect.objectContaining({ id: first.id })
			})
		);
		release();
		jest.spyOn(RequestContext, 'currentOrganizationId').mockReturnValue('org-1');
		await finished();
	});

	it('leaves a run nobody drives to the organization that started it, when another one asks for a run', async () => {
		// A connection of no organization: each organization's start runs in its own
		states.connection.mockResolvedValue({ ...CONNECTION, organizationId: null });
		drive.mockImplementationOnce(async () => undefined);
		const stranded = await service.start('connection-1', RANGE);
		await store.query(`UPDATE "operation" SET "createdAt" = datetime('now', '-5 minutes')`);
		jest.spyOn(RequestContext, 'currentOrganizationId').mockReturnValue('org-2');

		const refusal = await service.start('connection-1', RANGE).catch((error) => error);

		expect(refusal).toBeInstanceOf(ConflictException);
		// Driven from here, its steps would refuse this scope and fail it
		expect(drive).toHaveBeenCalledTimes(1);
		jest.spyOn(RequestContext, 'currentOrganizationId').mockReturnValue('org-1');
		expect((await service.get('connection-1', stranded.id)).status).toBe(OperationStatus.PENDING);
	});

	it("keeps the run's waiting for Hubstaff when a step is tried again", async () => {
		hubstaff.importTimeWindow
			.mockImplementationOnce(async ({ token, carried }: any) => {
				token.budget.spend(60_000);
				return { timeLogs: [], carried };
			})
			.mockImplementationOnce(async () => {
				throw new Error('connection reset');
			});

		await service.start('connection-1', RANGE);
		await finished();

		const budgets = hubstaff.accessFor.mock.calls.map(([, , budget]) => budget.limitMs);
		const left = HUBSTAFF_SYNC_WAIT_BUDGET_MS - 60_000;
		// Projects, clients, tasks, time; then time again, activities and screenshots with what is left
		expect(budgets).toEqual([...Array(4).fill(HUBSTAFF_SYNC_WAIT_BUDGET_MS), left, left, left]);
		const [row] = await store.query(`SELECT "state" FROM "operation"`);
		expect(JSON.parse(row.state as string).variables.waitedMs).toBe(60_000);
	});

	it('imports the time a window of seven days at a time, carrying the sessions still going into the next', async () => {
		await service.start('connection-1', RANGE);
		await finished();

		const windows = hubstaff.importTimeWindow.mock.calls.map(([call]: any) => [
			call.window.start,
			call.window.stop,
			call.carried.length,
			call.last
		]);
		// The range's last day, the 15th, is read too
		expect(windows).toEqual([
			['2026-12-01', '2026-12-08', 0, false],
			['2026-12-08', '2026-12-15', 1, false],
			['2026-12-15', '2026-12-16', 2, true]
		]);
		expect(hubstaff.importTimeWindow.mock.calls[0][0]).toEqual(
			expect.objectContaining({
				hubstaffOrganizationId: '123',
				integrationId: 'connection-1',
				organizationId: 'org-1'
			})
		);
	});

	it('tries the time step again from the first window not done, importing no window twice', async () => {
		const imported = hubstaff.importTimeWindow.getMockImplementation()!;
		let failed = false;
		hubstaff.importTimeWindow.mockImplementation(async (call: any) => {
			if (call.window.start === '2026-12-08' && !failed) {
				failed = true;
				throw new Error('connection reset');
			}
			return imported(call);
		});

		const started = await service.start('connection-1', RANGE);
		await finished();

		expect(
			hubstaff.importTimeWindow.mock.calls.map(([call]: any) => [call.window.start, call.carried.length])
		).toEqual([
			['2026-12-01', 0],
			['2026-12-08', 1],
			['2026-12-08', 1],
			['2026-12-15', 2]
		]);
		const run = await service.get('connection-1', started.id);
		expect(run.outcome).toBe(HubstaffRunOutcome.SUCCEEDED);
		expect(run.counts.activity).toBe(3);
	});

	it('answers a start sent again with its key with the run that key started, whatever it became', async () => {
		const first = await service.start('connection-1', RANGE, { idempotencyKey: 'acme-december-week-1' });
		await finished();

		// Long after the route's own record of the answer: the run keeps the key
		const again = await service.start('connection-1', RANGE, { idempotencyKey: ' acme-december-week-1 ' });

		expect(again).toEqual(expect.objectContaining({ id: first.id, outcome: HubstaffRunOutcome.SUCCEEDED }));
		expect(await runIds()).toEqual([first.id]);
		expect(drive).toHaveBeenCalledTimes(1);
		// The same key for another connection starts a run of its own
		const other = await service.start('connection-2', RANGE, { idempotencyKey: 'acme-december-week-1' });
		await finished();
		expect(other.id).not.toBe(first.id);
		expect(submissionKeyOf('connection-1', 'acme-december-week-1')).not.toBe(
			submissionKeyOf('connection-2', 'acme-december-week-1')
		);
		expect(submissionKeyOf('connection-1', '   ')).toBeUndefined();
		expect(submissionKeyOf('connection-1', 'k'.repeat(255))?.length).toBeLessThanOrEqual(255);
	});

	it("answers a keyed start sent again after the connection's settings changed, planning nothing", async () => {
		const hour = 60 * 60 * 1000;
		// A run of changes, asked without days
		state = {
			...state,
			syncMode: HubstaffSyncMode.CHANGES,
			timeWatermark: new Date(Date.now() - 24 * hour),
			lastFullRunAt: new Date(Date.now() - 2 * 24 * hour)
		};
		const asked = { hubstaffOrganizationId: '123' };
		const first = await service.start('connection-1', asked, { idempotencyKey: 'acme-changes-1' });
		await finished();
		// The connection now reads only the days it is given: the same start, planned again, is refused
		state = { ...state, syncMode: HubstaffSyncMode.RANGE };
		await expect(service.start('connection-1', asked)).rejects.toBeInstanceOf(BadRequestException);

		const again = await service.start('connection-1', asked, { idempotencyKey: 'acme-changes-1' });

		expect(again.id).toBe(first.id);
		expect(await runIds()).toEqual([first.id]);
	});

	it('drives the run a keyed start left undriven when the key is sent again', async () => {
		drive.mockImplementationOnce(async () => undefined);
		const stranded = await service.start('connection-1', RANGE, { idempotencyKey: 'acme-december-week-2' });
		await store.query(`UPDATE "operation" SET "createdAt" = datetime('now', '-5 minutes')`);

		const again = await service.start('connection-1', RANGE, { idempotencyKey: 'acme-december-week-2' });
		await finished();

		expect(again.id).toBe(stranded.id);
		expect(drive).toHaveBeenCalledTimes(2);
		expect(drive).toHaveBeenLastCalledWith(stranded.id);
		expect((await service.get('connection-1', stranded.id)).outcome).toBe(HubstaffRunOutcome.SUCCEEDED);
	});

	it('answers 409 HUBSTAFF_SYNC_IN_PROGRESS with the live run while the connection has one', async () => {
		let release: () => void = () => undefined;
		hubstaff.importProjects.mockImplementationOnce(() => new Promise((resolve) => (release = () => resolve([]))));
		const first = await service.start('connection-1', RANGE);
		await until(() => hubstaff.importProjects.mock.calls.length > 0);

		const refusal = await service.start('connection-1', RANGE).catch((error) => error);

		expect(refusal).toBeInstanceOf(ConflictException);
		expect(refusal.getResponse()).toEqual(
			expect.objectContaining({
				code: HubstaffErrorCode.SYNC_IN_PROGRESS,
				run: expect.objectContaining({ id: first.id })
			})
		);
		// Another connection runs meanwhile (to its end before the first goes on: the test database has one connection)
		await expect(service.start('connection-2', RANGE)).resolves.toEqual(
			expect.objectContaining({ integrationId: 'connection-2' })
		);
		await finished();
		release();
		await drive.mock.results[0].value;
		expect((await service.get('connection-1', first.id)).outcome).toBe(HubstaffRunOutcome.SUCCEEDED);
	});

	it('keeps how a run Hubstaff refused ended, though sync runs were turned off after', async () => {
		hubstaff.importTasks.mockImplementationOnce(async () => {
			features.isFeatureEnabledIn.mockResolvedValue(false);
			throw new HttpException(
				{ code: HubstaffErrorCode.AUTHORIZATION_EXPIRED, message: 'refused' },
				HttpStatus.UNAUTHORIZED
			);
		});

		const started = await service.start('connection-1', RANGE);
		await finished();

		const run = await service.get('connection-1', started.id);
		expect(run).toEqual(
			expect.objectContaining({
				status: OperationStatus.COMPLETED,
				outcome: HubstaffRunOutcome.AUTHORIZATION_EXPIRED
			})
		);
		expect(states.recordAuthorization).toHaveBeenCalledWith(
			expect.objectContaining({ id: 'connection-1' }),
			HubstaffAuthorizationState.EXPIRED
		);
		expect(syncs.recordSyncCompleted).not.toHaveBeenCalled();
	});

	it('tells no failure when sync runs are turned off once its last step checked them', async () => {
		// On for the last step's check, off at any check after it
		hubstaff.importScreenshots.mockImplementationOnce(async () => {
			features.isFeatureEnabledIn.mockResolvedValueOnce(true).mockResolvedValue(false);
			return [];
		});

		const started = await service.start('connection-1', RANGE);
		await finished();

		expect((await service.get('connection-1', started.id)).outcome).toBe(HubstaffRunOutcome.SUCCEEDED);
		expect(events.runEnded).toHaveBeenCalledTimes(1);
		expect(events.runEnded.mock.calls[0][3]).toEqual(
			expect.objectContaining({ outcome: HubstaffRunOutcome.SUCCEEDED })
		);
	});

	it('stamps nothing when sync runs were turned off before its last step', async () => {
		hubstaff.importScreenshots.mockImplementationOnce(async () => {
			features.isFeatureEnabledIn.mockResolvedValue(false);
			return [];
		});

		const started = await service.start('connection-1', RANGE);
		await finished();

		expect((await service.get('connection-1', started.id)).outcome).toBe(HubstaffRunOutcome.FAILED);
		expect(states.recordAuthorization).not.toHaveBeenCalled();
		expect(syncs.recordSyncCompleted).not.toHaveBeenCalled();
	});

	it.each([
		[HubstaffErrorCode.AUTHORIZATION_EXPIRED, HubstaffRunOutcome.AUTHORIZATION_EXPIRED, HttpStatus.UNAUTHORIZED],
		[HubstaffErrorCode.RATE_LIMITED, HubstaffRunOutcome.RATE_LIMITED, HttpStatus.TOO_MANY_REQUESTS]
	])(
		'ends a run Hubstaff refuses (%s) early, keeping what it imported, and says why',
		async (code, outcome, status) => {
			hubstaff.importTasks.mockRejectedValueOnce(new HttpException({ code, message: 'refused' }, status));

			const started = await service.start('connection-1', RANGE);
			await finished();

			const run = await service.get('connection-1', started.id);
			expect(run).toEqual(
				expect.objectContaining({
					status: OperationStatus.COMPLETED,
					outcome,
					counts: { project: 2, client: 1 }
				})
			);
			expect(hubstaff.importTasks).toHaveBeenCalledTimes(1);
			expect(hubstaff.importTimeWindow).not.toHaveBeenCalled();
			expect(hubstaff.importScreenshots).not.toHaveBeenCalled();
			expect(syncs.recordSyncCompleted).not.toHaveBeenCalled();
			// A run that ends early records no end: the next run reads its days again
			expect(states.recordRunEnd).not.toHaveBeenCalled();
			if (outcome === HubstaffRunOutcome.AUTHORIZATION_EXPIRED) {
				expect(states.recordAuthorization).toHaveBeenCalledWith(
					expect.objectContaining({ id: 'connection-1' }),
					HubstaffAuthorizationState.EXPIRED
				);
			} else {
				expect(states.recordAuthorization).not.toHaveBeenCalled();
			}
			// The end is told, and an authorization Hubstaff accepted until this run as expired
			expect(events.runEnded).toHaveBeenCalledTimes(1);
			expect(events.runEnded.mock.calls[0][3]).toEqual({
				outcome,
				authorizationExpired: outcome === HubstaffRunOutcome.AUTHORIZATION_EXPIRED
			});
		}
	);

	it('tells no expiry again for a connection whose authorization had expired already', async () => {
		state = { ...state, authorizationState: HubstaffAuthorizationState.EXPIRED };
		hubstaff.importTasks.mockRejectedValueOnce(
			new HttpException(
				{ code: HubstaffErrorCode.AUTHORIZATION_EXPIRED, message: 'refused' },
				HttpStatus.UNAUTHORIZED
			)
		);

		await service.start('connection-1', RANGE);
		await finished();

		expect(events.runEnded.mock.calls[0][3]).toEqual({
			outcome: HubstaffRunOutcome.AUTHORIZATION_EXPIRED,
			authorizationExpired: false
		});
	});

	it("tells a connection's expiry when the last step is tried again after its facts failed", async () => {
		// The state the fake keeps: what a run marks is what the next attempt reads
		states.recordAuthorization.mockImplementation(async (_, authorizationState) => {
			state = { ...state, authorizationState };
		});
		state = { ...state, authorizationState: HubstaffAuthorizationState.OK };
		events.runEnded.mockRejectedValueOnce(new Error('connection lost'));
		hubstaff.importTasks.mockRejectedValueOnce(
			new HttpException(
				{ code: HubstaffErrorCode.AUTHORIZATION_EXPIRED, message: 'refused' },
				HttpStatus.UNAUTHORIZED
			)
		);

		await service.start('connection-1', RANGE);
		await finished();

		expect(events.runEnded.mock.calls.map(([, , , ending]) => ending.authorizationExpired)).toEqual([true, true]);
		expect(state.authorizationState).toBe(HubstaffAuthorizationState.EXPIRED);
		// Marked once, after the facts that tell it were written
		expect(states.recordAuthorization).toHaveBeenCalledTimes(1);
		expect(states.recordAuthorization.mock.invocationCallOrder[0]).toBeGreaterThan(
			events.runEnded.mock.invocationCallOrder[1]
		);
	});

	it('marks no expiry on a retry whose end tells none, the connection reauthorized meanwhile', async () => {
		states.recordAuthorization.mockImplementation(async (_, authorizationState) => {
			state = { ...state, authorizationState };
		});
		// Expired already when the run ended; reauthorized before the attempt tried again
		state = { ...state, authorizationState: HubstaffAuthorizationState.EXPIRED };
		events.runEnded.mockImplementationOnce(async () => {
			state = { ...state, authorizationState: HubstaffAuthorizationState.OK };
			throw new Error('connection lost');
		});
		hubstaff.importTasks.mockRejectedValueOnce(
			new HttpException(
				{ code: HubstaffErrorCode.AUTHORIZATION_EXPIRED, message: 'refused' },
				HttpStatus.UNAUTHORIZED
			)
		);

		await service.start('connection-1', RANGE);
		await finished();

		expect(states.recordAuthorization).not.toHaveBeenCalled();
		expect(state.authorizationState).toBe(HubstaffAuthorizationState.OK);
	});

	it('tells the end the first attempt decided, though the authorization changed before a retry', async () => {
		// Expired already when the run ended: its end tells no expiry. Reauthorized before the attempt tried again
		state = { ...state, authorizationState: HubstaffAuthorizationState.EXPIRED };
		events.runEnded.mockImplementationOnce(async () => {
			state = { ...state, authorizationState: HubstaffAuthorizationState.OK };
			throw new Error('connection lost');
		});
		hubstaff.importTasks.mockRejectedValueOnce(
			new HttpException(
				{ code: HubstaffErrorCode.AUTHORIZATION_EXPIRED, message: 'refused' },
				HttpStatus.UNAUTHORIZED
			)
		);

		await service.start('connection-1', RANGE);
		await finished();

		// The same facts asked for, under the same end: the ones the first attempt wrote are found, none is added
		expect(events.runEnded.mock.calls.map(([, , , ending]) => ending.authorizationExpired)).toEqual([false, false]);
	});

	it.each([
		[{ linkClientsByName: false }, HubstaffClientLinking.CREATE],
		[{ linkClientsByName: true, linkClientsConfirmedAt: null }, HubstaffClientLinking.HOLD],
		[
			{ linkClientsByName: true, linkClientsConfirmedAt: new Date('2026-12-01T00:00:00Z') },
			HubstaffClientLinking.BY_NAME
		]
	])("treats new Hubstaff clients as the connection's options %j say: %s", async (options, linking) => {
		Object.assign(state, options);

		await service.start('connection-1', RANGE);
		await finished();

		expect(hubstaff.importClients).toHaveBeenCalledWith('123', 'connection-1', 'org-1', expect.anything(), linking);
	});

	it("tells a connection's expiry once when its mark failed and the last step was tried again", async () => {
		states.recordAuthorization.mockRejectedValueOnce(new Error('connection lost'));
		hubstaff.importTasks.mockRejectedValueOnce(
			new HttpException(
				{ code: HubstaffErrorCode.AUTHORIZATION_EXPIRED, message: 'refused' },
				HttpStatus.UNAUTHORIZED
			)
		);

		await service.start('connection-1', RANGE);
		await finished();

		expect(events.runEnded).toHaveBeenCalledTimes(1);
		expect(states.recordAuthorization).toHaveBeenCalledTimes(2);
		expect(states.recordAuthorization).toHaveBeenLastCalledWith(
			expect.objectContaining({ id: 'connection-1' }),
			HubstaffAuthorizationState.EXPIRED
		);
	});

	it('tries a failed step again, counting what it imported once', async () => {
		hubstaff.importClients.mockRejectedValueOnce(new Error('connection reset'));

		const started = await service.start('connection-1', RANGE);
		await finished();

		expect(hubstaff.importClients).toHaveBeenCalledTimes(2);
		const run = await service.get('connection-1', started.id);
		expect(run.outcome).toBe(HubstaffRunOutcome.SUCCEEDED);
		expect(run.counts.client).toBe(1);
		// A failure tried again is no failure of the run
		expect(events.runEnded.mock.calls.map(([, , , ending]) => ending.outcome)).toEqual([
			HubstaffRunOutcome.SUCCEEDED
		]);
	});

	it('fails a run whose step fails three times, and says where it stopped', async () => {
		hubstaff.importClients.mockRejectedValue(new Error('connection reset'));

		const started = await service.start('connection-1', RANGE);
		await finished();

		expect(hubstaff.importClients).toHaveBeenCalledTimes(HUBSTAFF_SYNC_STEP_RETRY.maxAttempts);
		const run = await service.get('connection-1', started.id);
		expect(run).toEqual(
			expect.objectContaining({
				outcome: HubstaffRunOutcome.FAILED,
				step: HubstaffSyncStep.CLIENTS,
				counts: { project: 2 }
			})
		);
		expect(syncs.recordSyncCompleted).not.toHaveBeenCalled();
		// A run that ends early records no end: the next run reads its days again
		expect(states.recordRunEnd).not.toHaveBeenCalled();
		// Its failure is told once, by its last attempt, with the progress the step had kept
		expect(events.runEnded).toHaveBeenCalledTimes(1);
		expect(events.runEnded).toHaveBeenCalledWith(
			expect.objectContaining({ integrationId: 'connection-1' }),
			expect.objectContaining({ operationId: started.id, attempt: HUBSTAFF_SYNC_STEP_RETRY.maxAttempts }),
			expect.objectContaining({ counts: { project: 2 } }),
			{ outcome: HubstaffRunOutcome.FAILED, errorCode: 'HUBSTAFF_SYNC_STEP_FAILED' }
		);
	});

	it("fails a run whose last step fails three times, and tells the failure with the error's code", async () => {
		syncs.recordSyncCompleted.mockRejectedValue(
			new ConflictException({ code: 'INTEGRATION_GONE', message: 'removed' })
		);

		const started = await service.start('connection-1', RANGE);
		await finished();

		expect((await service.get('connection-1', started.id)).outcome).toBe(HubstaffRunOutcome.FAILED);
		expect(events.runEnded.mock.calls.map(([, , , ending]) => ending)).toEqual([
			{ outcome: HubstaffRunOutcome.FAILED, errorCode: 'INTEGRATION_GONE' }
		]);
	});

	it('fails a run at once on a Hubstaff list too long to read whole: its days read the same list again', async () => {
		hubstaff.importClients.mockRejectedValue(new HubstaffListTooLongException('organizations/123/clients', 1000));

		const started = await service.start('connection-1', RANGE);
		await finished();

		expect(hubstaff.importClients).toHaveBeenCalledTimes(1);
		const run = await service.get('connection-1', started.id);
		expect(run).toEqual(
			expect.objectContaining({ outcome: HubstaffRunOutcome.FAILED, step: HubstaffSyncStep.CLIENTS })
		);
		expect(syncs.recordSyncCompleted).not.toHaveBeenCalled();
	});

	it('lists the records a step left when it failed for the last time', async () => {
		hubstaff.importTimeWindow.mockImplementation(async () => {
			hubstaff.leave({ entity: 'TimeLog', sourceId: '1', reason: 'locked', recordIds: ['log-1'] });
			throw new Error('connection reset');
		});

		const started = await service.start('connection-1', RANGE);
		await finished();

		const run = await service.get('connection-1', started.id);
		expect(run.outcome).toBe(HubstaffRunOutcome.FAILED);
		// Once: the attempts tried again found it again, the last one keeps it
		expect(run.issues).toEqual([{ entity: 'TimeLog', sourceId: '1', reason: 'locked', recordIds: ['log-1'] }]);
		expect(run.issuesNotListed).toBe(0);
	});

	it('does not try again a step whose failure is not to be tried again, keeping what it left', async () => {
		hubstaff.importTasks.mockImplementationOnce(async () => {
			hubstaff.leave({ entity: 'Task', sourceId: '7', reason: 'locked' });
			// A record its import stored may have no map
			throw Object.assign(new Error('Connection terminated'), { retryable: false });
		});

		const started = await service.start('connection-1', RANGE);
		await finished();

		expect(hubstaff.importTasks).toHaveBeenCalledTimes(1);
		const run = await service.get('connection-1', started.id);
		expect(run).toEqual(
			expect.objectContaining({
				outcome: HubstaffRunOutcome.FAILED,
				step: HubstaffSyncStep.TASKS,
				counts: { project: 2, client: 1 },
				issues: [{ entity: 'Task', sourceId: '7', reason: 'locked' }]
			})
		);
		expect(syncs.recordSyncCompleted).not.toHaveBeenCalled();
	});

	it('stops a cancelled run between windows of time, keeping what it imported', async () => {
		hubstaff.importTimeWindow.mockImplementationOnce(async () => {
			const [id] = await runIds();
			await service.cancel('connection-1', id);
			// A window takes longer than the runtime keeps its last answer on cancellation
			const now = Date.now;
			jest.spyOn(Date, 'now').mockImplementation(() => now() + OperationService.CANCEL_CHECK_INTERVAL_MS);
			return { timeLogs: [{ id: 'log' }], carried: [] };
		});

		const started = await service.start('connection-1', RANGE);
		await finished();

		expect(hubstaff.importTimeWindow).toHaveBeenCalledTimes(1);
		expect(hubstaff.importActivities).not.toHaveBeenCalled();
		const run = await service.get('connection-1', started.id);
		// Stopped while it ran, it has nothing to undo
		expect(run).toEqual(
			expect.objectContaining({ status: OperationStatus.COMPENSATED, outcome: HubstaffRunOutcome.CANCELLED })
		);
		expect(syncs.recordSyncCompleted).not.toHaveBeenCalled();
		// A run that ends early records no end: the next run reads its days again
		expect(states.recordRunEnd).not.toHaveBeenCalled();
		expect(run.counts.activity).toBe(1);
		await expect(service.cancel('connection-1', started.id)).rejects.toBeInstanceOf(ConflictException);
		// A cancelled run is no failure: nothing is told
		expect(events.runEnded).not.toHaveBeenCalled();
	});

	it('lists the first records a run left, and counts the others', async () => {
		hubstaff.importTimeWindow.mockImplementationOnce(async () => {
			for (let n = 0; n <= HUBSTAFF_RUN_ISSUE_LIMIT; n++) {
				hubstaff.leave({ entity: 'TimeLog', sourceId: String(n), reason: 'locked', recordIds: [`log-${n}`] });
			}
			return { timeLogs: [], carried: [] };
		});

		const started = await service.start('connection-1', RANGE);
		await finished();

		const run = await service.get('connection-1', started.id);
		expect(run.issues).toHaveLength(HUBSTAFF_RUN_ISSUE_LIMIT);
		expect(run.issues[0]).toEqual({ entity: 'TimeLog', sourceId: '0', reason: 'locked', recordIds: ['log-0'] });
		expect(run.issuesNotListed).toBe(1);
	});

	it('counts the records a failed attempt left once, listed or not, when the step is tried again', async () => {
		const leaveAll = () => {
			for (let n = 0; n < HUBSTAFF_RUN_ISSUE_LIMIT + 5; n++) {
				hubstaff.leave({ entity: 'TimeLog', sourceId: String(n), reason: 'locked', recordIds: [`log-${n}`] });
			}
		};
		hubstaff.importTimeWindow
			.mockImplementationOnce(async () => {
				leaveAll();
				throw new Error('connection reset');
			})
			.mockImplementationOnce(async () => {
				leaveAll();
				return { timeLogs: [], carried: [] };
			});

		const started = await service.start('connection-1', RANGE);
		await finished();

		const run = await service.get('connection-1', started.id);
		expect(run.issues).toHaveLength(HUBSTAFF_RUN_ISSUE_LIMIT);
		expect(run.issuesNotListed).toBe(5);
	});

	it("gives each step what is left of the run's two hours of waiting for Hubstaff", async () => {
		hubstaff.importProjects.mockImplementationOnce(async (...args: unknown[]) => {
			(args[3] as { budget: HubstaffWaitBudget }).budget.spend(90_000);
			return [];
		});

		await service.start('connection-1', RANGE);
		await finished();

		const budgets = hubstaff.accessFor.mock.calls.map(([, , budget]) => budget.limitMs);
		expect(budgets[0]).toBe(HUBSTAFF_SYNC_WAIT_BUDGET_MS);
		expect(budgets[1]).toBe(HUBSTAFF_SYNC_WAIT_BUDGET_MS - 90_000);
	});

	it("imports only what the connection's entity settings sync", async () => {
		hubstaff.syncedEntitiesOf.mockResolvedValueOnce({
			projects: true,
			tasks: false,
			activities: false,
			screenshots: false,
			clients: false
		});

		const started = await service.start('connection-1', RANGE);
		await finished();

		expect(hubstaff.importClients).not.toHaveBeenCalled();
		expect(hubstaff.importTasks).not.toHaveBeenCalled();
		expect(hubstaff.importTimeWindow).not.toHaveBeenCalled();
		expect(hubstaff.importScreenshots).not.toHaveBeenCalled();
		expect((await service.get('connection-1', started.id)).counts).toEqual({ project: 2 });
		// No time was read: the days it covered are read again once time is synced
		expect(syncs.recordSyncCompleted).toHaveBeenCalledTimes(1);
		expect(states.recordRunEnd).not.toHaveBeenCalled();
	});

	it('moves no progress for a run that synced no projects, so read no time', async () => {
		hubstaff.syncedEntitiesOf.mockResolvedValueOnce({
			projects: false,
			tasks: true,
			activities: true,
			screenshots: true,
			clients: true
		});

		const started = await service.start('connection-1', RANGE);
		await finished();

		expect((await service.get('connection-1', started.id)).outcome).toBe(HubstaffRunOutcome.SUCCEEDED);
		expect(hubstaff.importTimeWindow).not.toHaveBeenCalled();
		expect(states.recordRunEnd).not.toHaveBeenCalled();
	});

	it("lists a connection's runs only, and refuses a cursor it did not answer", async () => {
		await service.start('connection-1', RANGE);
		await finished();
		await service.start('connection-2', RANGE);
		await finished();
		await service.start('connection-1', RANGE);
		await finished();

		const page = await service.list('connection-1');

		expect(page.items).toHaveLength(2);
		expect(page.items.every((run) => run.integrationId === 'connection-1')).toBe(true);
		expect(page.nextCursor).toBeUndefined();
		await expect(service.list('connection-1', 'not-a-cursor')).rejects.toBeInstanceOf(BadRequestException);
		await expect(service.list('connection-1', '2026-12-20T10:00:00.000Z')).rejects.toBeInstanceOf(
			BadRequestException
		);
	});

	it('pages runs started in the same instant by id, listing each once', async () => {
		const ids: string[] = [];
		for (let n = 0; n < HUBSTAFF_RUNS_PAGE_SIZE + 2; n++) {
			ids.push((await service.start('connection-1', RANGE)).id);
			await finished();
		}
		await store.query(`UPDATE "operation" SET "createdAt" = '2026-12-20 10:00:00.000'`);

		const first = await service.list('connection-1');
		const second = await service.list('connection-1', first.nextCursor);

		expect(first.items).toHaveLength(HUBSTAFF_RUNS_PAGE_SIZE);
		expect(second.items).toHaveLength(2);
		expect(second.nextCursor).toBeUndefined();
		const listed = [...first.items, ...second.items].map(({ id }) => id);
		expect(new Set(listed).size).toBe(ids.length);
		expect(listed).toEqual([...ids].sort().reverse());
	});

	it('finds no run of another connection, and no connection of another tenant', async () => {
		const started = await service.start('connection-1', RANGE);
		await finished();

		await expect(service.get('connection-2', started.id)).rejects.toBeInstanceOf(NotFoundException);
		await expect(service.cancel('connection-2', started.id)).rejects.toBeInstanceOf(NotFoundException);
		await expect(service.get('connection-9', started.id)).rejects.toBeInstanceOf(NotFoundException);
		await expect(service.start('connection-9', RANGE)).rejects.toBeInstanceOf(NotFoundException);
	});

	it("starts nothing from another organization than the connection's, whose steps would refuse to run", async () => {
		jest.spyOn(RequestContext, 'currentOrganizationId').mockReturnValue('org-2');

		await expect(service.start('connection-1', RANGE)).rejects.toThrow(/HUBSTAFF_SYNC_SCOPE_MISMATCH/);
		expect(await runIds()).toEqual([]);
	});

	describe('changes since the last run', () => {
		const HOUR = 60 * 60 * 1000;
		const dayOf = (at: number) => new Date(at).toISOString().slice(0, 10);
		const tasksOf = () =>
			hubstaff.importTasks.mock.calls.map(([projects]) =>
				(projects as Array<{ sourceId: string }>).map(({ sourceId }) => sourceId)
			);

		beforeEach(() => {
			state = {
				syncMode: HubstaffSyncMode.CHANGES,
				updateMarginHours: 48,
				fullRunEveryDays: 7,
				timeWatermark: new Date(Date.now() - 24 * HOUR),
				lastFullRunAt: new Date(Date.now() - 2 * 24 * HOUR)
			};
		});

		it('reads from the end of the last run less the margin, and the tasks of new and worked-on projects', async () => {
			const before = Date.now();
			const started = await service.start('connection-1', { hubstaffOrganizationId: '123' });
			await finished();
			const after = Date.now();

			// From the end of the last run less the margin, up to the day the run was planned: the day of one of the
			// reads around it, the later one when the run started across midnight (UTC)
			const firstDay = dayOf((state.timeWatermark as Date).getTime() - 48 * HOUR);
			expect([dayOf(before), dayOf(after)]).toContain(started.end);
			expect(started).toEqual(expect.objectContaining({ start: firstDay, full: false }));
			// The new project's tasks in the tasks step, then those of the project worked on, once
			expect(tasksOf()).toEqual([['12'], ['11']]);
			// New: first imported since the first day read (before the progress ends, a day ago)
			expect(hubstaff.mappedSourceIds).toHaveBeenCalledWith(
				'connection-1',
				'org-1',
				'Project',
				new Date(`${firstDay}T00:00:00Z`)
			);
			expect((await service.get('connection-1', started.id)).counts.task).toBe(6);
			const [, end] = states.recordRunEnd.mock.calls[0];
			expect(end.fullRunAt).toBeUndefined();
			expect(end.watermark.getTime()).toBeGreaterThanOrEqual(before);
			expect(end.watermark.getTime()).toBeLessThanOrEqual(after);
		});

		it('imports the tasks of a project worked on once, when the window that read them is tried again', async () => {
			hubstaff.importTimeWindow.mockImplementationOnce(
				async (read: { carried: unknown[]; beforeSync?: (ids: string[]) => Promise<void> }) => {
					await read.beforeSync?.(['11']);
					throw new Error('connection reset');
				}
			);

			const started = await service.start('connection-1', { hubstaffOrganizationId: '123' });
			await finished();

			// Project 11's tasks were kept before the window failed: the attempt tried again does not read them again
			expect(tasksOf()).toEqual([['12'], ['11']]);
			const run = await service.get('connection-1', started.id);
			expect(run.outcome).toBe(HubstaffRunOutcome.SUCCEEDED);
			expect(run.counts.task).toBe(6);
		});

		it('runs full once the last full run is as old as the interval, and records it', async () => {
			state.lastFullRunAt = new Date(Date.now() - 8 * 24 * HOUR);

			const started = await service.start('connection-1', { hubstaffOrganizationId: '123' });
			await finished();

			expect(started.full).toBe(true);
			expect(hubstaff.mappedSourceIds).not.toHaveBeenCalled();
			expect(tasksOf()).toEqual([['11', '12']]);
			const [, end] = states.recordRunEnd.mock.calls[0];
			expect(end.fullRunAt).toEqual(end.watermark);
		});

		it('counts a full run that left time to import again as full from its first day only', async () => {
			state.lastFullRunAt = new Date(Date.now() - 8 * 24 * HOUR);
			hubstaff.importTimeWindow.mockImplementationOnce(
				async (read: { carried: unknown[]; beforeSync?: (ids: string[]) => Promise<void> }) => {
					await read.beforeSync?.(['11']);
					hubstaff.leave({
						entity: 'TimeLog',
						sourceId: '1',
						reason: HubstaffSessionIssue.SLOTS_NOT_SAVED,
						recordIds: ['log-1']
					});
					return { timeLogs: [], carried: read.carried };
				}
			);

			const started = await service.start('connection-1', { hubstaffOrganizationId: '123' });
			await finished();

			expect(started.full).toBe(true);
			expect((await service.get('connection-1', started.id)).outcome).toBe(HubstaffRunOutcome.SUCCEEDED);
			// The next full run reads this run's days again, while the progress moves on
			const [, end] = states.recordRunEnd.mock.calls[0];
			expect(end.fullRunAt).toEqual(new Date(`${started.start}T00:00:00Z`));
			expect(end.watermark.getTime()).toBeGreaterThan(end.fullRunAt.getTime());
		});

		it("reads every project's tasks for a connection that imports no time, whose worked-on projects are unknown", async () => {
			hubstaff.syncedEntitiesOf.mockResolvedValueOnce({
				projects: true,
				tasks: true,
				activities: false,
				screenshots: false,
				clients: false
			});

			const started = await service.start('connection-1', { hubstaffOrganizationId: '123' });
			await finished();

			expect(started.full).toBe(false);
			expect(tasksOf()).toEqual([['11', '12']]);
		});

		it('runs full when asked to', async () => {
			const started = await service.start('connection-1', { hubstaffOrganizationId: '123', full: true });
			await finished();

			expect(started.full).toBe(true);
			expect(tasksOf()).toEqual([['11', '12']]);
		});

		it('continues no progress of a connection of no organization, open to any organization', async () => {
			states.connection.mockResolvedValue({ ...CONNECTION, organizationId: null });

			// Another organization's run left the progress: this one needs its own days
			const refusal = await service.start('connection-1', { hubstaffOrganizationId: '123' }).catch((e) => e);
			expect(refusal).toBeInstanceOf(BadRequestException);
			expect(await runIds()).toEqual([]);

			const started = await service.start('connection-1', RANGE);
			await finished();

			// Its days, read in full, and no progress recorded for the next run of any organization to continue
			expect(started).toEqual(expect.objectContaining({ start: RANGE.start, end: RANGE.end, full: true }));
			expect(tasksOf()).toEqual([['11', '12']]);
			expect(states.recordRunEnd).not.toHaveBeenCalled();
		});

		it('needs the days of the first run of a connection', async () => {
			state = { ...state, timeWatermark: null, lastFullRunAt: null };

			await expect(service.start('connection-1', { hubstaffOrganizationId: '123' })).rejects.toBeInstanceOf(
				BadRequestException
			);
			expect(await runIds()).toEqual([]);
			const started = await service.start('connection-1', RANGE);
			await finished();
			expect(started).toEqual(expect.objectContaining({ start: RANGE.start, end: RANGE.end, full: true }));
		});
	});

	it('needs the days of a run of a connection that imports everything in a range', async () => {
		await expect(service.start('connection-1', { hubstaffOrganizationId: '123' })).rejects.toBeInstanceOf(
			BadRequestException
		);
		expect(await runIds()).toEqual([]);
	});

	it('starts nothing for a range or a Hubstaff organization out of bounds', async () => {
		await expect(service.start('connection-1', { ...RANGE, end: '2026-11-01' })).rejects.toBeInstanceOf(
			BadRequestException
		);
		expect(states.connection).not.toHaveBeenCalled();
		expect(await runIds()).toEqual([]);
	});
});

describe('Hubstaff sync runs: what is checked', () => {
	afterEach(() => jest.restoreAllMocks());

	it('takes a range of whole days, of an ISO date or a day, of at most 92 days', () => {
		expect(
			checkedRunInput({ hubstaffOrganizationId: ' 42 ', start: '2026-01-01T10:00:00Z', end: '2026-01-31' })
		).toEqual({
			hubstaffOrganizationId: '42',
			start: '2026-01-01',
			end: '2026-01-31'
		});
		expect(checkedRunInput({ hubstaffOrganizationId: '42', start: '2026-01-01', end: '2026-04-02' }).end).toBe(
			'2026-04-02'
		);
		for (const input of [
			{ hubstaffOrganizationId: 'org', start: '2026-01-01', end: '2026-01-02' },
			{ hubstaffOrganizationId: '42', start: 'not-a-day', end: '2026-03-01' },
			{ hubstaffOrganizationId: '42', start: '2026-01-02', end: '2026-01-01' },
			{ hubstaffOrganizationId: '42', start: '2026-01-01', end: '2026-04-03' },
			{ hubstaffOrganizationId: '42', start: undefined, end: '2026-01-01' },
			// Days the calendar does not have, and text after a day
			{ hubstaffOrganizationId: '42', start: '2026-02-31', end: '2026-03-01' },
			{ hubstaffOrganizationId: '42', start: '2026-02-01', end: '2026-02-29' },
			{ hubstaffOrganizationId: '42', start: '2026-02-01junk', end: '2026-02-02' },
			{ hubstaffOrganizationId: '42', start: '2026-02-01T10:00:00Zjunk', end: '2026-02-02' },
			// Times and offsets out of range
			{ hubstaffOrganizationId: '42', start: '2026-12-01T99:99:99+99:99', end: '2026-12-02' },
			{ hubstaffOrganizationId: '42', start: '2026-12-01T24:00', end: '2026-12-02' }
		]) {
			expect(() => checkedRunInput(input as never)).toThrow(BadRequestException);
		}
		expect(checkedRunInput({ hubstaffOrganizationId: '42', start: '2028-02-29', end: '2028-03-01' }).start).toBe(
			'2028-02-29'
		);
		expect(
			checkedRunInput({ hubstaffOrganizationId: '42', start: '2026-12-01T23:59:59.5+05:30', end: '2026-12-02' })
				.start
		).toBe('2026-12-01');
		// No days: the run plans them; days go together, and full is true or false
		expect(checkedRunInput({ hubstaffOrganizationId: '42', full: true })).toEqual({
			hubstaffOrganizationId: '42',
			full: true
		});
		for (const input of [
			{ hubstaffOrganizationId: '42', start: '2026-01-01' },
			{ hubstaffOrganizationId: '42', end: '2026-01-01' },
			{ hubstaffOrganizationId: '42', full: 'yes' }
		]) {
			expect(() => checkedRunInput(input as never)).toThrow(BadRequestException);
		}
	});

	it("takes a day as the start of that day in the server's time zone", () => {
		const day = localDayOf('2026-12-01');

		expect([day.getFullYear(), day.getMonth(), day.getDate(), day.getHours()]).toEqual([2026, 11, 1, 0]);
	});

	it('finds a live run nobody drives: its lease lapsed, or none a minute after its start', () => {
		const now = Date.parse('2026-12-20T12:00:00Z');
		const run = (values: Record<string, unknown>) =>
			({ status: OperationStatus.RUNNING, createdAt: new Date(now - 10 * 60_000), ...values }) as never;

		expect(isStranded(run({ leaseExpiresAt: new Date(now - 1) }), now)).toBe(true);
		expect(isStranded(run({ leaseExpiresAt: new Date(now + 60_000) }), now)).toBe(false);
		expect(isStranded(run({ status: OperationStatus.PENDING, leaseExpiresAt: null }), now)).toBe(true);
		expect(
			isStranded(
				run({ status: OperationStatus.PENDING, leaseExpiresAt: null, createdAt: new Date(now - 1_000) }),
				now
			)
		).toBe(false);
		expect(isStranded(run({ status: OperationStatus.COMPLETED, leaseExpiresAt: new Date(now - 1) }), now)).toBe(
			false
		);
	});

	it('says how a run ended from its status and what its steps recorded', () => {
		expect(outcomeOf(OperationStatus.COMPLETED, {})).toBe(HubstaffRunOutcome.SUCCEEDED);
		expect(outcomeOf(OperationStatus.COMPLETED, { outcome: HubstaffRunOutcome.RATE_LIMITED })).toBe(
			HubstaffRunOutcome.RATE_LIMITED
		);
		expect(outcomeOf(OperationStatus.CANCELED, {})).toBe(HubstaffRunOutcome.CANCELLED);
		expect(outcomeOf(OperationStatus.FAILED, {})).toBe(HubstaffRunOutcome.FAILED);
		expect(outcomeOf(OperationStatus.COMPENSATED, {})).toBe(HubstaffRunOutcome.FAILED);
		expect(outcomeOf(OperationStatus.COMPENSATED, {}, true)).toBe(HubstaffRunOutcome.CANCELLED);
		// A failure kept before the cancel was asked is the run's end
		expect(outcomeOf(OperationStatus.COMPENSATED, { failureTold: true }, true)).toBe(HubstaffRunOutcome.FAILED);
		// One whose sync was stamped, or whose end facts were written, ended as they tell
		expect(outcomeOf(OperationStatus.COMPENSATED, { outcome: HubstaffRunOutcome.SUCCEEDED }, true)).toBe(
			HubstaffRunOutcome.SUCCEEDED
		);
		expect(
			outcomeOf(OperationStatus.COMPENSATED, { outcome: HubstaffRunOutcome.AUTHORIZATION_EXPIRED, endTold: true })
		).toBe(HubstaffRunOutcome.AUTHORIZATION_EXPIRED);
		expect(outcomeOf(OperationStatus.COMPENSATED, { outcome: HubstaffRunOutcome.AUTHORIZATION_EXPIRED })).toBe(
			HubstaffRunOutcome.FAILED
		);
		expect(outcomeOf(OperationStatus.FAILED, {}, true)).toBe(HubstaffRunOutcome.FAILED);
	});

	it('runs a step only in the tenant and organization the run was started for, refusing any other once', () => {
		const input = { tenantId: 'tenant-1', organizationId: 'org-1' } as never;
		const tenant = jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue('tenant-1');
		const organization = jest.spyOn(RequestContext, 'currentOrganizationId').mockReturnValue(undefined as never);
		const refusal = (): unknown => {
			try {
				scopeOf(input);
				return undefined;
			} catch (error) {
				return error;
			}
		};
		// Every attempt of a drive runs in the same scope: the step is not tried again
		const refused = { code: 'HUBSTAFF_SYNC_SCOPE_MISMATCH', retryable: false };

		expect(refusal()).toBeUndefined();
		organization.mockReturnValue('org-2');
		expect(refusal()).toBeInstanceOf(ConflictException);
		expect(refusal()).toMatchObject(refused);
		organization.mockReturnValue('org-1');
		tenant.mockReturnValue('tenant-2');
		expect(refusal()).toBeInstanceOf(ConflictException);
		expect(refusal()).toMatchObject(refused);
	});

	it('declares one step per kind of record, each tried three times, and no undo', () => {
		const definition = hubstaffSyncRunDefinition(
			Object.fromEntries(Object.values(HubstaffSyncStep).map((name) => [name, async () => undefined])) as never
		);

		expect(definition.steps.map(({ name, order }) => [name, order])).toEqual(
			Object.values(HubstaffSyncStep).map((name, index) => [name, index + 1])
		);
		expect(
			definition.steps.every(({ retry, compensate }) => retry === HUBSTAFF_SYNC_STEP_RETRY && !compensate)
		).toBe(true);
		expect(HUBSTAFF_SYNC_STEP_RETRY).toEqual({ maxAttempts: 3, baseMs: 30_000, strategy: 'exponential' });
	});
});

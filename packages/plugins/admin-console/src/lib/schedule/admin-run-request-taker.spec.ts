jest.mock('@gauzy/core', () => jest.requireActual('../testing/job-services-core').jobServicesCore());

import { Logger } from '@nestjs/common';
import { AdminJobRunRequestStatus, IJobExecution, JobExecutionStatus, JobTrigger } from '@gauzy/contracts';
import { SchedulerService } from '@gauzy/scheduler';
import { AdminJobLedgerService } from '../jobs/admin-job-ledger.service';
import { AdminJobRunRequest } from '../jobs/admin-job-run-request.entity';
import { AdminJobRunRequestService } from '../jobs/admin-job-run-request.service';
import { InMemoryTypeOrmRepository } from '../testing/in-memory-typeorm.repository';
import { processScheduler, scheduledJob } from '../testing/scheduler-harness';
import { AdminRunRequestTaker } from './admin-run-request-taker';

const OUTBOX = 'outbox-dispatch';
const REMINDERS = 'invoice-reminders';
const MARIE = '6f1c2a40-0000-4000-8000-000000000001';
const NODE_A = 'worker-a:41';
const NODE_B = 'worker-b:42';

const { PENDING, TAKEN, DONE, REFUSED } = AdminJobRunRequestStatus;

/** The installation's tables: the run ledger and the run requests. */
function installation(...requests: Partial<AdminJobRunRequest>[]) {
	const ledger = new InMemoryTypeOrmRepository<IJobExecution>();
	const requestTable = new InMemoryTypeOrmRepository<AdminJobRunRequest>();
	requestTable.seed(...requests.map((request) => ({ status: PENDING, tenantId: null, ...request })));
	return { ledger, requestTable };
}

/** A process's taker over the installation's tables. */
function takerOn(
	scheduler: SchedulerService,
	tables: ReturnType<typeof installation>,
	nodeId: string
): AdminRunRequestTaker {
	const ledgerReads = new AdminJobLedgerService(tables.ledger as never, {} as never);
	const requests = new AdminJobRunRequestService(tables.requestTable as never, {} as never, ledgerReads);
	return new AdminRunRequestTaker(scheduler, requests, nodeId);
}

describe('AdminRunRequestTaker', () => {
	beforeEach(() => {
		jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
		jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
		jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
		jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
	});

	afterEach(() => jest.restoreAllMocks());

	it('runs a requested job once as a manual run naming the operator, and links the request to the run', async () => {
		const tables = installation({ jobId: OUTBOX, requestedById: MARIE });
		const handler = jest.fn(async () => undefined);
		const scheduler = processScheduler([scheduledJob(OUTBOX, handler)], tables.ledger, NODE_A);
		const triggerNow = jest.spyOn(scheduler, 'triggerNow');
		const taker = takerOn(scheduler, tables, NODE_A);

		await taker.takePending();
		await taker.idle();

		expect(handler).toHaveBeenCalledTimes(1);
		expect(triggerNow).toHaveBeenCalledWith(OUTBOX, {
			trigger: 'MANUAL',
			requestedBy: MARIE,
			onStart: expect.any(Function)
		});
		const [run] = tables.ledger.rows;
		expect(run).toEqual(
			expect.objectContaining({ trigger: JobTrigger.MANUAL, status: JobExecutionStatus.SUCCEEDED })
		);
		expect(tables.requestTable.rows[0]).toEqual(
			expect.objectContaining({ status: DONE, takenByNode: NODE_A, executionId: run.id })
		);
	});

	it('records a run that failed as done, linked to its failed attempt', async () => {
		const tables = installation({ jobId: OUTBOX, requestedById: MARIE });
		const failing = scheduledJob(OUTBOX, async () => {
			throw new Error('the provider refused');
		});
		const taker = takerOn(processScheduler([failing], tables.ledger, NODE_A), tables, NODE_A);

		await taker.takePending();
		await taker.idle();

		const [run] = tables.ledger.rows;
		expect(run.status).toBe(JobExecutionStatus.FAILED);
		expect(run.lastError).toEqual(expect.stringContaining('the provider refused'));
		expect(tables.requestTable.rows[0]).toEqual(expect.objectContaining({ status: DONE, executionId: run.id }));
	});

	it('records the request as refused when another run held the job, and names no run', async () => {
		const tables = installation({ jobId: OUTBOX });
		tables.ledger.seed({
			jobId: OUTBOX,
			jobName: OUTBOX,
			trigger: JobTrigger.SCHEDULED,
			status: JobExecutionStatus.RUNNING,
			startedAt: new Date(Date.now() - 30_000),
			nodeId: NODE_B,
			tenantId: null
		});
		const handler = jest.fn(async () => undefined);
		const taker = takerOn(processScheduler([scheduledJob(OUTBOX, handler)], tables.ledger, NODE_A), tables, NODE_A);

		await taker.takePending();
		await taker.idle();

		const refusal = tables.ledger.rows.find((row) => row.status === JobExecutionStatus.SKIPPED_OVERLAP);
		expect(handler).not.toHaveBeenCalled();
		expect(refusal).toEqual(
			expect.objectContaining({
				trigger: JobTrigger.MANUAL,
				nodeId: null,
				durationMs: 0,
				metadata: { skipped: true, reason: expect.any(String) }
			})
		);
		expect(tables.requestTable.rows[0]).toEqual(expect.objectContaining({ status: REFUSED, executionId: null }));
	});

	it('runs a request whose job holds a run an interrupted process left, once the ledger closed that run', async () => {
		const tables = installation({ jobId: OUTBOX });
		const [abandoned] = tables.ledger.seed({
			jobId: OUTBOX,
			jobName: OUTBOX,
			trigger: JobTrigger.SCHEDULED,
			status: JobExecutionStatus.RUNNING,
			startedAt: new Date(Date.now() - 5 * 60_000),
			nodeId: NODE_B,
			tenantId: null
		});
		const handler = jest.fn(async () => undefined);
		const taker = takerOn(processScheduler([scheduledJob(OUTBOX, handler)], tables.ledger, NODE_A), tables, NODE_A);

		await taker.takePending();
		await taker.idle();

		const run = tables.ledger.rows.find((row) => row.trigger === JobTrigger.MANUAL);
		expect(handler).toHaveBeenCalledTimes(1);
		expect(abandoned.status).toBe(JobExecutionStatus.CANCELLED);
		expect(run?.status).toBe(JobExecutionStatus.SUCCEEDED);
		expect(tables.requestTable.rows[0]).toEqual(expect.objectContaining({ status: DONE, executionId: run?.id }));
	});

	it('gives a request back, pending, when a scheduled tick starts the job while the request is taken', async () => {
		const tables = installation({ jobId: OUTBOX, requestedById: MARIE });
		let finishTick: () => void = () => undefined;
		const tickHeld = new Promise<void>((resolve) => {
			finishTick = resolve;
		});
		let tickStarted: () => void = () => undefined;
		const started = new Promise<void>((resolve) => {
			tickStarted = resolve;
		});
		let runs = 0;
		const handler = jest.fn(async () => {
			runs += 1;
			if (runs === 1) {
				tickStarted();
				await tickHeld;
			}
		});
		const scheduler = processScheduler([scheduledJob(OUTBOX, handler)], tables.ledger, NODE_A);
		let tick: Promise<void> = Promise.resolve();
		const update = tables.requestTable.update.bind(tables.requestTable);
		jest.spyOn(tables.requestTable, 'update').mockImplementationOnce(async (criteria, patch) => {
			// The job's own schedule starts it while the take is written.
			tick = scheduler.triggerNow(OUTBOX);
			await started;
			return update(criteria, patch);
		});
		const taker = takerOn(scheduler, tables, NODE_A);

		await taker.takePending();
		await taker.idle();

		expect(tables.requestTable.rows[0]).toEqual(expect.objectContaining({ status: PENDING, takenByNode: null }));
		expect(tables.ledger.rows.filter((row) => row.trigger === JobTrigger.MANUAL)).toEqual([]);

		finishTick();
		await tick;
		await taker.takePending();
		await taker.idle();

		const manual = tables.ledger.rows.find((row) => row.trigger === JobTrigger.MANUAL);
		expect(handler).toHaveBeenCalledTimes(2);
		expect(manual?.status).toBe(JobExecutionStatus.SUCCEEDED);
		expect(tables.requestTable.rows[0]).toEqual(expect.objectContaining({ status: DONE, executionId: manual?.id }));
	});

	it('refuses a request it cannot give back, rather than leave it taken with no run', async () => {
		const tables = installation({ jobId: OUTBOX, requestedById: MARIE });
		let finishTick: () => void = () => undefined;
		const tickHeld = new Promise<void>((resolve) => {
			finishTick = resolve;
		});
		let tickStarted: () => void = () => undefined;
		const started = new Promise<void>((resolve) => {
			tickStarted = resolve;
		});
		const handler = jest.fn(async () => {
			tickStarted();
			await tickHeld;
		});
		const scheduler = processScheduler([scheduledJob(OUTBOX, handler)], tables.ledger, NODE_A);
		let tick: Promise<void> = Promise.resolve();
		const update = tables.requestTable.update.bind(tables.requestTable);
		jest.spyOn(tables.requestTable, 'update')
			.mockImplementationOnce(async (criteria, patch) => {
				// The job's own schedule starts it while the take is written.
				tick = scheduler.triggerNow(OUTBOX);
				await started;
				return update(criteria, patch);
			})
			.mockImplementationOnce(async () => {
				// The write back to pending fails, as the one-pending-request-per-job index would refuse it.
				throw new Error('duplicate key value violates unique constraint "UQ_admin_job_run_request_pending"');
			});
		const taker = takerOn(scheduler, tables, NODE_A);

		await taker.takePending();
		await taker.idle();

		expect(tables.requestTable.rows[0]).toEqual(expect.objectContaining({ status: REFUSED, executionId: null }));
		expect(tables.ledger.rows.filter((row) => row.trigger === JobTrigger.MANUAL)).toEqual([]);
		finishTick();
		await tick;
		expect(handler).toHaveBeenCalledTimes(1);
	});

	it('gives a request back, pending, when shutdown stopped waiting while it was taken, and starts no run', async () => {
		const tables = installation({ jobId: OUTBOX, requestedById: MARIE });
		const handler = jest.fn(async () => undefined);
		const scheduler = processScheduler([scheduledJob(OUTBOX, handler)], tables.ledger, NODE_A);
		const taker = takerOn(scheduler, tables, NODE_A);
		const update = tables.requestTable.update.bind(tables.requestTable);
		jest.spyOn(tables.requestTable, 'update').mockImplementationOnce(async (criteria, patch) => {
			// Shutdown gives up on the pass while the take is written.
			taker.abandon();
			return update(criteria, patch);
		});

		await taker.takePending();
		await taker.idle();

		expect(handler).not.toHaveBeenCalled();
		expect(tables.ledger.rows).toEqual([]);
		expect(tables.requestTable.rows[0]).toEqual(expect.objectContaining({ status: PENDING, takenByNode: null }));
	});

	it('leaves the requests of jobs this process does not hold, has disabled, or is running now', async () => {
		const tables = installation({ jobId: 'not-registered-here' }, { jobId: REMINDERS }, { jobId: OUTBOX });
		let finishOutbox: () => void = () => undefined;
		let outboxStarted: () => void = () => undefined;
		const started = new Promise<void>((resolve) => {
			outboxStarted = resolve;
		});
		const tickInFlight = new Promise<void>((resolve) => {
			finishOutbox = resolve;
		});
		const outbox = scheduledJob(OUTBOX, async () => {
			outboxStarted();
			await tickInFlight;
		});
		const reminders = scheduledJob(REMINDERS, async () => undefined, { enabled: false });
		const scheduler = processScheduler([outbox, reminders], tables.ledger, NODE_A);
		const tick = scheduler.triggerNow(OUTBOX);
		await started;
		const taker = takerOn(scheduler, tables, NODE_A);

		await taker.takePending();
		finishOutbox();
		await tick;

		expect(tables.requestTable.rows.map((row) => row.status)).toEqual([PENDING, PENDING, PENDING]);

		await taker.takePending();
		await taker.idle();

		expect(tables.requestTable.rows.map((row) => row.status)).toEqual([PENDING, PENDING, DONE]);
	});

	it('takes nothing in a process whose scheduler runs no job', async () => {
		const tables = installation({ jobId: OUTBOX });
		const handler = jest.fn(async () => undefined);
		const taker = takerOn(
			processScheduler([scheduledJob(OUTBOX, handler)], tables.ledger, NODE_A, false),
			tables,
			NODE_A
		);

		await taker.takePending();
		await taker.idle();

		expect(handler).not.toHaveBeenCalled();
		expect(tables.requestTable.rows[0].status).toBe(PENDING);
	});

	it('runs a request once across two worker nodes taking at the same moment', async () => {
		const tables = installation({ jobId: OUTBOX, requestedById: MARIE });
		const handlerOnA = jest.fn(async () => undefined);
		const handlerOnB = jest.fn(async () => undefined);
		const takerA = takerOn(
			processScheduler([scheduledJob(OUTBOX, handlerOnA)], tables.ledger, NODE_A),
			tables,
			NODE_A
		);
		const takerB = takerOn(
			processScheduler([scheduledJob(OUTBOX, handlerOnB)], tables.ledger, NODE_B),
			tables,
			NODE_B
		);

		await Promise.all([takerA.takePending(), takerB.takePending()]);
		await Promise.all([takerA.idle(), takerB.idle()]);

		expect(handlerOnA.mock.calls.length + handlerOnB.mock.calls.length).toBe(1);
		const [request] = tables.requestTable.rows;
		const runs = tables.ledger.rows.filter((row) => row.trigger === JobTrigger.MANUAL);
		expect(runs).toHaveLength(1);
		expect(request).toEqual(expect.objectContaining({ status: DONE, executionId: runs[0].id }));
		expect(request.takenByNode).toBe(runs[0].nodeId);
	});

	it('leaves a request taken when the ledger holds no row of its run, and says so', async () => {
		const tables = installation({ jobId: OUTBOX });
		const scheduler = processScheduler([scheduledJob(OUTBOX)], tables.ledger, NODE_A);
		scheduler.attachRunRecorder(null);
		const taker = takerOn(scheduler, tables, NODE_A);

		await taker.takePending();
		await taker.idle();

		expect(tables.requestTable.rows[0]).toEqual(expect.objectContaining({ status: TAKEN, takenByNode: NODE_A }));
		expect(Logger.prototype.warn).toHaveBeenCalledWith(expect.stringContaining('stays taken'));
	});
});

describe('AdminRunRequestTaker: each request with its own run', () => {
	const PAUL = '6f1c2a40-0000-4000-8000-000000000002';

	beforeEach(() => {
		for (const level of ['log', 'warn', 'error', 'debug'] as const) {
			jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
		}
	});

	afterEach(() => jest.restoreAllMocks());

	it('starts the run of a request it took even when taking the next request fails', async () => {
		const tables = installation({ jobId: OUTBOX, requestedById: MARIE }, { jobId: REMINDERS, requestedById: PAUL });
		const outbox = jest.fn(async () => undefined);
		const reminders = jest.fn(async () => undefined);
		const scheduler = processScheduler(
			[scheduledJob(OUTBOX, outbox), scheduledJob(REMINDERS, reminders)],
			tables.ledger,
			NODE_A
		);
		const update = tables.requestTable.update.bind(tables.requestTable);
		jest.spyOn(tables.requestTable, 'update')
			.mockImplementationOnce(update)
			.mockImplementationOnce(async () => {
				throw new Error('connection refused');
			});
		const taker = takerOn(scheduler, tables, NODE_A);

		await expect(taker.takePending()).rejects.toThrow();
		await taker.idle();

		expect(outbox).toHaveBeenCalledTimes(1);
		expect(reminders).not.toHaveBeenCalled();
		expect(tables.requestTable.rows.map((row) => row.status)).toEqual([DONE, PENDING]);
	});

	it('links a request only to the run its own trigger started, never to a later request run started first', async () => {
		const tables = installation({ jobId: OUTBOX, requestedById: MARIE });
		let releaseRun: () => void = () => undefined;
		const runHeld = new Promise<void>((resolve) => {
			releaseRun = resolve;
		});
		let runStarted: () => void = () => undefined;
		const started = new Promise<void>((resolve) => {
			runStarted = resolve;
		});
		const scheduler = processScheduler(
			[
				scheduledJob(OUTBOX, async () => {
					runStarted();
					await runHeld;
				})
			],
			tables.ledger,
			NODE_A
		);
		let releaseFirstGate: () => void = () => undefined;
		const firstGate = new Promise<void>((resolve) => {
			releaseFirstGate = resolve;
		});
		let gateCalls = 0;
		scheduler.attachJobGate({
			beforeRun: async () => {
				gateCalls += 1;
				if (gateCalls === 1) {
					await firstGate;
				}
				return { paused: false };
			}
		});
		const taker = takerOn(scheduler, tables, NODE_A);

		// Marie's request is taken; its run waits on the gate, so the job is not running yet.
		await taker.takePending();
		// Paul asks meanwhile, and the next pass takes his request, whose run starts first and holds the job.
		tables.requestTable.seed({ jobId: OUTBOX, requestedById: PAUL, status: PENDING, tenantId: null });
		await taker.takePending();
		await started;
		releaseFirstGate();
		await new Promise((resolve) => setImmediate(resolve));
		releaseRun();
		await taker.idle();

		const [marie, paul] = tables.requestTable.rows;
		const runs = tables.ledger.rows.filter((row) => row.status === JobExecutionStatus.SUCCEEDED);
		expect(runs).toHaveLength(1);
		expect(paul).toEqual(expect.objectContaining({ status: DONE, executionId: runs[0].id }));
		expect(marie).toEqual(expect.objectContaining({ status: REFUSED, executionId: null }));
	});
});

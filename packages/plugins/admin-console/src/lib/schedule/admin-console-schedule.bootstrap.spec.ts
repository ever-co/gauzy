jest.mock('@gauzy/core', () => jest.requireActual('../testing/job-services-core').jobServicesCore());
jest.mock('@gauzy/config', () => ({ getConfig: () => ({ plugins: [] }) }));

import { Logger } from '@nestjs/common';
import { AdminJobRunRequestStatus, IJobExecution, JobExecutionStatus, JobTrigger } from '@gauzy/contracts';
import { SchedulerService } from '@gauzy/scheduler';
import { DiscoveredScheduledJob } from '@gauzy/scheduler/src/lib/interfaces/discovered-scheduled-job.interface';
import { AdminJobControl } from '../jobs/admin-job-control.entity';
import { AdminJobControlService } from '../jobs/admin-job-control.service';
import { AdminJobLedgerService } from '../jobs/admin-job-ledger.service';
import { AdminJobRunRequest } from '../jobs/admin-job-run-request.entity';
import { AdminJobRunRequestService } from '../jobs/admin-job-run-request.service';
import { AdminJobSummary } from '../jobs/admin-job-summary.entity';
import { AdminJobSummaryService } from '../jobs/admin-job-summary.service';
import { InMemoryTypeOrmRepository } from '../testing/in-memory-typeorm.repository';
import { processScheduler, runnerOf, scheduledJob } from '../testing/scheduler-harness';
import { AdminWorkerHeartbeat } from '../workers/admin-worker-heartbeat.entity';
import { AdminWorkerHeartbeatService } from '../workers/admin-worker-heartbeat.service';
import {
	ADMIN_CONSOLE_HEARTBEAT_MS,
	ADMIN_CONSOLE_POLL_MS,
	ADMIN_CONSOLE_SHUTDOWN_DRAIN_MS,
	ADMIN_CONSOLE_USAGE_CHECK_MS,
	AdminConsoleScheduleBootstrap
} from './admin-console-schedule.bootstrap';
import { AdminConsoleUsage } from './admin-console-usage';
import { AdminJobGate } from './admin-job-gate';
import { AdminJobSummaryRefresher } from './admin-job-summary-refresher';
import { AdminRunRequestTaker } from './admin-run-request-taker';
import { AdminWorkerHeartbeatWriter } from './admin-worker-heartbeat-writer';

const OUTBOX = 'event-outbox.dispatch';
const REMINDERS = 'invoice-reminders.sweep';
const RETRIES = 'email-retry.sweep';
const NODE = 'worker-a:41';
const MARIE = '6f1c2a40-0000-4000-8000-000000000001';

/** Whether a tenant uses the console, as the case states it, with its reads counted. */
class StatedUsage {
	reads = 0;
	private lastRead = false;

	constructor(public answer: boolean) {}

	isOn(): boolean {
		return this.lastRead;
	}

	async refresh(): Promise<boolean> {
		this.reads += 1;
		this.lastRead = this.answer;
		return this.lastRead;
	}
}

/** The console's tables of an installation, empty unless the case seeds them. */
function consoleTables() {
	return {
		controls: new InMemoryTypeOrmRepository<AdminJobControl>([['jobId']]),
		requests: new InMemoryTypeOrmRepository<AdminJobRunRequest>(),
		summaries: new InMemoryTypeOrmRepository<AdminJobSummary>([['jobId']]),
		heartbeats: new InMemoryTypeOrmRepository<AdminWorkerHeartbeat>([['nodeId']])
	};
}

/** The worker's half of the console, wired into the scheduler as its module wires it. */
function consoleOn(
	scheduler: SchedulerService,
	ledger: InMemoryTypeOrmRepository<IJobExecution>,
	tables: ReturnType<typeof consoleTables>,
	usage: Pick<StatedUsage, 'isOn' | 'refresh'> = new StatedUsage(true)
) {
	const ledgerReads = new AdminJobLedgerService(ledger as never, {} as never);
	const gate = new AdminJobGate(new AdminJobControlService(tables.controls as never, {} as never));
	const requests = new AdminJobRunRequestService(tables.requests as never, {} as never, ledgerReads);
	const taker = new AdminRunRequestTaker(scheduler, requests, NODE);
	const summaries = new AdminJobSummaryService(tables.summaries as never, {} as never, ledgerReads);
	const refresher = new AdminJobSummaryRefresher(scheduler, summaries);
	const heartbeats = new AdminWorkerHeartbeatService(tables.heartbeats as never, {} as never);
	const writer = new AdminWorkerHeartbeatWriter(scheduler, heartbeats, NODE);
	const bootstrap = new AdminConsoleScheduleBootstrap(scheduler, gate, refresher, usage as never, taker, writer);
	return { bootstrap, taker, gate, usage };
}

/** The jobs of a worker: one that succeeds, one that fails and retries once, one still running when it ticks again. */
function workerJobs(release: Promise<void>): DiscoveredScheduledJob[] {
	return [
		scheduledJob(OUTBOX),
		scheduledJob(
			RETRIES,
			async () => {
				throw new Error('the provider refused');
			},
			{ retries: 1 }
		),
		scheduledJob(REMINDERS, async () => {
			await release;
		})
	];
}

/** Ticks every job as its timer does, twice for the one still running, and lets the long one end. */
async function tickAll(
	scheduler: SchedulerService,
	jobs: DiscoveredScheduledJob[],
	release: () => void
): Promise<void> {
	const runner = runnerOf(scheduler);
	const [outbox, retries, reminders] = jobs;
	await runner.execute(outbox);
	await runner.execute(retries).catch(() => undefined);
	const longRun = runner.execute(reminders);
	await new Promise((resolve) => setImmediate(resolve));
	await runner.execute(reminders);
	release();
	await longRun;
	await runner.execute(outbox);
}

/** What the ledger records of the ticks, without ids and instants. */
function recorded(ledger: InMemoryTypeOrmRepository<IJobExecution>) {
	return ledger.rows.map((row) => [row.jobId, row.trigger, row.status, row.attemptCount]);
}

/** A worker's jobs ticked once over, with or without the console's half. */
async function workerRun(withConsole: boolean) {
	const ledger = new InMemoryTypeOrmRepository<IJobExecution>();
	let release: () => void = () => undefined;
	const released = new Promise<void>((resolve) => {
		release = resolve;
	});
	const jobs = workerJobs(released);
	const scheduler = processScheduler(jobs, ledger, NODE);
	const tables = consoleTables();
	const controlReads = jest.spyOn(tables.controls, 'find');
	let adminConsole: ReturnType<typeof consoleOn> | undefined;
	if (withConsole) {
		adminConsole = consoleOn(scheduler, ledger, tables);
		adminConsole.bootstrap.onModuleInit();
		adminConsole.bootstrap.onApplicationBootstrap();
		// The first reads at boot end before the ticks: what is counted next is what the runs read.
		await new Promise((resolve) => setImmediate(resolve));
	}
	const readsBeforeTicks = controlReads.mock.calls.length;
	await tickAll(scheduler, jobs, release);
	const readsDuringTicks = controlReads.mock.calls.length - readsBeforeTicks;
	await adminConsole?.bootstrap.onModuleDestroy();
	return { ledger, scheduler, tables, readsDuringTicks };
}

describe('AdminConsoleScheduleBootstrap', () => {
	beforeEach(() => {
		for (const level of ['log', 'warn', 'error', 'debug'] as const) {
			jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
		}
	});

	afterEach(() => {
		jest.useRealTimers();
		jest.restoreAllMocks();
	});

	describe('with the console on and no control, no request, no summary', () => {
		it('schedules and runs every job exactly as a worker without it, recording the same rows', async () => {
			const without = await workerRun(false);
			const withIt = await workerRun(true);

			expect(recorded(withIt.ledger)).toEqual(recorded(without.ledger));
			expect(recorded(withIt.ledger)).toEqual([
				[OUTBOX, JobTrigger.SCHEDULED, JobExecutionStatus.SUCCEEDED, 1],
				[RETRIES, JobTrigger.SCHEDULED, JobExecutionStatus.FAILED, 1],
				[RETRIES, JobTrigger.RETRY, JobExecutionStatus.FAILED, 2],
				[REMINDERS, JobTrigger.SCHEDULED, JobExecutionStatus.SUCCEEDED, 1],
				[REMINDERS, JobTrigger.SCHEDULED, JobExecutionStatus.SKIPPED_OVERLAP, 1],
				[OUTBOX, JobTrigger.SCHEDULED, JobExecutionStatus.SUCCEEDED, 1]
			]);
		});

		it('answers every run from memory, never reading the control table for a run', async () => {
			const withIt = await workerRun(true);

			expect(withIt.readsDuringTicks).toBe(0);
		});

		it('writes no control and no run request, and detaches its gate when the module stops', async () => {
			const withIt = await workerRun(true);

			expect(withIt.tables.controls.rows).toEqual([]);
			expect(withIt.tables.requests.rows).toEqual([]);
			expect(withIt.scheduler.hasJobGate()).toBe(false);
		});
	});

	it('runs every job on time while the heartbeat and the summaries cannot be written, and tries them again', async () => {
		jest.useFakeTimers({ doNotFake: ['setTimeout', 'clearTimeout', 'setImmediate', 'nextTick', 'queueMicrotask'] });
		const ledger = new InMemoryTypeOrmRepository<IJobExecution>();
		let release: () => void = () => undefined;
		const released = new Promise<void>((resolve) => {
			release = resolve;
		});
		const jobs = workerJobs(released);
		const scheduler = processScheduler(jobs, ledger, NODE);
		const tables = consoleTables();
		const heartbeatReads = jest.spyOn(tables.heartbeats, 'find').mockRejectedValue(new Error('connection refused'));
		jest.spyOn(tables.summaries, 'find').mockRejectedValue(new Error('connection refused'));
		const { bootstrap } = consoleOn(scheduler, ledger, tables);

		bootstrap.onModuleInit();
		bootstrap.onApplicationBootstrap();
		await tickAll(scheduler, jobs, release);
		await jest.advanceTimersByTimeAsync(ADMIN_CONSOLE_HEARTBEAT_MS);
		await bootstrap.onModuleDestroy();

		const without = await workerRun(false);
		expect(recorded(ledger)).toEqual(recorded(without.ledger));
		expect(heartbeatReads.mock.calls.length).toBeGreaterThanOrEqual(2);
		expect(Logger.prototype.warn).toHaveBeenCalledWith(expect.stringContaining('connection refused'));
	});

	it("holds a paused job's ticks as paused, and runs an operator's request of it once", async () => {
		const ledger = new InMemoryTypeOrmRepository<IJobExecution>();
		const handler = jest.fn(async () => undefined);
		const reminders = scheduledJob(REMINDERS, handler);
		const scheduler = processScheduler([reminders], ledger, NODE);
		const tables = consoleTables();
		tables.controls.seed({ jobId: REMINDERS, paused: true, version: 1, tenantId: null });
		tables.requests.seed({
			jobId: REMINDERS,
			requestedById: MARIE,
			status: AdminJobRunRequestStatus.PENDING,
			tenantId: null
		});
		const { bootstrap, taker } = consoleOn(scheduler, ledger, tables);

		bootstrap.onModuleInit();
		await runnerOf(scheduler).execute(reminders);
		await taker.takePending();
		await taker.idle();
		await runnerOf(scheduler).execute(reminders);
		await bootstrap.onModuleDestroy();

		expect(handler).toHaveBeenCalledTimes(1);
		expect(recorded(ledger)).toEqual([
			[REMINDERS, JobTrigger.SCHEDULED, JobExecutionStatus.SKIPPED_PAUSED, 1],
			[REMINDERS, JobTrigger.MANUAL, JobExecutionStatus.SUCCEEDED, 1],
			[REMINDERS, JobTrigger.SCHEDULED, JobExecutionStatus.SKIPPED_PAUSED, 1]
		]);
		expect(tables.requests.rows[0]).toEqual(
			expect.objectContaining({ status: AdminJobRunRequestStatus.DONE, executionId: ledger.rows[1].id })
		);
	});

	it('holds a tick that fires while the first read of the pauses is in flight until that read ends', async () => {
		const ledger = new InMemoryTypeOrmRepository<IJobExecution>();
		const handler = jest.fn(async () => undefined);
		const reminders = scheduledJob(REMINDERS, handler);
		const scheduler = processScheduler([reminders], ledger, NODE);
		const tables = consoleTables();
		tables.controls.seed({ jobId: REMINDERS, paused: true, version: 1, tenantId: null });
		const find = tables.controls.find.bind(tables.controls);
		let releaseRead: () => void = () => undefined;
		const slowRead = new Promise<void>((resolve) => {
			releaseRead = resolve;
		});
		jest.spyOn(tables.controls, 'find').mockImplementationOnce(async (options) => {
			await slowRead;
			return find(options);
		});
		const { bootstrap } = consoleOn(scheduler, ledger, tables);

		bootstrap.onModuleInit();
		const tick = runnerOf(scheduler).execute(reminders);
		releaseRead();
		await tick;
		await bootstrap.onModuleDestroy();

		expect(handler).not.toHaveBeenCalled();
		expect(recorded(ledger)).toEqual([[REMINDERS, JobTrigger.SCHEDULED, JobExecutionStatus.SKIPPED_PAUSED, 1]]);
	});

	it('writes the heartbeat and builds the summaries once the application is up', async () => {
		const ledger = new InMemoryTypeOrmRepository<IJobExecution>();
		const scheduler = processScheduler([scheduledJob(OUTBOX)], ledger, NODE);
		const tables = consoleTables();
		const { bootstrap } = consoleOn(scheduler, ledger, tables);

		bootstrap.onModuleInit();
		bootstrap.onApplicationBootstrap();
		await bootstrap.onModuleDestroy();

		expect(tables.heartbeats.rows).toEqual([expect.objectContaining({ nodeId: NODE })]);
		expect(tables.summaries.rows).toEqual([expect.objectContaining({ jobId: OUTBOX, runs14d: 0 })]);
	});

	describe('with no tenant having the console on', () => {
		/** Every read and write of the console's tables, and the console's reads of the ledger. */
		function consoleCalls(
			tables: ReturnType<typeof consoleTables>,
			ledger: InMemoryTypeOrmRepository<IJobExecution>
		): jest.SpyInstance[] {
			const spies: jest.SpyInstance[] = [];
			for (const table of Object.values(tables)) {
				for (const method of ['find', 'count', 'update', 'save'] as const) {
					spies.push(jest.spyOn(table as InMemoryTypeOrmRepository<object>, method));
				}
			}
			spies.push(jest.spyOn(ledger, 'find'), jest.spyOn(ledger, 'count'));
			return spies;
		}

		function pausedAndRequested() {
			const ledger = new InMemoryTypeOrmRepository<IJobExecution>();
			const handler = jest.fn(async () => undefined);
			const reminders = scheduledJob(REMINDERS, handler);
			const scheduler = processScheduler([reminders], ledger, NODE);
			const tables = consoleTables();
			tables.controls.seed({ jobId: REMINDERS, paused: true, version: 1, tenantId: null });
			tables.requests.seed({
				jobId: REMINDERS,
				requestedById: MARIE,
				status: AdminJobRunRequestStatus.PENDING,
				tenantId: null
			});
			return { ledger, handler, reminders, scheduler, tables };
		}

		it('issues no console query beyond the once-a-minute check, and every job runs as without it', async () => {
			jest.useFakeTimers({
				doNotFake: ['setTimeout', 'clearTimeout', 'setImmediate', 'nextTick', 'queueMicrotask']
			});
			const { ledger, handler, reminders, scheduler, tables } = pausedAndRequested();
			const calls = consoleCalls(tables, ledger);
			const usage = new StatedUsage(false);
			const { bootstrap } = consoleOn(scheduler, ledger, tables, usage);

			bootstrap.onModuleInit();
			bootstrap.onApplicationBootstrap();
			await runnerOf(scheduler).execute(reminders);
			await jest.advanceTimersByTimeAsync(2 * ADMIN_CONSOLE_USAGE_CHECK_MS);
			await runnerOf(scheduler).execute(reminders);
			await bootstrap.onModuleDestroy();

			expect(calls.filter((spy) => spy.mock.calls.length > 0)).toEqual([]);
			expect(usage.reads).toBe(3);
			expect(handler).toHaveBeenCalledTimes(2);
			expect(recorded(ledger)).toEqual([
				[REMINDERS, JobTrigger.SCHEDULED, JobExecutionStatus.SUCCEEDED, 1],
				[REMINDERS, JobTrigger.SCHEDULED, JobExecutionStatus.SUCCEEDED, 1]
			]);
			expect(tables.requests.rows[0].status).toBe(AdminJobRunRequestStatus.PENDING);
			expect(tables.heartbeats.rows).toEqual([]);
			expect(tables.summaries.rows).toEqual([]);
		});

		it('starts every pass within a minute once a tenant switches the console on', async () => {
			jest.useFakeTimers({
				doNotFake: ['setTimeout', 'clearTimeout', 'setImmediate', 'nextTick', 'queueMicrotask']
			});
			const { ledger, handler, reminders, scheduler, tables } = pausedAndRequested();
			const usage = new StatedUsage(false);
			const { bootstrap, taker } = consoleOn(scheduler, ledger, tables, usage);
			bootstrap.onModuleInit();
			bootstrap.onApplicationBootstrap();
			await jest.advanceTimersByTimeAsync(ADMIN_CONSOLE_POLL_MS);

			usage.answer = true;
			await jest.advanceTimersByTimeAsync(ADMIN_CONSOLE_USAGE_CHECK_MS + ADMIN_CONSOLE_POLL_MS);
			await taker.idle();
			await runnerOf(scheduler).execute(reminders);
			await bootstrap.onModuleDestroy();

			expect(handler).toHaveBeenCalledTimes(1);
			expect(recorded(ledger)).toEqual([
				[REMINDERS, JobTrigger.MANUAL, JobExecutionStatus.SUCCEEDED, 1],
				[REMINDERS, JobTrigger.SCHEDULED, JobExecutionStatus.SKIPPED_PAUSED, 1]
			]);
			expect(tables.requests.rows[0].status).toBe(AdminJobRunRequestStatus.DONE);
			expect(tables.heartbeats.rows).toEqual([expect.objectContaining({ nodeId: NODE })]);
			expect(tables.summaries.rows).toEqual([expect.objectContaining({ jobId: REMINDERS })]);
		});

		it('keeps a paused job paused while the read of whether a tenant uses the console fails', async () => {
			jest.useFakeTimers({
				doNotFake: ['setTimeout', 'clearTimeout', 'setImmediate', 'nextTick', 'queueMicrotask']
			});
			const { ledger, handler, reminders, scheduler, tables } = pausedAndRequested();
			tables.requests.rows[0].status = AdminJobRunRequestStatus.DONE;
			const query = jest
				.fn()
				.mockResolvedValueOnce([{ id: 'toggle-1' }])
				.mockRejectedValue(new Error('connection refused'));
			const dataSource = {
				query,
				driver: { escape: (name: string) => `"${name}"`, createParameter: () => '$1' }
			};
			const usage = new AdminConsoleUsage(dataSource as never);
			const { bootstrap } = consoleOn(scheduler, ledger, tables, usage);
			bootstrap.onModuleInit();
			bootstrap.onApplicationBootstrap();
			await runnerOf(scheduler).execute(reminders);

			await jest.advanceTimersByTimeAsync(ADMIN_CONSOLE_USAGE_CHECK_MS + ADMIN_CONSOLE_POLL_MS);
			await runnerOf(scheduler).execute(reminders);
			await bootstrap.onModuleDestroy();

			expect(query.mock.calls.length).toBeGreaterThanOrEqual(2);
			expect(handler).not.toHaveBeenCalled();
			expect(recorded(ledger)).toEqual([
				[REMINDERS, JobTrigger.SCHEDULED, JobExecutionStatus.SKIPPED_PAUSED, 1],
				[REMINDERS, JobTrigger.SCHEDULED, JobExecutionStatus.SKIPPED_PAUSED, 1]
			]);
		});

		it('lets a paused job run again once no tenant has the console on', async () => {
			jest.useFakeTimers({
				doNotFake: ['setTimeout', 'clearTimeout', 'setImmediate', 'nextTick', 'queueMicrotask']
			});
			const { ledger, handler, reminders, scheduler, tables } = pausedAndRequested();
			tables.requests.rows[0].status = AdminJobRunRequestStatus.DONE;
			const usage = new StatedUsage(true);
			const { bootstrap } = consoleOn(scheduler, ledger, tables, usage);
			bootstrap.onModuleInit();
			bootstrap.onApplicationBootstrap();
			await runnerOf(scheduler).execute(reminders);

			usage.answer = false;
			await jest.advanceTimersByTimeAsync(ADMIN_CONSOLE_USAGE_CHECK_MS + ADMIN_CONSOLE_POLL_MS);
			await runnerOf(scheduler).execute(reminders);
			await bootstrap.onModuleDestroy();

			expect(handler).toHaveBeenCalledTimes(1);
			expect(recorded(ledger)).toEqual([
				[REMINDERS, JobTrigger.SCHEDULED, JobExecutionStatus.SKIPPED_PAUSED, 1],
				[REMINDERS, JobTrigger.SCHEDULED, JobExecutionStatus.SUCCEEDED, 1]
			]);
		});
	});

	describe('at shutdown', () => {
		/** A worker with one requested job whose run waits until the case lets it end. */
		function requestedRun() {
			const ledger = new InMemoryTypeOrmRepository<IJobExecution>();
			let release: () => void = () => undefined;
			const held = new Promise<void>((resolve) => {
				release = resolve;
			});
			let runStarted: () => void = () => undefined;
			const started = new Promise<void>((resolve) => {
				runStarted = resolve;
			});
			const scheduler = processScheduler(
				[
					scheduledJob(OUTBOX, async () => {
						runStarted();
						await held;
					})
				],
				ledger,
				NODE
			);
			const tables = consoleTables();
			tables.requests.seed({
				jobId: OUTBOX,
				requestedById: MARIE,
				status: AdminJobRunRequestStatus.PENDING,
				tenantId: null
			});
			const { bootstrap, taker } = consoleOn(scheduler, ledger, tables);
			return { bootstrap, taker, tables, release, started };
		}

		it('waits for a manual run in flight, so its request records the run', async () => {
			const { bootstrap, taker, tables, release, started } = requestedRun();
			bootstrap.onModuleInit();
			await taker.takePending();
			await started;

			let stopped = false;
			const stopping = bootstrap.onModuleDestroy().then(() => {
				stopped = true;
			});
			await new Promise((resolve) => setImmediate(resolve));
			expect(stopped).toBe(false);
			release();
			await stopping;

			expect(tables.requests.rows[0].status).toBe(AdminJobRunRequestStatus.DONE);
		});

		it('stops waiting for a stuck run after its bound, and says the request stays taken', async () => {
			jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'] });
			const { bootstrap, taker, tables, started } = requestedRun();
			bootstrap.onModuleInit();
			await jest.advanceTimersByTimeAsync(0);
			await taker.takePending();
			await started;

			const stopping = bootstrap.onModuleDestroy();
			await jest.advanceTimersByTimeAsync(ADMIN_CONSOLE_SHUTDOWN_DRAIN_MS);
			await stopping;

			expect(tables.requests.rows[0].status).toBe(AdminJobRunRequestStatus.TAKEN);
			expect(Logger.prototype.warn).toHaveBeenCalledWith(expect.stringContaining('stays taken'));
		});

		it('stops waiting for a stuck console pass after the bound, and says so', async () => {
			jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'] });
			const ledger = new InMemoryTypeOrmRepository<IJobExecution>();
			const scheduler = processScheduler([scheduledJob(OUTBOX)], ledger, NODE);
			const tables = consoleTables();
			// The heartbeat's read never answers: a database call that hangs.
			jest.spyOn(tables.heartbeats, 'find').mockReturnValue(new Promise(() => undefined) as never);
			const { bootstrap } = consoleOn(scheduler, ledger, tables);
			bootstrap.onModuleInit();
			await jest.advanceTimersByTimeAsync(0);
			bootstrap.onApplicationBootstrap();

			let stopped = false;
			const stopping = bootstrap.onModuleDestroy().then(() => {
				stopped = true;
			});
			await jest.advanceTimersByTimeAsync(ADMIN_CONSOLE_SHUTDOWN_DRAIN_MS - 1);
			expect(stopped).toBe(false);
			await jest.advanceTimersByTimeAsync(1);
			await stopping;

			expect(Logger.prototype.warn).toHaveBeenCalledWith(
				expect.stringContaining('A console pass was still going')
			);
		});

		it('starts no console pass once shutdown began, even when a check in flight finds the console on', async () => {
			jest.useFakeTimers({
				doNotFake: ['setTimeout', 'clearTimeout', 'setImmediate', 'nextTick', 'queueMicrotask']
			});
			const ledger = new InMemoryTypeOrmRepository<IJobExecution>();
			const scheduler = processScheduler([scheduledJob(OUTBOX)], ledger, NODE);
			const tables = consoleTables();
			let answer: (on: boolean) => void = () => undefined;
			let on = false;
			const usage = {
				isOn: () => on,
				refresh: () =>
					new Promise<boolean>((resolve) => {
						answer = (isOn) => {
							on = isOn;
							resolve(isOn);
						};
					})
			};
			const { bootstrap } = consoleOn(scheduler, ledger, tables, usage as never);
			bootstrap.onModuleInit();
			answer(false);
			bootstrap.onApplicationBootstrap();
			await jest.advanceTimersByTimeAsync(ADMIN_CONSOLE_USAGE_CHECK_MS);

			const stopping = bootstrap.onModuleDestroy();
			answer(true);
			await stopping;
			await new Promise((resolve) => setImmediate(resolve));

			expect(tables.heartbeats.rows).toEqual([]);
			expect(tables.summaries.rows).toEqual([]);
		});
	});

	describe('a run request pass in flight when shutdown begins', () => {
		it('takes no further request, and leaves the rest pending for another worker', async () => {
			jest.useFakeTimers({
				doNotFake: ['setTimeout', 'clearTimeout', 'setImmediate', 'nextTick', 'queueMicrotask']
			});
			const ledger = new InMemoryTypeOrmRepository<IJobExecution>();
			const jobs = [scheduledJob(OUTBOX), scheduledJob(REMINDERS), scheduledJob(RETRIES)];
			const scheduler = processScheduler(jobs, ledger, NODE);
			const tables = consoleTables();
			for (const job of jobs) {
				tables.requests.seed({
					jobId: job.id,
					requestedById: MARIE,
					status: AdminJobRunRequestStatus.PENDING,
					tenantId: null
				});
			}
			const { bootstrap } = consoleOn(scheduler, ledger, tables);
			let stopping: Promise<void> = Promise.resolve();
			const update = tables.requests.update.bind(tables.requests);
			jest.spyOn(tables.requests, 'update').mockImplementationOnce(async (criteria, patch) => {
				// Shutdown begins while the pass takes its first request.
				stopping = bootstrap.onModuleDestroy();
				return update(criteria, patch);
			});

			bootstrap.onModuleInit();
			bootstrap.onApplicationBootstrap();
			await jest.advanceTimersByTimeAsync(ADMIN_CONSOLE_POLL_MS);
			await stopping;

			expect(tables.requests.rows.map((row) => row.status)).toEqual([
				AdminJobRunRequestStatus.DONE,
				AdminJobRunRequestStatus.PENDING,
				AdminJobRunRequestStatus.PENDING
			]);
		});
	});
});

jest.mock('@gauzy/core', () => jest.requireActual('../testing/job-services-core').jobServicesCore());

import { Logger } from '@nestjs/common';
import { IJobExecution, JobExecutionStatus } from '@gauzy/contracts';
import { AdminJobLedgerService } from '../jobs/admin-job-ledger.service';
import { AdminJobSummary } from '../jobs/admin-job-summary.entity';
import { AdminJobSummaryService } from '../jobs/admin-job-summary.service';
import { InMemoryTypeOrmRepository } from '../testing/in-memory-typeorm.repository';
import { processScheduler, scheduledJob } from '../testing/scheduler-harness';
import { AdminJobSummaryRefresher } from './admin-job-summary-refresher';

const OUTBOX = 'outbox-dispatch';
const REMINDERS = 'invoice-reminders';
const NODE = 'worker-a:41';

function refresherOver(
	jobs = [
		scheduledJob(OUTBOX),
		scheduledJob(REMINDERS, async () => undefined, { cron: undefined, intervalMs: 3_600_000 })
	]
) {
	const ledger = new InMemoryTypeOrmRepository<IJobExecution>();
	const summaryTable = new InMemoryTypeOrmRepository<AdminJobSummary>([['jobId']]);
	const scheduler = processScheduler(jobs, ledger, NODE);
	const summaries = new AdminJobSummaryService(
		summaryTable as never,
		{} as never,
		new AdminJobLedgerService(ledger as never, {} as never)
	);
	const refresher = new AdminJobSummaryRefresher(scheduler, summaries);
	return { refresher, scheduler, ledger, summaryTable, summaries };
}

describe('AdminJobSummaryRefresher', () => {
	beforeEach(() => {
		jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
		jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
	});

	afterEach(() => jest.restoreAllMocks());

	it('rebuilds the summary of a job once its run is over', async () => {
		const { refresher, scheduler, summaryTable } = refresherOver();
		refresher.noteRun(OUTBOX);
		await scheduler.triggerNow(OUTBOX);

		await refresher.refreshRan();

		expect(summaryTable.rows).toEqual([
			expect.objectContaining({
				jobId: OUTBOX,
				jobName: OUTBOX,
				scheduleDeclared: '0 * * * * *',
				lastStatus: JobExecutionStatus.SUCCEEDED,
				runs14d: 1,
				failures14d: 0
			})
		]);
	});

	it('reads nothing while no job ran', async () => {
		const { refresher, summaries } = refresherOver();
		const refresh = jest.spyOn(summaries, 'refresh');

		await refresher.refreshRan();

		expect(refresh).not.toHaveBeenCalled();
	});

	it('keeps a job whose run is still going noted, and rebuilds it once the run is over', async () => {
		let finish: () => void = () => undefined;
		const inFlight = new Promise<void>((resolve) => {
			finish = resolve;
		});
		let started: () => void = () => undefined;
		const running = new Promise<void>((resolve) => {
			started = resolve;
		});
		const { refresher, scheduler, summaryTable } = refresherOver([
			scheduledJob(OUTBOX, async () => {
				started();
				await inFlight;
			})
		]);
		refresher.noteRun(OUTBOX);
		const run = scheduler.triggerNow(OUTBOX);
		await running;

		await refresher.refreshRan();
		expect(summaryTable.rows).toEqual([]);

		finish();
		await run;
		await refresher.refreshRan();
		expect(summaryTable.rows).toEqual([expect.objectContaining({ jobId: OUTBOX, runs14d: 1 })]);
	});

	it('keeps a job whose summary could not be written noted, says which, and rebuilds it on the next pass', async () => {
		const { refresher, scheduler, summaryTable, summaries } = refresherOver();
		jest.spyOn(summaries, 'refresh').mockRejectedValueOnce(new Error('connection refused'));
		refresher.noteRun(OUTBOX);
		await scheduler.triggerNow(OUTBOX);

		await expect(refresher.refreshRan()).rejects.toThrow('"outbox-dispatch" (connection refused)');
		expect(summaryTable.rows).toEqual([]);

		await refresher.refreshRan();
		expect(summaryTable.rows).toEqual([expect.objectContaining({ jobId: OUTBOX, runs14d: 1 })]);
	});

	it('tells its listeners a job whose run is over, and not one whose run is still going', async () => {
		let finish: () => void = () => undefined;
		const inFlight = new Promise<void>((resolve) => {
			finish = resolve;
		});
		const { refresher, scheduler } = refresherOver([
			scheduledJob(OUTBOX),
			scheduledJob(REMINDERS, () => inFlight, { cron: undefined, intervalMs: 3_600_000 })
		]);
		const over: string[] = [];
		refresher.onRunOver((jobId) => over.push(jobId));
		refresher.noteRun(OUTBOX);
		refresher.noteRun(REMINDERS);
		await scheduler.triggerNow(OUTBOX);
		const reminders = scheduler.triggerNow(REMINDERS);

		await refresher.refreshRan();
		expect(over).toEqual([OUTBOX]);

		finish();
		await reminders;
		await refresher.refreshRan();
		expect(over).toEqual([OUTBOX, REMINDERS]);
	});

	it('tells its listeners a run is over when the summary could not be written, and goes on whatever a listener throws', async () => {
		const { refresher, scheduler, summaryTable, summaries } = refresherOver();
		jest.spyOn(summaries, 'refresh').mockRejectedValueOnce(new Error('connection refused'));
		const over: string[] = [];
		refresher.onRunOver(() => {
			throw new Error('listener failed');
		});
		refresher.onRunOver((jobId) => over.push(jobId));
		refresher.noteRun(OUTBOX);
		await scheduler.triggerNow(OUTBOX);

		await expect(refresher.refreshRan()).rejects.toThrow('"outbox-dispatch" (connection refused)');
		await refresher.refreshRan();

		expect(over).toEqual([OUTBOX, OUTBOX]);
		expect(summaryTable.rows).toEqual([expect.objectContaining({ jobId: OUTBOX, runs14d: 1 })]);
	});

	it('rebuilds every job this process registers and every job summarized before', async () => {
		const { refresher, summaryTable } = refresherOver();
		summaryTable.seed({
			jobId: 'docs.reconcile',
			jobName: 'docs.reconcile',
			runs14d: 3,
			failures14d: 0,
			consecutiveFailures: 0,
			tenantId: null
		});

		await refresher.refreshAll();

		const byJob = new Map(summaryTable.rows.map((row) => [row.jobId, row]));
		expect([...byJob.keys()].sort()).toEqual(['docs.reconcile', REMINDERS, OUTBOX].sort());
		expect(byJob.get(REMINDERS)).toEqual(
			expect.objectContaining({ scheduleDeclared: 'every:3600000', runs14d: 0 })
		);
		expect(byJob.get('docs.reconcile')).toEqual(expect.objectContaining({ runs14d: 0 }));
	});

	it('leaves noted a job whose run starts while another summary is rebuilt, and rebuilds it once that run is over', async () => {
		let releaseReminders: () => void = () => undefined;
		const remindersHeld = new Promise<void>((resolve) => {
			releaseReminders = resolve;
		});
		let remindersStarted: () => void = () => undefined;
		const started = new Promise<void>((resolve) => {
			remindersStarted = resolve;
		});
		const { refresher, scheduler, summaryTable, summaries } = refresherOver([
			scheduledJob(OUTBOX),
			scheduledJob(REMINDERS, async () => {
				remindersStarted();
				await remindersHeld;
			})
		]);
		await scheduler.triggerNow(OUTBOX);
		refresher.noteRun(OUTBOX);
		refresher.noteRun(REMINDERS);
		let remindersRun: Promise<void> = Promise.resolve();
		const refresh = summaries.refresh.bind(summaries);
		jest.spyOn(summaries, 'refresh').mockImplementation(async (jobId, declared) => {
			if (jobId === OUTBOX) {
				// The reminders start while the outbox summary is rebuilt.
				remindersRun = scheduler.triggerNow(REMINDERS);
				await started;
			}
			return refresh(jobId, declared);
		});

		await refresher.refreshRan();
		releaseReminders();
		await remindersRun;
		await refresher.refreshRan();

		const reminders = summaryTable.rows.find((row) => row.jobId === REMINDERS);
		expect(reminders).toEqual(expect.objectContaining({ lastStatus: JobExecutionStatus.SUCCEEDED, runs14d: 1 }));
	});

	it('never lets a sweep that read a run still going write over the summary rebuilt once it ended', async () => {
		let finish: () => void = () => undefined;
		const inFlight = new Promise<void>((resolve) => {
			finish = resolve;
		});
		let started: () => void = () => undefined;
		const running = new Promise<void>((resolve) => {
			started = resolve;
		});
		const { refresher, scheduler, summaryTable } = refresherOver([
			scheduledJob(OUTBOX, async () => {
				started();
				await inFlight;
			})
		]);
		summaryTable.seed({
			jobId: OUTBOX,
			jobName: OUTBOX,
			runs14d: 0,
			failures14d: 0,
			consecutiveFailures: 0,
			tenantId: null
		});
		refresher.noteRun(OUTBOX);
		const run = scheduler.triggerNow(OUTBOX);
		await running;
		let releaseSweepWrite: () => void = () => undefined;
		const sweepWriteHeld = new Promise<void>((resolve) => {
			releaseSweepWrite = resolve;
		});
		let sweepWrites: () => void = () => undefined;
		const sweepAtWrite = new Promise<void>((resolve) => {
			sweepWrites = resolve;
		});
		const update = summaryTable.update.bind(summaryTable);
		jest.spyOn(summaryTable, 'update').mockImplementationOnce(async (criteria, patch) => {
			sweepWrites();
			await sweepWriteHeld;
			return update(criteria, patch);
		});

		// The sweep reads the run still going, and its write is slow.
		const sweep = refresher.refreshAll();
		await sweepAtWrite;
		// The run ends meanwhile, and the next pass rebuilds the job's summary.
		finish();
		await run;
		const rebuilt = refresher.refreshRan();
		await new Promise((resolve) => setImmediate(resolve));
		releaseSweepWrite();
		await Promise.all([sweep, rebuilt]);

		expect(summaryTable.rows).toEqual([
			expect.objectContaining({ jobId: OUTBOX, lastStatus: JobExecutionStatus.SUCCEEDED, runs14d: 1 })
		]);
	});
});

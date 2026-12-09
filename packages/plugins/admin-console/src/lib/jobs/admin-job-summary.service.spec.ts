jest.mock('@gauzy/core', () => jest.requireActual('../testing/job-services-core').jobServicesCore());

import { IJobExecution, JobExecutionStatus, JobTrigger } from '@gauzy/contracts';
import { InMemoryTypeOrmRepository, UniqueViolation } from '../testing/in-memory-typeorm.repository';
import { AdminJobLedgerService } from './admin-job-ledger.service';
import { AdminJobSummary } from './admin-job-summary.entity';
import { AdminJobSummaryService } from './admin-job-summary.service';

const JOB = 'invoice-reminders';
const OTHER_JOB = 'outbox-dispatch';
const ACME = '7d4c1b20-0000-4000-8000-0000000000a1';
const NOW = new Date('2026-11-30T12:00:00.000Z');

const { SUCCEEDED, FAILED, CANCELLED, RUNNING, SKIPPED_OVERLAP } = JobExecutionStatus;
const { SCHEDULED, RETRY } = JobTrigger;

function minutesAgo(minutes: number): Date {
	return new Date(NOW.getTime() - minutes * 60_000);
}

function attempt(minutes: number, status: JobExecutionStatus, trigger: JobTrigger = SCHEDULED) {
	return {
		jobId: JOB,
		jobName: JOB,
		trigger,
		status,
		attemptCount: 1,
		startedAt: minutesAgo(minutes),
		durationMs: 1_200,
		tenantId: null
	};
}

function summariesOver(...ledgerRows: Partial<IJobExecution>[]) {
	const ledgerRepository = new InMemoryTypeOrmRepository<IJobExecution>();
	ledgerRepository.seed(...ledgerRows);
	const summaries = new InMemoryTypeOrmRepository<AdminJobSummary>([['jobId']]);
	const ledger = new AdminJobLedgerService(ledgerRepository as never, {} as never);
	const service = new AdminJobSummaryService(summaries as never, {} as never, ledger);
	return { service, summaries, ledgerRepository };
}

describe('AdminJobSummaryService', () => {
	it('builds a job summary from the ledger, as an installation row', async () => {
		const { service, summaries } = summariesOver(
			attempt(5, SKIPPED_OVERLAP),
			attempt(10, FAILED, RETRY),
			attempt(11, FAILED),
			attempt(60, FAILED),
			attempt(120, SUCCEEDED),
			attempt(20 * 24 * 60, FAILED)
		);

		const summary = await service.refresh(JOB, undefined, NOW);

		expect(summary).toEqual(
			expect.objectContaining({
				jobId: JOB,
				jobName: JOB,
				lastRunAt: minutesAgo(10),
				lastStatus: FAILED,
				lastDurationMs: 1_200,
				runs14d: 3,
				failures14d: 2,
				consecutiveFailures: 2
			})
		);
		expect(summaries.rows).toHaveLength(1);
		expect(summaries.rows[0]).toEqual(expect.objectContaining({ tenantId: null, organizationId: null }));
	});

	it('counts a run by its own attempts when it straddles the start of the 14 days', async () => {
		// One run failed just before the 14 days and its retry succeeded just after; another failed inside them.
		const windowStart = 14 * 24 * 60;
		const { service } = summariesOver(
			attempt(windowStart + 1, FAILED),
			attempt(windowStart - 1, SUCCEEDED, RETRY),
			attempt(60, FAILED)
		);

		const summary = await service.refresh(JOB, undefined, NOW);

		expect(summary).toEqual(expect.objectContaining({ runs14d: 1, failures14d: 1 }));
	});

	it('counts in the 14 days the runs that started in them, leaving out a run started earlier that ended inside', async () => {
		const windowStart = 14 * 24 * 60;
		const { service } = summariesOver(
			{ ...attempt(windowStart + 30, FAILED), finishedAt: minutesAgo(windowStart - 30) },
			attempt(60, SUCCEEDED)
		);

		const summary = await service.refresh(JOB, undefined, NOW);

		expect(summary).toEqual(expect.objectContaining({ runs14d: 1, failures14d: 0 }));
	});

	it('counts every failed run since the last success, past a hundred', async () => {
		const failedRuns = Array.from({ length: 101 }, (_value, index) => attempt(index + 1, FAILED));
		const { service } = summariesOver(attempt(500, SUCCEEDED), ...failedRuns);

		const summary = await service.refresh(JOB, undefined, NOW);

		expect(summary.consecutiveFailures).toBe(101);
	});

	it('neither counts nor ends the streak at a run in flight or cancelled', async () => {
		const { service } = summariesOver(
			attempt(1, RUNNING, RETRY),
			attempt(2, FAILED),
			attempt(3, CANCELLED),
			attempt(4, FAILED),
			attempt(5, SUCCEEDED),
			attempt(6, FAILED)
		);

		const summary = await service.refresh(JOB, undefined, NOW);

		expect(summary.consecutiveFailures).toBe(1);
	});

	it('counts a long streak by runs, each once whatever its retries, when the job never succeeded', async () => {
		const failedRuns = Array.from({ length: 60 }, (_value, index) => [
			attempt(2 * index + 2, FAILED),
			attempt(2 * index + 1, FAILED, RETRY)
		]).flat();
		const { service } = summariesOver(...failedRuns);

		const summary = await service.refresh(JOB, undefined, NOW);

		expect(summary.consecutiveFailures).toBe(60);
	});

	it('keeps what the declaring process stated until it states something else', async () => {
		const { service } = summariesOver(attempt(10, SUCCEEDED));
		const nextRunAt = new Date('2026-11-30T13:00:00.000Z');

		await service.refresh(
			JOB,
			{ jobId: JOB, jobName: 'Invoice reminders', ownerPlugin: 'core', schedule: '0 * * * *', nextRunAt },
			NOW
		);
		const later = await service.refresh(JOB, undefined, NOW);

		expect(later).toEqual(
			expect.objectContaining({
				jobName: 'Invoice reminders',
				ownerPlugin: 'core',
				scheduleDeclared: '0 * * * *',
				nextRunAt
			})
		);
	});

	it('updates the stored summary in place after a new run', async () => {
		const { service, summaries, ledgerRepository } = summariesOver(attempt(30, FAILED));
		const first = await service.refresh(JOB, undefined, NOW);
		ledgerRepository.seed(attempt(1, SUCCEEDED));

		const summary = await service.refresh(JOB, undefined, NOW);

		expect(first).toEqual(expect.objectContaining({ lastStatus: FAILED, consecutiveFailures: 1, runs14d: 1 }));
		expect(summaries.rows).toHaveLength(1);
		expect(summary).toEqual(expect.objectContaining({ lastStatus: SUCCEEDED, consecutiveFailures: 0, runs14d: 2 }));
	});

	it('summarises a job that never ran with no last run and nothing counted', async () => {
		const { service } = summariesOver();

		const summary = await service.refresh(JOB, { jobId: JOB, schedule: 'every:60000' }, NOW);

		expect(summary).toEqual(
			expect.objectContaining({
				jobName: JOB,
				scheduleDeclared: 'every:60000',
				lastRunAt: null,
				lastStatus: null,
				runs14d: 0,
				failures14d: 0,
				consecutiveFailures: 0
			})
		);
	});

	it('updates the summary another process inserted between its read and its insert', async () => {
		const { service, summaries } = summariesOver(attempt(10, SUCCEEDED));
		jest.spyOn(summaries, 'save').mockImplementationOnce(async () => {
			summaries.seed({ jobId: JOB, jobName: JOB, runs14d: 0, failures14d: 0, consecutiveFailures: 0 });
			throw new UniqueViolation('duplicate key value violates unique constraint');
		});

		const summary = await service.refresh(JOB, undefined, NOW);

		expect(summaries.rows).toHaveLength(1);
		expect(summary).toEqual(expect.objectContaining({ runs14d: 1, lastStatus: SUCCEEDED }));
	});

	it('refreshes every summarised job and every declared one', async () => {
		const { service } = summariesOver(attempt(10, SUCCEEDED));
		await service.refresh(JOB, undefined, NOW);

		const refreshed = await service.refreshAll([{ jobId: OTHER_JOB, schedule: '*/5 * * * *' }], NOW);

		expect(refreshed.map((summary) => summary.jobId).sort()).toEqual([JOB, OTHER_JOB]);
	});

	it('lists the installation summaries by job name', async () => {
		const { service, summaries } = summariesOver();
		summaries.seed(
			{ jobId: 'b', jobName: 'Outbox dispatch', tenantId: null },
			{ jobId: 'a', jobName: 'Invoice reminders', tenantId: null },
			{ jobId: 'c', jobName: 'A row of a tenant', tenantId: ACME }
		);

		const listed = await service.listSummaries();

		expect(listed.map((summary) => summary.jobName)).toEqual(['Invoice reminders', 'Outbox dispatch']);
		expect(listed[0]).not.toHaveProperty('tenantId');
	});
});

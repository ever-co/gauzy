jest.mock('@gauzy/core', () => jest.requireActual('../testing/job-services-core').jobServicesCore());

import { IJobExecution, JobExecutionStatus, JobTrigger } from '@gauzy/contracts';
import { InMemoryTypeOrmRepository } from '../testing/in-memory-typeorm.repository';
import { AdminJobLedgerService } from './admin-job-ledger.service';

const JOB = 'invoice-reminders';
const OTHER_JOB = 'outbox-dispatch';
const ACME = '7d4c1b20-0000-4000-8000-0000000000a1';
const NOW = new Date('2026-11-30T12:00:00.000Z');

const { SUCCEEDED, FAILED, CANCELLED, RUNNING, SKIPPED_OVERLAP } = JobExecutionStatus;
const { SCHEDULED, MANUAL, RETRY } = JobTrigger;

function minutesAgo(minutes: number): Date {
	return new Date(NOW.getTime() - minutes * 60_000);
}

function run(overrides: Partial<IJobExecution>): Partial<IJobExecution> {
	return {
		jobId: JOB,
		jobName: JOB,
		trigger: SCHEDULED,
		status: SUCCEEDED,
		attemptCount: 1,
		tenantId: null,
		organizationId: null,
		...overrides
	};
}

function ledgerOver(...rows: Partial<IJobExecution>[]) {
	const repository = new InMemoryTypeOrmRepository<IJobExecution>();
	repository.seed(...rows);
	const find = jest.spyOn(repository, 'find');
	const service = new AdminJobLedgerService(repository as never, {} as never);
	return { service, find };
}

describe('AdminJobLedgerService', () => {
	describe('paginateRuns', () => {
		it("reads every attempt of the job across the installation, newest first, without the caller's scope", async () => {
			const { service, find } = ledgerOver(
				run({ startedAt: minutesAgo(30), status: FAILED, lastError: 'SMTP refused' }),
				run({ startedAt: minutesAgo(10), trigger: JobTrigger.FAN_OUT, tenantId: ACME }),
				run({ startedAt: minutesAgo(20), jobId: OTHER_JOB, jobName: OTHER_JOB }),
				run({ startedAt: minutesAgo(5), status: SKIPPED_OVERLAP })
			);

			const page = await service.paginateRuns(JOB);

			expect(page.total).toBe(3);
			expect(page.items.map((item) => item.startedAt)).toEqual([minutesAgo(5), minutesAgo(10), minutesAgo(30)]);
			expect(page.items[2]).toEqual(
				expect.objectContaining({ jobId: JOB, status: FAILED, lastError: 'SMTP refused', attemptCount: 1 })
			);
			expect(page.items[1]).not.toHaveProperty('tenantId');
			expect(find.mock.calls[0][0].where).toEqual({ jobId: JOB });
		});

		it('narrows by status, trigger and start', async () => {
			const { service } = ledgerOver(
				run({ startedAt: minutesAgo(90), status: FAILED }),
				run({ startedAt: minutesAgo(40), status: FAILED, trigger: MANUAL }),
				run({ startedAt: minutesAgo(30), status: FAILED }),
				run({ startedAt: minutesAgo(20), status: SUCCEEDED })
			);

			const page = await service.paginateRuns(JOB, {
				status: FAILED,
				trigger: SCHEDULED,
				startedAfter: minutesAgo(60),
				startedBefore: NOW
			});

			expect(page.items.map((item) => item.startedAt)).toEqual([minutesAgo(30)]);
			expect(page.total).toBe(1);
		});

		it("keeps a page inside the ledger's bounds", async () => {
			const { service, find } = ledgerOver(run({ startedAt: minutesAgo(1) }));

			await service.paginateRuns(JOB, { limit: 0 });
			await service.paginateRuns(JOB, { limit: 9_000, offset: 20 });

			expect(find.mock.calls[0][0]).toEqual(expect.objectContaining({ take: 50, skip: 0 }));
			expect(find.mock.calls[1][0]).toEqual(expect.objectContaining({ take: 500, skip: 20 }));
		});
	});

	describe('findLiveRun', () => {
		it('answers the run in flight', async () => {
			const { service } = ledgerOver(run({ status: RUNNING, startedAt: new Date(NOW.getTime() - 10_000) }));

			expect(await service.findLiveRun(JOB, NOW)).toEqual(expect.objectContaining({ status: RUNNING }));
		});

		it('keeps a run without an end live past the staleness window, as a job may run longer than a minute', async () => {
			const { service } = ledgerOver(run({ status: RUNNING, startedAt: minutesAgo(2) }));

			expect(await service.findLiveRun(JOB, NOW)).toEqual(expect.objectContaining({ status: RUNNING }));
		});

		it('leaves out a run that has had no end for more than a day', async () => {
			const { service } = ledgerOver(run({ status: RUNNING, startedAt: minutesAgo(25 * 60) }));

			expect(await service.findLiveRun(JOB, NOW)).toBeNull();
		});

		it("leaves out another job's run and an ended run", async () => {
			const { service } = ledgerOver(
				run({ status: RUNNING, startedAt: NOW, jobId: OTHER_JOB }),
				run({ status: SUCCEEDED, startedAt: NOW })
			);

			expect(await service.findLiveRun(JOB, NOW)).toBeNull();
		});
	});

	describe('listFailedAttemptsSince', () => {
		const failed = (id: string, startedAt: Date, finishedAt: Date, overrides: Partial<IJobExecution> = {}) =>
			run({ id, startedAt, finishedAt, status: FAILED, ...overrides });
		const attempts = () =>
			ledgerOver(
				failed('before', minutesAgo(40), minutesAgo(30)),
				failed('read', minutesAgo(25), minutesAgo(20)),
				failed('retry', minutesAgo(21), minutesAgo(20), { trigger: RETRY, attemptCount: 2 }),
				failed('other-tenant', minutesAgo(50), minutesAgo(15), { tenantId: 'globex' }),
				failed('started-days-before', minutesAgo(3 * 24 * 60), minutesAgo(12)),
				run({ id: 'succeeded', startedAt: minutesAgo(11), finishedAt: minutesAgo(10), status: SUCCEEDED }),
				failed('other-job', minutesAgo(6), minutesAgo(5), { jobId: OTHER_JOB }),
				failed('latest', minutesAgo(2), minutesAgo(1))
			);

		it("reads the job's failed attempts that ended since the instant, first ended first, past those already read", async () => {
			const read = await attempts().service.listFailedAttemptsSince(JOB, minutesAgo(20), 10, ['read']);

			expect(read.map((attempt) => attempt.id)).toEqual(['retry', 'other-tenant', 'latest']);
		});

		it('reads at most the number of attempts asked for, the first ended ones', async () => {
			const read = await attempts().service.listFailedAttemptsSince(JOB, minutesAgo(60), 2);

			expect(read.map((attempt) => attempt.id)).toEqual(['before', 'read']);
		});
	});

	describe('history reads', () => {
		const history = () =>
			ledgerOver(
				run({ startedAt: minutesAgo(5), status: SKIPPED_OVERLAP }),
				run({ startedAt: minutesAgo(10), status: FAILED, trigger: RETRY, attemptCount: 2 }),
				run({ startedAt: minutesAgo(11), status: FAILED }),
				run({ startedAt: minutesAgo(20), status: SUCCEEDED, trigger: RETRY, attemptCount: 2 }),
				run({ startedAt: minutesAgo(21), status: FAILED }),
				run({ startedAt: minutesAgo(30), status: CANCELLED }),
				run({ startedAt: minutesAgo(15 * 24 * 60), status: FAILED }),
				run({ startedAt: minutesAgo(12), status: FAILED, jobId: OTHER_JOB })
			);
		const since = minutesAgo(14 * 24 * 60);

		it('counts the runs that finished their first attempt, each once', async () => {
			expect(await history().service.countRunsSince(JOB, since)).toBe(3);
		});

		it('counts the failed attempts and the retries that ran', async () => {
			const { service } = history();

			expect(await service.countFailedAttemptsSince(JOB, since)).toBe(3);
			expect(await service.countRetriesSince(JOB, since)).toBe(2);
		});

		it('reads the newest attempt that ran, a skipped tick aside', async () => {
			const latest = await history().service.findLatestAttempt(JOB);

			expect(latest).toEqual(expect.objectContaining({ startedAt: minutesAgo(10), trigger: RETRY }));
		});

		it('says whether the job has any row at all', async () => {
			const { service } = history();

			expect(await service.hasRuns(JOB)).toBe(true);
			expect(await service.hasRuns('never-registered')).toBe(false);
		});
	});
});

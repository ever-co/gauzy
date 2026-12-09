jest.mock('@gauzy/core', () => jest.requireActual('../testing/job-services-core').jobServicesCore());

import { HttpStatus } from '@nestjs/common';
import { AdminJobRunRequestStatus, IJobExecution, JobExecutionStatus, JobTrigger } from '@gauzy/contracts';
import { ApiErrorCode, ApiException } from '@gauzy/core';
import { InMemoryTypeOrmRepository } from '../testing/in-memory-typeorm.repository';
import { AdminJobControl } from './admin-job-control.entity';
import { AdminJobControlService } from './admin-job-control.service';
import { AdminJobLedgerService } from './admin-job-ledger.service';
import { AdminJobRunRequest } from './admin-job-run-request.entity';
import { AdminJobRunRequestService } from './admin-job-run-request.service';
import { AdminJobSummary } from './admin-job-summary.entity';
import { AdminJobSummaryService } from './admin-job-summary.service';
import { AdminJobsService, jobIdOf } from './admin-jobs.service';

const INVOICES = 'invoice-reminders';
const OUTBOX = 'outbox-dispatch';
const BACKUPS = 'backup-sweep';
const NEVER = 'never-registered';
const MARIE = '6f1c2a40-0000-4000-8000-000000000001';

function installation() {
	const ledgerRows = new InMemoryTypeOrmRepository<IJobExecution>();
	const summaryRows = new InMemoryTypeOrmRepository<AdminJobSummary>([['jobId']]);
	const controlRows = new InMemoryTypeOrmRepository<AdminJobControl>([['jobId']]);
	const requestRows = new InMemoryTypeOrmRepository<AdminJobRunRequest>();
	const ledger = new AdminJobLedgerService(ledgerRows as never, {} as never);
	const summaries = new AdminJobSummaryService(summaryRows as never, {} as never, ledger);
	const controls = new AdminJobControlService(controlRows as never, {} as never);
	const runRequests = new AdminJobRunRequestService(requestRows as never, {} as never, ledger);
	const service = new AdminJobsService(summaries, controls, runRequests, ledger);
	return { service, ledgerRows, summaryRows, controlRows, requestRows };
}

/** The status and code a call was refused with. */
async function refusalOf(attempt: Promise<unknown>) {
	try {
		await attempt;
	} catch (error) {
		const refusal = error as ApiException;
		return { status: refusal.getStatus(), code: refusal.code };
	}
	throw new Error('The call was accepted.');
}

describe('AdminJobsService', () => {
	it('lists the summarised jobs by name, then the jobs only controlled, each with its control and pending request', async () => {
		const { service, summaryRows, controlRows, requestRows } = installation();
		summaryRows.seed(
			{ jobId: OUTBOX, jobName: 'Outbox dispatch', runs14d: 4, tenantId: null },
			{ jobId: INVOICES, jobName: 'Invoice reminders', runs14d: 2, tenantId: null }
		);
		controlRows.seed(
			{ jobId: OUTBOX, paused: true, reason: 'Provider outage', version: 3, tenantId: null },
			{ jobId: BACKUPS, paused: true, version: 1, tenantId: null }
		);
		requestRows.seed({ jobId: INVOICES, status: AdminJobRunRequestStatus.PENDING, tenantId: null });

		const jobs = await service.listJobs();

		expect(jobs.map((job) => job.jobId)).toEqual([INVOICES, OUTBOX, BACKUPS]);
		expect(jobs[0].control).toEqual(expect.objectContaining({ paused: false, version: 0 }));
		expect(jobs[0].pendingRunRequest).toEqual(
			expect.objectContaining({ status: AdminJobRunRequestStatus.PENDING })
		);
		expect(jobs[1].control).toEqual(
			expect.objectContaining({ paused: true, version: 3, reason: 'Provider outage' })
		);
		expect(jobs[2].summary).toBeNull();
	});

	it('reads a job the ledger records but no summary holds yet', async () => {
		const { service, ledgerRows } = installation();
		ledgerRows.seed({
			jobId: INVOICES,
			jobName: INVOICES,
			status: JobExecutionStatus.SUCCEEDED,
			trigger: JobTrigger.SCHEDULED,
			startedAt: new Date(),
			tenantId: null
		});

		const job = await service.findJob(INVOICES);

		expect(job).toEqual(expect.objectContaining({ jobId: INVOICES, summary: null, pendingRunRequest: null }));
		expect((await service.listRuns(INVOICES, {})).total).toBe(1);
	});

	it('names the operator on a manual run their request started, and nobody on the other runs', async () => {
		const { service, ledgerRows, requestRows } = installation();
		const [scheduled, manual] = ledgerRows.seed(
			{
				jobId: INVOICES,
				jobName: INVOICES,
				status: JobExecutionStatus.SUCCEEDED,
				trigger: JobTrigger.SCHEDULED,
				startedAt: new Date(Date.now() - 60_000),
				tenantId: null
			},
			{
				jobId: INVOICES,
				jobName: INVOICES,
				status: JobExecutionStatus.SUCCEEDED,
				trigger: JobTrigger.MANUAL,
				startedAt: new Date(),
				tenantId: null
			}
		);
		requestRows.seed({
			jobId: INVOICES,
			requestedById: MARIE,
			status: AdminJobRunRequestStatus.DONE,
			executionId: manual.id as string,
			tenantId: null
		});

		const page = await service.listRuns(INVOICES, {});

		expect(page.items.map((run) => [run.id, run.requestedById])).toEqual([
			[manual.id, MARIE],
			[scheduled.id, null]
		]);
	});

	it('answers 404 for a job the installation knows nothing of, and writes nothing for it', async () => {
		const { service, controlRows, requestRows } = installation();

		expect(await refusalOf(service.findJob(NEVER))).toEqual({
			status: HttpStatus.NOT_FOUND,
			code: ApiErrorCode.RESOURCE_NOT_FOUND
		});
		expect(await refusalOf(service.listRuns(NEVER, {}))).toEqual(expect.objectContaining({ status: 404 }));
		expect(await refusalOf(service.changeControl(NEVER, { paused: true, reason: 'x', version: 0 }, MARIE))).toEqual(
			expect.objectContaining({ status: 404 })
		);
		expect(await refusalOf(service.requestRun(NEVER, MARIE))).toEqual(expect.objectContaining({ status: 404 }));
		expect(controlRows.rows).toEqual([]);
		expect(requestRows.rows).toEqual([]);
	});

	it('pauses and runs a summarised job for the operator', async () => {
		const { service, summaryRows } = installation();
		summaryRows.seed({ jobId: OUTBOX, jobName: 'Outbox dispatch', tenantId: null });

		const control = await service.changeControl(
			OUTBOX,
			{ paused: true, reason: 'Provider outage', version: 0 },
			MARIE
		);
		const request = await service.requestRun(OUTBOX, MARIE);

		expect(control).toEqual(expect.objectContaining({ paused: true, changedById: MARIE, version: 1 }));
		expect(request).toEqual(expect.objectContaining({ jobId: OUTBOX, requestedById: MARIE }));
	});
});

describe('jobIdOf', () => {
	it('trims a job id from a path', () => {
		expect(jobIdOf('  invoice-reminders ')).toBe('invoice-reminders');
	});

	it.each(['', '   ', 'x'.repeat(129)])('refuses %p with 400', (value) => {
		expect(() => jobIdOf(value)).toThrow(ApiException);
	});
});

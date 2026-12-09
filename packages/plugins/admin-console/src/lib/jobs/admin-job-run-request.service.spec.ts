jest.mock('@gauzy/core', () => jest.requireActual('../testing/job-services-core').jobServicesCore());

import { HttpStatus } from '@nestjs/common';
import { AdminJobRunRequestStatus, IJobExecution, JobExecutionStatus, JobTrigger } from '@gauzy/contracts';
import { ApiErrorCode, ApiException } from '@gauzy/core';
import { InMemoryTypeOrmRepository } from '../testing/in-memory-typeorm.repository';
import { AdminJobLedgerService } from './admin-job-ledger.service';
import { AdminJobRunRequest } from './admin-job-run-request.entity';
import { AdminJobRunRequestService } from './admin-job-run-request.service';

const JOB = 'outbox-dispatch';
const OTHER_JOB = 'invoice-reminders';
const MARIE = '6f1c2a40-0000-4000-8000-000000000001';
const PAUL = '6f1c2a40-0000-4000-8000-000000000002';
const NOW = new Date('2026-11-30T12:00:00.000Z');

const { PENDING, TAKEN, DONE, REFUSED } = AdminJobRunRequestStatus;

function running(startedAt: Date): Partial<IJobExecution> {
	return {
		jobId: JOB,
		jobName: JOB,
		trigger: JobTrigger.SCHEDULED,
		status: JobExecutionStatus.RUNNING,
		attemptCount: 1,
		startedAt,
		tenantId: null
	};
}

/** The table's rule: one live pending request per job (`UQ_admin_job_run_request_pending`). */
const ONE_PENDING_REQUEST_PER_JOB = {
	columns: ['jobId'],
	covers: (row: Record<string, unknown>) => row.status === PENDING && !row.deletedAt
};

function requestsOver(options: { ledger?: Partial<IJobExecution>[]; requests?: Partial<AdminJobRunRequest>[] } = {}) {
	const ledgerRepository = new InMemoryTypeOrmRepository<IJobExecution>();
	ledgerRepository.seed(...(options.ledger ?? []));
	const repository = new InMemoryTypeOrmRepository<AdminJobRunRequest>([ONE_PENDING_REQUEST_PER_JOB]);
	repository.seed(...(options.requests ?? []));
	const ledger = new AdminJobLedgerService(ledgerRepository as never, {} as never);
	const service = new AdminJobRunRequestService(repository as never, {} as never, ledger);
	return { service, repository };
}

/** The status, code and details a request was refused with. */
async function refusalOf(attempt: Promise<unknown>) {
	try {
		await attempt;
	} catch (error) {
		const refusal = error as ApiException;
		return { status: refusal.getStatus(), code: refusal.code, details: refusal.details };
	}
	throw new Error('The request was accepted.');
}

describe('AdminJobRunRequestService', () => {
	it('writes a pending request with its requester, as an installation row', async () => {
		const { service, repository } = requestsOver();

		const request = await service.request(JOB, MARIE, NOW);

		expect(request).toEqual(expect.objectContaining({ jobId: JOB, status: PENDING, requestedById: MARIE }));
		expect(repository.rows).toEqual([expect.objectContaining({ tenantId: null, organizationId: null })]);
	});

	it('refuses a request with 409 while a run of the job is in flight, naming the run', async () => {
		const { service, repository } = requestsOver({ ledger: [running(new Date(NOW.getTime() - 5_000))] });

		const refusal = await refusalOf(service.request(JOB, MARIE, NOW));

		expect(refusal).toEqual({
			status: HttpStatus.CONFLICT,
			code: ApiErrorCode.JOB_EXECUTION_ALREADY_RUNNING,
			details: { executionId: expect.any(String) }
		});
		expect(repository.rows).toEqual([]);
	});

	it('refuses a request while a run started five minutes ago has not ended', async () => {
		const { service } = requestsOver({ ledger: [running(new Date(NOW.getTime() - 5 * 60_000))] });

		const refusal = await refusalOf(service.request(JOB, MARIE, NOW));

		expect(refusal).toEqual(expect.objectContaining({ status: HttpStatus.CONFLICT }));
	});

	it('accepts a request when the only running row has had no end for more than a day', async () => {
		const { service } = requestsOver({ ledger: [running(new Date(NOW.getTime() - 25 * 60 * 60_000))] });

		await expect(service.request(JOB, MARIE, NOW)).resolves.toEqual(expect.objectContaining({ status: PENDING }));
	});

	it('refuses a request with 409 while another request of the job waits', async () => {
		const { service, repository } = requestsOver({
			requests: [{ jobId: JOB, status: PENDING, requestedById: MARIE, tenantId: null }]
		});

		const refusal = await refusalOf(service.request(JOB, PAUL, NOW));

		expect(refusal).toEqual({
			status: HttpStatus.CONFLICT,
			code: ApiErrorCode.JOB_EXECUTION_ALREADY_RUNNING,
			details: { runRequestId: repository.rows[0].id }
		});
		expect(repository.rows).toHaveLength(1);
	});

	it("is not held back by requests already taken, done or refused, nor by another job's", async () => {
		const { service } = requestsOver({
			requests: [
				{ jobId: JOB, status: TAKEN, tenantId: null },
				{ jobId: JOB, status: DONE, tenantId: null },
				{ jobId: JOB, status: REFUSED, tenantId: null },
				{ jobId: OTHER_JOB, status: PENDING, tenantId: null }
			]
		});

		await expect(service.request(JOB, PAUL, NOW)).resolves.toEqual(expect.objectContaining({ status: PENDING }));
	});

	it('refuses the later of two requests written at once, so one run is requested', async () => {
		const { service, repository } = requestsOver();
		const save = repository.save.bind(repository);
		jest.spyOn(repository, 'save').mockImplementationOnce(async (entity) => {
			repository.seed({
				jobId: JOB,
				status: PENDING,
				requestedById: MARIE,
				tenantId: null,
				createdAt: new Date(Date.now() - 1_000)
			});
			return save(entity);
		});

		const refusal = await refusalOf(service.request(JOB, PAUL, NOW));

		const marie = repository.rows.find((row) => row.requestedById === MARIE);
		expect(refusal).toEqual(
			expect.objectContaining({ status: HttpStatus.CONFLICT, details: { runRequestId: marie.id } })
		);
		expect(repository.rows).toEqual([expect.objectContaining({ requestedById: MARIE, status: PENDING })]);
	});

	it('refuses the second of two requests with the same creation instant, whatever their ids', async () => {
		const { service, repository } = requestsOver();
		const sameSecond = new Date('2026-11-30T11:59:59.000Z');
		const save = repository.save.bind(repository);
		jest.spyOn(repository, 'save').mockImplementationOnce(async (entity) => {
			// Marie's request was written and answered first; Paul's has the same instant and an id that sorts first.
			repository.seed({
				id: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
				jobId: JOB,
				status: PENDING,
				requestedById: MARIE,
				tenantId: null,
				createdAt: sameSecond
			});
			return save({ ...entity, id: '00000000-0000-4000-8000-000000000000', createdAt: sameSecond });
		});

		const refusal = await refusalOf(service.request(JOB, PAUL, NOW));

		expect(refusal).toEqual(
			expect.objectContaining({
				status: HttpStatus.CONFLICT,
				details: { runRequestId: 'ffffffff-ffff-4fff-8fff-ffffffffffff' }
			})
		);
		expect(repository.rows.filter((row) => row.status === PENDING)).toHaveLength(1);
	});

	it('lists the requests no process has taken yet', async () => {
		const { service } = requestsOver({
			requests: [
				{ jobId: JOB, status: PENDING, tenantId: null },
				{ jobId: OTHER_JOB, status: TAKEN, tenantId: null }
			]
		});

		expect((await service.listPending()).map((request) => request.jobId)).toEqual([JOB]);
		expect(await service.findPending(OTHER_JOB)).toBeNull();
		expect(await service.findPending(JOB)).toEqual(expect.objectContaining({ status: PENDING }));
	});
});

describe('AdminJobRunRequestService: taking a request', () => {
	const NODE_A = 'worker-a:41';
	const NODE_B = 'worker-b:42';
	const RUN = '7a2d0c10-0000-4000-8000-000000000001';

	it('takes a pending request for the process that runs it, naming the process', async () => {
		const { service, repository } = requestsOver({ requests: [{ jobId: JOB, status: PENDING, tenantId: null }] });

		await expect(service.take(repository.rows[0].id as string, NODE_A)).resolves.toBe(true);

		expect(repository.rows[0]).toEqual(expect.objectContaining({ status: TAKEN, takenByNode: NODE_A }));
	});

	it('answers false to the second of two processes that read the request pending, and keeps the first one', async () => {
		const { service, repository } = requestsOver({ requests: [{ jobId: JOB, status: PENDING, tenantId: null }] });
		const [pendingForA] = await service.listPending();
		const [pendingForB] = await service.listPending();

		const taken = await Promise.all([service.take(pendingForA.id, NODE_A), service.take(pendingForB.id, NODE_B)]);

		expect(taken).toEqual([true, false]);
		expect(repository.rows[0]).toEqual(expect.objectContaining({ status: TAKEN, takenByNode: NODE_A }));
	});

	it('leaves a request that is no longer pending alone', async () => {
		const { service, repository } = requestsOver({ requests: [{ jobId: JOB, status: DONE, tenantId: null }] });

		await expect(service.take(repository.rows[0].id as string, NODE_A)).resolves.toBe(false);

		expect(repository.rows[0]).toEqual(expect.objectContaining({ status: DONE }));
		expect(repository.rows[0].takenByNode).toBeUndefined();
	});

	it('bounds the process name to the column', async () => {
		const { service, repository } = requestsOver({ requests: [{ jobId: JOB, status: PENDING, tenantId: null }] });

		await service.take(repository.rows[0].id as string, `${'h'.repeat(200)}:7`);

		expect(String(repository.rows[0].takenByNode)).toHaveLength(128);
	});

	it('records the run a taken request started, once', async () => {
		const { service, repository } = requestsOver({ requests: [{ jobId: JOB, status: TAKEN, tenantId: null }] });
		const id = repository.rows[0].id as string;

		await expect(service.settle(id, { status: DONE, executionId: RUN })).resolves.toBe(true);
		await expect(service.settle(id, { status: REFUSED, executionId: null })).resolves.toBe(false);

		expect(repository.rows[0]).toEqual(expect.objectContaining({ status: DONE, executionId: RUN }));
	});

	it('gives a request back, pending, only to the process that took it, and only while it is taken', async () => {
		const { service, repository } = requestsOver({ requests: [{ jobId: JOB, status: PENDING, tenantId: null }] });
		const id = repository.rows[0].id as string;
		await service.take(id, NODE_A);

		await expect(service.giveBack(id, NODE_B)).resolves.toBe(false);
		await expect(service.giveBack(id, NODE_A)).resolves.toBe(true);
		await expect(service.giveBack(id, NODE_A)).resolves.toBe(false);

		expect(repository.rows[0]).toEqual(expect.objectContaining({ status: PENDING, takenByNode: null }));
		expect((await service.listPending()).map((request) => request.id)).toEqual([id]);
	});
});

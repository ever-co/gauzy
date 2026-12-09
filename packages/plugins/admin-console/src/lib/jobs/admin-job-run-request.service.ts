import { HttpStatus, Injectable } from '@nestjs/common';
import { FindOptionsOrder, In, IsNull } from 'typeorm';
import { AdminJobRunRequestStatus, ID } from '@gauzy/contracts';
import { ApiErrorCode, ApiException, CrudService } from '@gauzy/core';
import { oneRowWritten } from '../common/one-row-written';
import { AdminJobLedgerService } from './admin-job-ledger.service';
import { AdminJobRunRequest } from './admin-job-run-request.entity';
import { IAdminJobRunRequestOutcome, IAdminJobRunRequestView } from './admin-jobs.types';
import { MikroOrmAdminJobRunRequestRepository } from './repository/mikro-orm-admin-job-run-request.repository';
import { TypeOrmAdminJobRunRequestRepository } from './repository/type-orm-admin-job-run-request.repository';

const OLDEST_FIRST = { createdAt: 'ASC', id: 'ASC' } as FindOptionsOrder<AdminJobRunRequest>;

/** The longest process name the request's `takenByNode` holds. */
const NODE_ID_LENGTH = 128;

function runInFlight(jobId: string, executionId: ID): ApiException {
	return new ApiException(
		HttpStatus.CONFLICT,
		ApiErrorCode.JOB_EXECUTION_ALREADY_RUNNING,
		`Job "${jobId}" is running now as run ${executionId}: wait for it to finish before you run it again.`,
		{ executionId }
	);
}

function runAlreadyRequested(jobId: string, runRequestId: ID): ApiException {
	return new ApiException(
		HttpStatus.CONFLICT,
		ApiErrorCode.JOB_EXECUTION_ALREADY_RUNNING,
		`A run of job "${jobId}" is already requested and waits for the process that holds the job.`,
		{ runRequestId }
	);
}

/** A stored request in the shape the jobs pages read. */
export function toAdminJobRunRequestView(row: AdminJobRunRequest): IAdminJobRunRequestView {
	return {
		id: row.id,
		jobId: row.jobId,
		status: row.status,
		requestedById: row.requestedById ?? null,
		takenByNode: row.takenByNode ?? null,
		executionId: row.executionId ?? null,
		createdAt: row.createdAt,
		updatedAt: row.updatedAt
	};
}

/**
 * The operators' requests to run a job now. A request is written `PENDING`; the process that holds the job takes
 * it and runs the job with the trigger "manual" and the operator's name.
 *
 * A job runs once at a time: a request is refused with 409 while a run of the job is in flight or another request
 * of it waits. The table holds one pending request per job (`UQ_admin_job_run_request_pending`), so of two requests
 * written at once the second is refused too, whatever their creation instants.
 *
 * The request rows are the installation's: no tenant, no organization, read only through the operator's routes.
 */
@Injectable()
export class AdminJobRunRequestService extends CrudService<AdminJobRunRequest> {
	constructor(
		readonly typeOrmAdminJobRunRequestRepository: TypeOrmAdminJobRunRequestRepository,
		readonly mikroOrmAdminJobRunRequestRepository: MikroOrmAdminJobRunRequestRepository,
		private readonly ledger: AdminJobLedgerService
	) {
		super(typeOrmAdminJobRunRequestRepository, mikroOrmAdminJobRunRequestRepository);
	}

	/** Every request no process has taken yet, oldest first. */
	async listPending(): Promise<IAdminJobRunRequestView[]> {
		const rows = await this.find({
			where: { status: AdminJobRunRequestStatus.PENDING, tenantId: IsNull() },
			order: OLDEST_FIRST
		});
		return rows.map(toAdminJobRunRequestView);
	}

	/** The job's request no process has taken yet, when there is one. */
	async findPending(jobId: string): Promise<IAdminJobRunRequestView | null> {
		const [oldest] = await this.findPendingRows(jobId);
		if (!oldest) {
			return null;
		}
		return toAdminJobRunRequestView(oldest);
	}

	/**
	 * Asks for a run of the job now.
	 *
	 * @param jobId The job.
	 * @param requestedById Who asks.
	 * @param now The instant the ledger's staleness window ends at.
	 * @returns The request, `PENDING`.
	 * @throws ApiException 409 `JOB_EXECUTION_ALREADY_RUNNING` while a run of the job is in flight or another request
	 * of it waits.
	 */
	async request(jobId: string, requestedById: ID | null, now: Date = new Date()): Promise<IAdminJobRunRequestView> {
		await this.assertNothingLive(jobId, now);
		const written = await this.writePending(jobId, requestedById);
		return toAdminJobRunRequestView(written);
	}

	/**
	 * Who asked for each of the runs: the operator of the request that started it.
	 *
	 * @param executionIds The ledger rows.
	 * @returns The requester of each row a request started; a row no request started is absent.
	 */
	async requestersOf(executionIds: ID[]): Promise<Map<ID, ID | null>> {
		if (executionIds.length === 0) {
			return new Map();
		}
		const rows = await this.find({ where: { executionId: In(executionIds), tenantId: IsNull() } });
		return new Map(rows.map((row) => [row.executionId, row.requestedById ?? null]));
	}

	/**
	 * Takes a pending request for the process that will run it.
	 *
	 * The status is compared and set in one statement, so of two processes that read the same pending request and
	 * take it at once, exactly one is answered true: the request runs once whatever the number of processes.
	 *
	 * @param requestId The request.
	 * @param nodeId The process taking it, named as its runs name it.
	 * @returns True when this call took the request; false when another process took it first, or it is no longer
	 * pending.
	 */
	async take(requestId: ID, nodeId: string): Promise<boolean> {
		const result = await this.update(
			{ id: requestId, status: AdminJobRunRequestStatus.PENDING, tenantId: IsNull() },
			{ status: AdminJobRunRequestStatus.TAKEN, takenByNode: nodeId.slice(0, NODE_ID_LENGTH) }
		);
		return oneRowWritten(result);
	}

	/**
	 * Gives back a request this process took and did not run, because the job started running here meanwhile: it is
	 * pending again, for a later pass to take once that run is over.
	 *
	 * @param requestId The request, `TAKEN`.
	 * @param nodeId The process that took it, named as it took it.
	 * @returns True when the request was still taken by this process and is pending again.
	 */
	async giveBack(requestId: ID, nodeId: string): Promise<boolean> {
		const result = await this.update(
			{
				id: requestId,
				status: AdminJobRunRequestStatus.TAKEN,
				takenByNode: nodeId.slice(0, NODE_ID_LENGTH),
				tenantId: IsNull()
			},
			{ status: AdminJobRunRequestStatus.PENDING, takenByNode: null }
		);
		return oneRowWritten(result);
	}

	/**
	 * Records what became of a request this process took: the run it started, or the skipped tick that refused it.
	 *
	 * @param requestId The request, `TAKEN`.
	 * @param outcome `DONE` or `REFUSED`, and the ledger row.
	 * @returns True when the request was still taken and now records the outcome.
	 */
	async settle(requestId: ID, outcome: IAdminJobRunRequestOutcome): Promise<boolean> {
		const result = await this.update(
			{ id: requestId, status: AdminJobRunRequestStatus.TAKEN, tenantId: IsNull() },
			{ status: outcome.status, executionId: outcome.executionId }
		);
		return oneRowWritten(result);
	}

	private async assertNothingLive(jobId: string, now: Date): Promise<void> {
		const live = await this.ledger.findLiveRun(jobId, now);
		if (live) {
			throw runInFlight(jobId, live.id);
		}
		const [waiting] = await this.findPendingRows(jobId);
		if (waiting) {
			throw runAlreadyRequested(jobId, waiting.id);
		}
	}

	/** Writes the pending request; when another request of the job was written meanwhile, refuses this one. */
	private async writePending(jobId: string, requestedById: ID | null): Promise<AdminJobRunRequest> {
		try {
			return await this.create({
				jobId,
				requestedById,
				status: AdminJobRunRequestStatus.PENDING,
				tenantId: null,
				organizationId: null
			});
		} catch (error) {
			const [waiting] = await this.findPendingRows(jobId);
			if (!waiting) {
				throw error;
			}
			throw runAlreadyRequested(jobId, waiting.id);
		}
	}

	private async findPendingRows(jobId: string): Promise<AdminJobRunRequest[]> {
		return this.find({
			where: { jobId, status: AdminJobRunRequestStatus.PENDING, tenantId: IsNull() },
			order: OLDEST_FIRST
		});
	}
}

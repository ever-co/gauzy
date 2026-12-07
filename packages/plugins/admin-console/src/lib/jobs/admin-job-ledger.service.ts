import { Injectable } from '@nestjs/common';
import { FindOptionsOrder, FindOptionsWhere, In, MoreThanOrEqual, Not } from 'typeorm';
import { ID, IJobExecution, IPagination, JobExecutionStatus, JobTrigger } from '@gauzy/contracts';
import {
	CrudService,
	JobExecution,
	JobExecutionService,
	jobExecutionWhere,
	MikroOrmJobExecutionRepository,
	TypeOrmJobExecutionRepository
} from '@gauzy/core';
import { IAdminJobRun, IAdminJobRunsFilter } from './admin-jobs.types';
import { ATTEMPT_STATUSES, failedRunsOf, FINISHED_STATUSES, FIRST_ATTEMPT_TRIGGERS } from './job-run-history';

const NEWEST_FIRST = { startedAt: 'DESC' } as FindOptionsOrder<JobExecution>;
const OLDEST_FIRST = { startedAt: 'ASC' } as FindOptionsOrder<JobExecution>;
const FIRST_ENDED_FIRST = { finishedAt: 'ASC', id: 'ASC' } as FindOptionsOrder<JobExecution>;

/** How long an attempt with no end recorded counts as a run in flight. */
export const LIVE_RUN_BOUND_MS = 24 * 60 * 60 * 1000;

/** The oldest instant, for a job that never succeeded. */
const EPOCH = new Date(0);

/** A page size inside the ledger's own bounds. */
function pageSizeOf(limit?: number): number {
	const stated = Number.isFinite(limit) && limit > 0;
	if (!stated) {
		return JobExecutionService.DEFAULT_PAGE_SIZE;
	}
	return Math.min(Math.floor(limit), JobExecutionService.MAX_PAGE_SIZE);
}

function offsetOf(offset?: number): number {
	const stated = Number.isFinite(offset) && offset > 0;
	if (!stated) {
		return 0;
	}
	return Math.floor(offset);
}

/** A ledger row without its scope columns. */
export function toAdminJobRun(row: IJobExecution): IAdminJobRun {
	return {
		id: row.id,
		jobId: row.jobId,
		jobName: row.jobName,
		trigger: row.trigger,
		status: row.status,
		attemptCount: row.attemptCount,
		startedAt: row.startedAt,
		finishedAt: row.finishedAt,
		durationMs: row.durationMs,
		nodeId: row.nodeId,
		lastError: row.lastError,
		metadata: row.metadata
	};
}

/**
 * The operator's reads of the run ledger.
 *
 * Across the installation, on purpose: the ledger's own service scopes every read to the caller's tenant, while
 * the scheduler writes its rows with no tenant, so read through it a page of the operator would hold none of them.
 * These reads state no scope and serve only the installation routes, which the operator guard keeps for the
 * operator. They go through the ledger's repositories, as its module provides them for such a read.
 */
@Injectable()
export class AdminJobLedgerService extends CrudService<JobExecution> {
	constructor(
		readonly typeOrmJobExecutionRepository: TypeOrmJobExecutionRepository,
		readonly mikroOrmJobExecutionRepository: MikroOrmJobExecutionRepository
	) {
		super(typeOrmJobExecutionRepository, mikroOrmJobExecutionRepository);
	}

	/**
	 * A page of a job's attempts, newest first.
	 *
	 * @param jobId The job.
	 * @param filter Optional narrowing by status, trigger and start.
	 * @returns The page and the total the filter selects.
	 */
	async paginateRuns(jobId: string, filter: IAdminJobRunsFilter = {}): Promise<IPagination<IAdminJobRun>> {
		const where = jobExecutionWhere({ ...filter, jobId });
		const rows = await this.find({
			where,
			order: NEWEST_FIRST,
			take: pageSizeOf(filter.limit),
			skip: offsetOf(filter.offset)
		});
		const total = await this.count({ where });
		return { items: rows.map(toAdminJobRun), total };
	}

	/** Whether the ledger holds any row of the job. */
	async hasRuns(jobId: string): Promise<boolean> {
		const rows = await this.find({ where: { jobId }, take: 1 });
		return rows.length > 0;
	}

	/** The job's newest attempt, running or ended, skipped ticks aside. */
	async findLatestAttempt(jobId: string): Promise<IJobExecution | null> {
		const [latest] = await this.listRecentAttempts(jobId, 1);
		return latest ?? null;
	}

	/**
	 * The job's latest attempts, newest first, skipped ticks aside.
	 *
	 * @param jobId The job.
	 * @param limit How many attempts to read.
	 */
	async listRecentAttempts(jobId: string, limit: number): Promise<IJobExecution[]> {
		return this.find({
			where: { jobId, status: In([...ATTEMPT_STATUSES]) },
			order: NEWEST_FIRST,
			take: limit
		});
	}

	/**
	 * The job's failed attempts that ended at or after the instant, first ended first. Runs of one job for two tenants
	 * may overlap, so one that started earlier can end later: the read goes by the end. It reads the runs started at
	 * most {@link LIVE_RUN_BOUND_MS} before the instant, the longest a run counts as live, so the job and start index
	 * bounds it.
	 *
	 * @param jobId The job.
	 * @param since The earliest end read.
	 * @param limit How many attempts to read.
	 * @param passedIds Attempts to leave out: those already read, so that a page of attempts that all ended at one
	 * instant is followed by the next ones.
	 */
	async listFailedAttemptsSince(
		jobId: string,
		since: Date,
		limit: number,
		passedIds: ID[] = []
	): Promise<IJobExecution[]> {
		const startedSince = new Date(since.getTime() - LIVE_RUN_BOUND_MS);
		const where: FindOptionsWhere<JobExecution> = {
			jobId,
			status: JobExecutionStatus.FAILED,
			startedAt: MoreThanOrEqual(startedSince),
			finishedAt: MoreThanOrEqual(since)
		};
		if (passedIds.length > 0) {
			where.id = Not(In(passedIds));
		}
		return this.find({ where, order: FIRST_ENDED_FIRST, take: limit });
	}

	/** The job's runs that started at or after the instant and whose first attempt has ended: each run counted once. */
	async countRunsSince(jobId: string, since: Date): Promise<number> {
		return this.countSince(jobId, since, {
			status: In([...FINISHED_STATUSES]),
			trigger: In([...FIRST_ATTEMPT_TRIGGERS])
		});
	}

	/** The job's attempts that failed since the instant. */
	async countFailedAttemptsSince(jobId: string, since: Date): Promise<number> {
		return this.countSince(jobId, since, { status: JobExecutionStatus.FAILED });
	}

	/** The job's retries that ran, or are running, since the instant. */
	async countRetriesSince(jobId: string, since: Date): Promise<number> {
		return this.countSince(jobId, since, { status: In([...ATTEMPT_STATUSES]), trigger: JobTrigger.RETRY });
	}

	/**
	 * How many of the job's runs that started at or after the instant ended failed: each run once, by its last
	 * attempt.
	 *
	 * The ledger links no attempt to its run, so the count rests on two facts. The runs of a job do not overlap, as
	 * the ledger keeps one live run per job and scope; so every attempt from the first run that starts at or after
	 * the instant belongs to a run that started there, and the retries of a run that started earlier are left out.
	 * And every attempt of a run but its last failed, so a run ended failed when its failed attempts outnumber its
	 * retries.
	 *
	 * @param jobId The job.
	 * @param since The instant the runs started at or after.
	 */
	async countFailedRunsSince(jobId: string, since: Date): Promise<number> {
		const [firstRun] = await this.find({
			where: {
				jobId,
				startedAt: MoreThanOrEqual(since),
				status: In([...ATTEMPT_STATUSES]),
				trigger: In([...FIRST_ATTEMPT_TRIGGERS])
			},
			order: OLDEST_FIRST,
			take: 1
		});
		if (!firstRun) {
			return 0;
		}
		const failedAttempts = await this.countFailedAttemptsSince(jobId, firstRun.startedAt);
		const retries = await this.countRetriesSince(jobId, firstRun.startedAt);
		return failedRunsOf(failedAttempts, retries);
	}

	/** How many of the job's runs failed one after another since its last attempt that succeeded, or ever. */
	async countFailedRunsSinceLastSuccess(jobId: string): Promise<number> {
		const [lastSuccess] = await this.find({
			where: { jobId, status: JobExecutionStatus.SUCCEEDED },
			order: NEWEST_FIRST,
			take: 1
		});
		const since = lastSuccess?.startedAt ?? EPOCH;
		return this.countFailedRunsSince(jobId, since);
	}

	/**
	 * The job's run in flight, when there is one: an attempt with no end recorded, started within the last day.
	 *
	 * The ledger records no heartbeat of a running attempt, and a job may declare no timeout, so a run that is still
	 * working and a run whose process is gone look the same until the run ends. An attempt without an end counts as
	 * live for a day, so a run request does not start a second run beside a long one still working; after a day it
	 * is taken for a run whose process is gone.
	 *
	 * @param jobId The job.
	 * @param now The instant the day is counted back from.
	 */
	async findLiveRun(jobId: string, now: Date): Promise<IJobExecution | null> {
		const freshSince = new Date(now.getTime() - LIVE_RUN_BOUND_MS);
		const [live] = await this.find({
			where: { jobId, status: JobExecutionStatus.RUNNING, startedAt: MoreThanOrEqual(freshSince) },
			order: NEWEST_FIRST,
			take: 1
		});
		return live ?? null;
	}

	private async countSince(jobId: string, since: Date, narrowing: FindOptionsWhere<JobExecution>): Promise<number> {
		return this.count({ where: { jobId, startedAt: MoreThanOrEqual(since), ...narrowing } });
	}
}

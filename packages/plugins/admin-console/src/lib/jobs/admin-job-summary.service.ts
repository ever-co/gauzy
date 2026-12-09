import { Injectable } from '@nestjs/common';
import { FindOptionsOrder, IsNull } from 'typeorm';
import { IJobExecution, JobExecutionStatus } from '@gauzy/contracts';
import { CrudService } from '@gauzy/core';
import { AdminJobLedgerService } from './admin-job-ledger.service';
import { AdminJobSummary } from './admin-job-summary.entity';
import { IAdminDeclaredJob, IAdminJobSummaryView } from './admin-jobs.types';
import { MikroOrmAdminJobSummaryRepository } from './repository/mikro-orm-admin-job-summary.repository';
import { TypeOrmAdminJobSummaryRepository } from './repository/type-orm-admin-job-summary.repository';

/** The period the runs and failures of a summary are counted over. */
export const JOB_SUMMARY_WINDOW_DAYS = 14;

const DAY_MS = 24 * 60 * 60 * 1000;
const NAME_LENGTH = 128;
const SHORT_TEXT_LENGTH = 64;

/** What the ledger says about a job. */
interface ILedgerFacts {
	latest: IJobExecution | null;
	runs: number;
	failures: number;
	consecutiveFailures: number;
}

/** The columns a summary is written with. */
type SummaryColumns = Omit<IAdminJobSummaryView, 'updatedAt'>;

function bounded(value: string | null | undefined, length: number): string | null {
	if (value === null || value === undefined) {
		return null;
	}
	return value.slice(0, length);
}

/** A value the declaring process states, or the stored one while it states nothing. */
function declaredOr<T>(declared: T | undefined, stored: T | null | undefined): T | null {
	if (declared !== undefined) {
		return declared;
	}
	return stored ?? null;
}

function jobNameOf(jobId: string, declared?: IAdminDeclaredJob, stored?: AdminJobSummary, latest?: IJobExecution) {
	const name = declared?.jobName ?? stored?.jobName ?? latest?.jobName ?? jobId;
	return bounded(name, NAME_LENGTH);
}

function lastStatusOf(latest: IJobExecution | null): JobExecutionStatus | null {
	return latest?.status ?? null;
}

/** The summary of a job, from the ledger, the declaring process and what was stored before. */
function summaryColumnsOf(
	jobId: string,
	facts: ILedgerFacts,
	declared: IAdminDeclaredJob | undefined,
	stored: AdminJobSummary | undefined
): SummaryColumns {
	const latest = facts.latest;
	return {
		jobId,
		jobName: jobNameOf(jobId, declared, stored, latest),
		ownerPlugin: bounded(declaredOr(declared?.ownerPlugin, stored?.ownerPlugin), SHORT_TEXT_LENGTH),
		scheduleDeclared: bounded(declaredOr(declared?.schedule, stored?.scheduleDeclared), SHORT_TEXT_LENGTH),
		nextRunAt: declaredOr(declared?.nextRunAt, stored?.nextRunAt),
		lastRunAt: latest?.startedAt ?? null,
		lastStatus: lastStatusOf(latest),
		lastDurationMs: latest?.durationMs ?? null,
		runs14d: facts.runs,
		failures14d: facts.failures,
		consecutiveFailures: facts.consecutiveFailures
	};
}

/** A stored summary in the shape the jobs pages read. */
export function toAdminJobSummaryView(row: AdminJobSummary): IAdminJobSummaryView {
	return {
		jobId: row.jobId,
		jobName: row.jobName,
		ownerPlugin: row.ownerPlugin ?? null,
		scheduleDeclared: row.scheduleDeclared ?? null,
		lastRunAt: row.lastRunAt ?? null,
		lastStatus: row.lastStatus ?? null,
		lastDurationMs: row.lastDurationMs ?? null,
		nextRunAt: row.nextRunAt ?? null,
		runs14d: row.runs14d,
		failures14d: row.failures14d,
		consecutiveFailures: row.consecutiveFailures,
		updatedAt: row.updatedAt
	};
}

/**
 * The per-job summary the jobs list reads instead of the ledger: last run, next run, runs and failures over 14 days
 * and the failures in a row, rebuilt from the ledger after each recorded run and on an hourly sweep.
 *
 * The summary rows are the installation's: no tenant, no organization, read only through the operator's routes.
 */
@Injectable()
export class AdminJobSummaryService extends CrudService<AdminJobSummary> {
	constructor(
		readonly typeOrmAdminJobSummaryRepository: TypeOrmAdminJobSummaryRepository,
		readonly mikroOrmAdminJobSummaryRepository: MikroOrmAdminJobSummaryRepository,
		private readonly ledger: AdminJobLedgerService
	) {
		super(typeOrmAdminJobSummaryRepository, mikroOrmAdminJobSummaryRepository);
	}

	/** Every summary, by job name. */
	async listSummaries(): Promise<IAdminJobSummaryView[]> {
		const rows = await this.find({
			where: { tenantId: IsNull() },
			order: { jobName: 'ASC' } as FindOptionsOrder<AdminJobSummary>
		});
		return rows.map(toAdminJobSummaryView);
	}

	/** A job's summary, or none while it was never built. */
	async findSummary(jobId: string): Promise<IAdminJobSummaryView | null> {
		const row = await this.findRow(jobId);
		if (!row) {
			return null;
		}
		return toAdminJobSummaryView(row);
	}

	/**
	 * Rebuilds a job's summary from the ledger.
	 *
	 * @param jobId The job.
	 * @param declared What the process that registers the job states about it: its name, owner, schedule and next
	 * run. Left out, the stored values stay.
	 * @param now The instant the 14 days are counted back from.
	 * @returns The stored summary.
	 */
	async refresh(jobId: string, declared?: IAdminDeclaredJob, now: Date = new Date()): Promise<IAdminJobSummaryView> {
		const facts = await this.readLedgerFacts(jobId, now);
		const stored = await this.findRow(jobId);
		const columns = summaryColumnsOf(jobId, facts, declared, stored);
		await this.write(stored, columns);
		return this.findSummary(jobId);
	}

	/**
	 * Rebuilds the summary of every job a process declares and of every job summarised before.
	 *
	 * @param declared The jobs a process registers.
	 * @param now The instant the 14 days are counted back from.
	 * @returns The stored summaries.
	 */
	async refreshAll(declared: IAdminDeclaredJob[] = [], now: Date = new Date()): Promise<IAdminJobSummaryView[]> {
		const stored = await this.listSummaries();
		const declaredById = new Map(declared.map((job) => [job.jobId, job]));
		const jobIds = new Set([...stored.map((summary) => summary.jobId), ...declaredById.keys()]);
		const refreshed: IAdminJobSummaryView[] = [];
		for (const jobId of jobIds) {
			refreshed.push(await this.refresh(jobId, declaredById.get(jobId), now));
		}
		return refreshed;
	}

	private async readLedgerFacts(jobId: string, now: Date): Promise<ILedgerFacts> {
		const since = new Date(now.getTime() - JOB_SUMMARY_WINDOW_DAYS * DAY_MS);
		return {
			latest: await this.ledger.findLatestAttempt(jobId),
			runs: await this.ledger.countRunsSince(jobId, since),
			failures: await this.ledger.countFailedRunsSince(jobId, since),
			consecutiveFailures: await this.ledger.countFailedRunsSinceLastSuccess(jobId)
		};
	}

	private async findRow(jobId: string): Promise<AdminJobSummary | undefined> {
		const [row] = await this.find({ where: { jobId, tenantId: IsNull() }, take: 1 });
		return row;
	}

	private async write(stored: AdminJobSummary | undefined, columns: SummaryColumns): Promise<void> {
		if (stored) {
			await this.update({ id: stored.id }, columns);
			return;
		}
		await this.insertOrUpdate(columns);
	}

	/** Inserts the summary; when another process inserted it meanwhile, updates that row instead. */
	private async insertOrUpdate(columns: SummaryColumns): Promise<void> {
		try {
			await this.create({ ...columns, tenantId: null, organizationId: null });
		} catch (error) {
			const insertedMeanwhile = await this.findRow(columns.jobId);
			if (!insertedMeanwhile) {
				throw error;
			}
			await this.update({ id: insertedMeanwhile.id }, columns);
		}
	}
}

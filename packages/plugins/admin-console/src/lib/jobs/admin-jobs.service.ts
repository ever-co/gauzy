import { HttpStatus, Injectable } from '@nestjs/common';
import { ID, IPagination } from '@gauzy/contracts';
import { ApiErrorCode, ApiException } from '@gauzy/core';
import { AdminJobControlService, IAdminJobControlChange, toAdminJobControlView } from './admin-job-control.service';
import { AdminJobLedgerService } from './admin-job-ledger.service';
import { AdminJobRunRequestService } from './admin-job-run-request.service';
import { AdminJobSummaryService } from './admin-job-summary.service';
import {
	IAdminJob,
	IAdminJobControlView,
	IAdminJobRun,
	IAdminJobRunRequestView,
	IAdminJobRunsFilter,
	IAdminJobSummaryView
} from './admin-jobs.types';

/** The longest job id the scheduler's ledger and the console's tables hold. */
export const JOB_ID_MAX_LENGTH = 128;

function unknownJob(jobId: string): ApiException {
	return new ApiException(
		HttpStatus.NOT_FOUND,
		ApiErrorCode.RESOURCE_NOT_FOUND,
		`No job "${jobId}" is summarised, controlled or recorded in the run ledger of this installation.`
	);
}

/**
 * A job id from a path, trimmed.
 *
 * @throws ApiException 400 `VALIDATION_INVALID_PATH_ID` for an empty id or one longer than the tables hold.
 */
export function jobIdOf(value: string): string {
	const jobId = String(value ?? '').trim();
	const isEmpty = jobId.length === 0;
	const isTooLong = jobId.length > JOB_ID_MAX_LENGTH;
	if (isEmpty || isTooLong) {
		throw new ApiException(
			HttpStatus.BAD_REQUEST,
			ApiErrorCode.VALIDATION_INVALID_PATH_ID,
			`A job id holds 1 to ${JOB_ID_MAX_LENGTH} characters.`
		);
	}
	return jobId;
}

function jobOf(
	jobId: string,
	summary: IAdminJobSummaryView | undefined,
	control: IAdminJobControlView | undefined,
	pendingRunRequest: IAdminJobRunRequestView | undefined
): IAdminJob {
	return {
		jobId,
		summary: summary ?? null,
		control: control ?? toAdminJobControlView(jobId),
		pendingRunRequest: pendingRunRequest ?? null
	};
}

/** The first request of each job, from requests listed oldest first. */
function oldestRequestByJob(requests: IAdminJobRunRequestView[]): Map<string, IAdminJobRunRequestView> {
	const byJob = new Map<string, IAdminJobRunRequestView>();
	for (const request of requests) {
		if (!byJob.has(request.jobId)) {
			byJob.set(request.jobId, request);
		}
	}
	return byJob;
}

/**
 * The jobs monitor of the installation: each job with its summary, the operator's control and the run requested and
 * not taken yet, its ledger, and the operator's changes. Every job is the installation's; the routes that call this
 * are the operator's.
 */
@Injectable()
export class AdminJobsService {
	constructor(
		private readonly summaries: AdminJobSummaryService,
		private readonly controls: AdminJobControlService,
		private readonly runRequests: AdminJobRunRequestService,
		private readonly ledger: AdminJobLedgerService
	) {}

	/** Every summarised or controlled job: the summarised ones by name, then the ones only controlled. */
	async listJobs(): Promise<IAdminJob[]> {
		const summaries = await this.summaries.listSummaries();
		const controls = await this.controls.listControls();
		const pending = oldestRequestByJob(await this.runRequests.listPending());
		const controlByJob = new Map(controls.map((control) => [control.jobId, control]));
		const summarised = summaries.map((summary) =>
			jobOf(summary.jobId, summary, controlByJob.get(summary.jobId), pending.get(summary.jobId))
		);
		const summarisedIds = new Set(summaries.map((summary) => summary.jobId));
		const onlyControlled = controls
			.filter((control) => !summarisedIds.has(control.jobId))
			.sort((left, right) => left.jobId.localeCompare(right.jobId))
			.map((control) => jobOf(control.jobId, undefined, control, pending.get(control.jobId)));
		return [...summarised, ...onlyControlled];
	}

	/** @throws ApiException 404 for a job the installation knows nothing of. */
	async findJob(jobId: string): Promise<IAdminJob> {
		const summary = await this.summaries.findSummary(jobId);
		await this.assertKnown(jobId, summary);
		const control = await this.controls.findControl(jobId);
		const pending = await this.runRequests.findPending(jobId);
		return jobOf(jobId, summary, control, pending);
	}

	/**
	 * A page of a job's attempts, newest first, each manual run naming the operator whose request started it.
	 *
	 * @throws ApiException 404 for a job the installation knows nothing of.
	 */
	async listRuns(jobId: string, filter: IAdminJobRunsFilter): Promise<IPagination<IAdminJobRun>> {
		await this.assertKnown(jobId, await this.summaries.findSummary(jobId));
		const page = await this.ledger.paginateRuns(jobId, filter);
		const requesters = await this.runRequests.requestersOf(page.items.map((run) => run.id));
		const items = page.items.map((run) => ({ ...run, requestedById: requesters.get(run.id) ?? null }));
		return { ...page, items };
	}

	/** @throws ApiException 404 for a job the installation knows nothing of; see `AdminJobControlService.change`. */
	async changeControl(
		jobId: string,
		change: IAdminJobControlChange,
		changedById: ID | null
	): Promise<IAdminJobControlView> {
		await this.assertKnown(jobId, await this.summaries.findSummary(jobId));
		return this.controls.change(jobId, change, changedById);
	}

	/** @throws ApiException 404 for a job the installation knows nothing of; see `AdminJobRunRequestService.request`. */
	async requestRun(jobId: string, requestedById: ID | null): Promise<IAdminJobRunRequestView> {
		await this.assertKnown(jobId, await this.summaries.findSummary(jobId));
		return this.runRequests.request(jobId, requestedById);
	}

	/** A job is known once it is summarised, controlled or in the ledger. */
	private async assertKnown(jobId: string, summary: IAdminJobSummaryView | null): Promise<void> {
		if (summary) {
			return;
		}
		const controlled = await this.controls.isControlled(jobId);
		if (controlled) {
			return;
		}
		const recorded = await this.ledger.hasRuns(jobId);
		if (recorded) {
			return;
		}
		throw unknownJob(jobId);
	}
}

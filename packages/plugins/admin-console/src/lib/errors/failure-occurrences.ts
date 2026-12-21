import { AdminErrorKind, IJobDeadLetter, IJobExecution } from '@gauzy/contracts';
import { IAdminErrorOccurrenceDraft } from './admin-errors.types';
import { errorOccurrenceDraftOf, IAdminErrorOccurrenceFacts } from './error-occurrence-draft';
import { scrubStackText } from './error-scrubber';

/** The columns of an occurrence no request made: no trace, user, status, method, path or record. */
const NO_REQUEST = {
	traceId: null,
	userId: null,
	httpStatus: null,
	method: null,
	path: null,
	recordType: null,
	recordId: null
} satisfies Partial<IAdminErrorOccurrenceFacts>;

/** When the run failed: when it ended, or when it started for a row that never recorded its end. */
function failedAtOf(run: IJobExecution): Date {
	return new Date(run.finishedAt ?? run.startedAt);
}

/**
 * The occurrence of a failed run, in the group of its job and error. It takes the run's id as its own, so the run is
 * written once whatever the number of processes and passes that read it, and keeps the run's tenant and organization.
 *
 * @param run The failed attempt, as the run ledger holds it.
 * @param release The release of the process that ran it.
 */
export function failedRunDraftOf(run: IJobExecution, release: string | null): IAdminErrorOccurrenceDraft {
	return errorOccurrenceDraftOf(AdminErrorKind.JOB, scrubStackText(run.lastError), run.jobId, {
		...NO_REQUEST,
		id: run.id,
		occurredAt: failedAtOf(run),
		tenantId: run.tenantId ?? null,
		organizationId: run.organizationId ?? null,
		jobExecutionId: run.id,
		deadLetterId: null,
		release
	});
}

/**
 * The occurrence of a dead letter, in the group of its queue, job name and error. It takes the letter's id as its own,
 * so the letter is written once, and keeps the letter's tenant and organization. Its payload is never read.
 *
 * @param letter The dead letter, as the store holds it.
 * @param release The release of the process that read it.
 */
export function deadLetterDraftOf(letter: IJobDeadLetter, release: string | null): IAdminErrorOccurrenceDraft {
	const queueAndJob = `${letter.queueName}/${letter.jobName}`;
	return errorOccurrenceDraftOf(AdminErrorKind.DELIVERY, scrubStackText(letter.lastError), queueAndJob, {
		...NO_REQUEST,
		id: letter.id,
		occurredAt: new Date(letter.failedAt),
		tenantId: letter.tenantId ?? null,
		organizationId: letter.organizationId ?? null,
		jobExecutionId: null,
		deadLetterId: letter.id,
		release
	});
}

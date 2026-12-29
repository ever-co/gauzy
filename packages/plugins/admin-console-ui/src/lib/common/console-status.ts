import { DeadLetterStatus, JobExecutionStatus } from '@gauzy/contracts';

/** How a state reads at a glance; the word always stands beside the dot. */
export type StatusTone = 'good' | 'bad' | 'warn' | 'quiet';

/** The tone of an attempt: only a failure stands out; a tick that did not start is quiet. */
export function runTone(status: JobExecutionStatus | null | undefined): StatusTone {
	switch (status) {
		case JobExecutionStatus.SUCCEEDED:
			return 'good';
		case JobExecutionStatus.FAILED:
			return 'bad';
		case JobExecutionStatus.CANCELLED:
			return 'warn';
		default:
			return 'quiet';
	}
}

/** The tone of a failed job: one nobody decided on yet waits for the operator. */
export function deadLetterTone(status: DeadLetterStatus): StatusTone {
	return status === DeadLetterStatus.NEW ? 'bad' : 'quiet';
}

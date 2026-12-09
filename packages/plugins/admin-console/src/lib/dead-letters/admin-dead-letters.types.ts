import { DeadLetterStatus, ID, IJobDeadLetterFindInput, JsonData } from '@gauzy/contracts';

/**
 * One job that exhausted its attempts, as the dead-letters page lists it: whose work it was, where it failed, how
 * big its payload is, and who replayed or discarded it. The payload itself is read one letter at a time.
 */
export interface IAdminDeadLetter {
	id: ID;
	tenantId: ID | null;
	organizationId: ID | null;
	queueName: string;
	jobId: string | null;
	jobName: string;
	status: DeadLetterStatus;
	attemptCount: number;
	failedAt: Date;
	lastError: string | null;
	/** The size of the stored payload, in bytes of its JSON text. */
	payloadSize: number;
	replayedAt: Date | null;
	replayedByUserId: ID | null;
	/** The id of the job the replay put on the queue. */
	replayedJobId: string | null;
	discardedAt: Date | null;
	discardedReason: string | null;
	discardedByUserId: ID | null;
}

/** One dead letter with its payload and failure detail, every secret in them masked. */
export interface IAdminDeadLetterDetail extends IAdminDeadLetter {
	payload: JsonData | null;
	metadata: JsonData | null;
}

/** How a read of the dead letters is narrowed: by queue, job, status and failure, newest first, a page at a time. */
export type IAdminDeadLettersFilter = Pick<
	IJobDeadLetterFindInput,
	'queueName' | 'jobName' | 'status' | 'failedAfter' | 'failedBefore' | 'limit' | 'offset'
>;

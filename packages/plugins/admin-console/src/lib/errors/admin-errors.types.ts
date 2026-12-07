import { AdminErrorKind, IAdminErrorOccurrence, ID } from '@gauzy/contracts';

/** The group an occurrence belongs to, as its first occurrence describes it. */
export interface IAdminErrorGroupDraft {
	readonly fingerprint: string;
	readonly kind: AdminErrorKind;
	readonly errorType: string;
	/** The normalised message. */
	readonly message: string;
	readonly routeOrJob: string | null;
}

/** The columns an occurrence is written with, its group aside. */
export type IAdminErrorOccurrenceColumns = Pick<
	IAdminErrorOccurrence,
	| 'occurredAt'
	| 'traceId'
	| 'tenantId'
	| 'organizationId'
	| 'userId'
	| 'httpStatus'
	| 'method'
	| 'path'
	| 'recordType'
	| 'recordId'
	| 'jobExecutionId'
	| 'deadLetterId'
	| 'release'
	| 'stack'
> & {
	/**
	 * The id of an occurrence the ledger already holds once (a failed run, a dead letter): the same on every process,
	 * so a second process that reads the same failure writes nothing. None for an HTTP error, which happens once.
	 */
	readonly id?: ID;
};

/** One occurrence, scrubbed and fingerprinted, waiting in the sink's buffer for the next flush. */
export interface IAdminErrorOccurrenceDraft {
	readonly group: IAdminErrorGroupDraft;
	readonly occurrence: IAdminErrorOccurrenceColumns;
}

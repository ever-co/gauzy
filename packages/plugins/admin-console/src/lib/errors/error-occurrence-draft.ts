import { AdminErrorKind } from '@gauzy/contracts';
import { IAdminErrorOccurrenceColumns, IAdminErrorOccurrenceDraft } from './admin-errors.types';
import { errorFingerprintOf, normalizeErrorMessage } from './error-fingerprint';
import { IScrubbedError, stackOf } from './error-scrubber';

/** The longest route or job a group names. */
const ROUTE_OR_JOB_LENGTH = 255;

/** The occurrence's columns besides its stack, which the draft writes from the scrubbed error. */
export type IAdminErrorOccurrenceFacts = Omit<IAdminErrorOccurrenceColumns, 'stack'>;

/**
 * An occurrence ready for the buffer: its group's fingerprint, type, normalised message and route or job, and its own
 * columns with the stack written from the scrubbed error.
 *
 * @param kind Where the error comes from.
 * @param error The error, scrubbed.
 * @param routeOrJob The method and route of an HTTP error, or the job or queue of a failure.
 * @param facts The occurrence's own columns.
 */
export function errorOccurrenceDraftOf(
	kind: AdminErrorKind,
	error: IScrubbedError,
	routeOrJob: string | null,
	facts: IAdminErrorOccurrenceFacts
): IAdminErrorOccurrenceDraft {
	const message = normalizeErrorMessage(error.message);
	const boundedRouteOrJob = routeOrJob?.slice(0, ROUTE_OR_JOB_LENGTH) ?? null;
	const fingerprint = errorFingerprintOf({ kind, ...error, routeOrJob: boundedRouteOrJob });
	return {
		group: { fingerprint, kind, errorType: error.errorType, message, routeOrJob: boundedRouteOrJob },
		occurrence: { ...facts, stack: stackOf(error.errorType, message, error.frames) }
	};
}

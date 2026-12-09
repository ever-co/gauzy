import { ID } from '@gauzy/contracts';

/** A move of a series' counter made by hand, through the series routes, that a guard may refuse. */
export type SequenceCounterMove = 'advance' | 'reset';

/** The series a guard is asked about. */
export interface ISequenceCounterGuardSubject {
	readonly id: ID;
	readonly key: string;
	readonly channelId?: ID | null;
	readonly tenantId?: ID;
	readonly organizationId?: ID;
}

/**
 * Lets the feature that owns a series refuse moving its counter by hand, for example a series whose documents
 * must be numbered without gaps. With no guard bound, every move is allowed, as before the guard existed.
 */
export interface ISequenceCounterGuard {
	/**
	 * @returns Why the move is refused, shown to the caller, or `null` when it may go ahead.
	 */
	refusalFor(series: ISequenceCounterGuardSubject, move: SequenceCounterMove): Promise<string | null> | string | null;
}

/** Optional port: bound by the feature that numbers a series on its own terms. */
export const SEQUENCE_COUNTER_GUARD = Symbol('SEQUENCE_COUNTER_GUARD');

import { OrderReturnStatus, ResolutionStatus } from '../models/returns.model';

/** What the dot before a state says; the word beside it says it too. */
export type StatusTone = 'good' | 'warn' | 'bad' | 'quiet';

/** Waiting for a decision or for goods is amber, done is green, refused is red, withdrawn is gray. */
const TONES: Readonly<Record<OrderReturnStatus | ResolutionStatus, StatusTone>> = {
	OPEN: 'warn',
	REQUESTED: 'warn',
	APPROVED: 'warn',
	PARTIALLY_RECEIVED: 'warn',
	RECEIVED: 'good',
	CLOSED: 'good',
	REJECTED: 'bad',
	CANCELED: 'quiet'
};

export function statusTone(status: OrderReturnStatus | ResolutionStatus): StatusTone {
	return TONES[status] ?? 'quiet';
}

import { ID } from '@gauzy/contracts';
import { IRunLine, IRunPreview, IRunRequest, RunDecision } from '../models/subscription.model';

/**
 * What a run does something about; the rest it only looks at. A charge that fails is recorded, and the next attempt
 * follows from that.
 */
const DONE_BY_A_RUN: readonly RunDecision[] = ['BILL', 'CANCEL', 'EXPIRE', 'FAIL'];

/** The reasons of the API that have a text of their own. */
const KNOWN_REASONS = new Set([
	'MAX_BILLING_CYCLES_REACHED',
	'SUBSCRIPTION_CANCELED_AT_PERIOD_END',
	'SUBSCRIPTION_ENDED',
	'SUBSCRIPTION_INVOICE_OPEN',
	'SUBSCRIPTION_ITEMS_REQUIRED',
	'SUBSCRIPTION_NOT_DUE',
	'SUBSCRIPTION_NOT_FOUND',
	'SUBSCRIPTION_NOT_STARTED',
	'SUBSCRIPTION_PAUSED',
	'SUBSCRIPTION_PERIOD_SETTLED',
	'SUBSCRIPTION_RETRY_PENDING'
]);

/** The translation key of a reason, or nothing for one that only the API itself can put in words. */
export function reasonKey(code: string | null | undefined): string | null {
	return code && KNOWN_REASONS.has(code) ? `SUBSCRIPTIONS.REASONS.${code}` : null;
}

/** The subscriptions a previewed run would change. */
export function subscriptionsToRun(preview: IRunPreview): ID[] {
	return preview.lines.filter(isDone).map((line) => line.subscriptionId);
}

function isDone(line: IRunLine): boolean {
	return DONE_BY_A_RUN.includes(line.decision) || line.resumes === true;
}

/** How many charges a previewed run could not make. */
export function failureCount(preview: IRunPreview): number {
	return preview.lines.filter((line) => line.decision === 'FAIL').length;
}

/**
 * How many of the subscriptions a preview looked at are due. The ones that wait for an open invoice are not: the API
 * lists them beside the due ones, over and above the most it was asked to look at.
 */
export function dueCount(preview: IRunPreview): number {
	return preview.lines.filter((line) => line.reason !== 'SUBSCRIPTION_INVOICE_OPEN').length;
}

/** The run that does what a preview showed: the subscriptions it named, at the moment it was made for. */
export function runOf(preview: IRunPreview): IRunRequest {
	return { asOf: preview.asOf, subscriptionIds: subscriptionsToRun(preview) };
}

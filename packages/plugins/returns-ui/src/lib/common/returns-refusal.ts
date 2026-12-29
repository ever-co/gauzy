import { HttpErrorResponse } from '@angular/common/http';

/**
 * Why a read gave no answer:
 *
 * - `off`: the returns are off for this tenant, or the API does not have them;
 * - `permission`: signed out, or without the permission of the page;
 * - `not-found`: the API has no such record in the selected organization;
 * - `failed`: anything else; trying again may help.
 */
export type ReturnsRefusal = 'off' | 'permission' | 'not-found' | 'failed';

interface IApiErrorBody {
	statusCode?: number;
	code?: string;
	message?: unknown;
}

/** The body the API answered an error with, or nothing when the request never reached it. */
function errorBody(error: unknown): IApiErrorBody | null {
	const body = (error as HttpErrorResponse)?.error;
	return body && typeof body === 'object' && !(body instanceof ProgressEvent) ? (body as IApiErrorBody) : null;
}

/** The answer of a route that does not exist or is off: `Cannot GET /api/order-returns`. */
const MISSING_ROUTE = /^Cannot (GET|POST|PUT|DELETE) /;

export function refusalOf(error: unknown): ReturnsRefusal {
	const status = (error as HttpErrorResponse)?.status;
	if (status === 401 || status === 403) return 'permission';
	if (status === 404) {
		const message = errorMessageOf(error);
		return !message || MISSING_ROUTE.test(message) ? 'off' : 'not-found';
	}
	return 'failed';
}

/** The refusals of a change that have a text of their own, by the API's code. */
const CHANGE_REFUSAL_KEYS: Readonly<Record<string, string>> = {
	ENTITY_VERSION_CONFLICT: 'RETURNS.ERRORS.CHANGED_MEANWHILE',
	IDEMPOTENCY_IN_PROGRESS: 'RETURNS.ERRORS.IN_PROGRESS',
	REFUND_APPROVAL_REQUIRED: 'RETURNS.ERRORS.REFUND_PERMISSION',
	RETURN_REFUND_UNAVAILABLE: 'RETURNS.ERRORS.REFUND_UNAVAILABLE',
	RETURN_SHIPPING_UNAVAILABLE: 'RETURNS.ERRORS.SHIPPING_UNAVAILABLE',
	RETURN_STOCK_LEDGER_UNAVAILABLE: 'RETURNS.ERRORS.STOCK_UNAVAILABLE'
};

/**
 * The translation key of a refused change; one that nobody foresaw reads as "not saved". When no answer came at all, or
 * the API failed on the way, the change may have been made, and the text says so.
 */
export function changeRefusalKey(error: unknown): string {
	if (!isAnswered(error)) return 'RETURNS.ERRORS.NO_ANSWER';
	const known = CHANGE_REFUSAL_KEYS[errorCodeOf(error) ?? ''];
	return known ?? (isUncertain(error) ? 'RETURNS.ERRORS.UNCERTAIN' : 'RETURNS.ERRORS.NOT_SAVED');
}

/** The code the API refused a request with: its own field, or the start of the message (`CODE: what happened`). */
export function errorCodeOf(error: unknown): string | null {
	const code = errorBody(error)?.code;
	if (code) return code;
	return /^([A-Z]+(?:_[A-Z]+)+): /.exec(errorMessageOf(error) ?? '')?.[1] ?? null;
}

/** What the API itself wrote about a refusal (English), shown beside the translated text as its detail. */
export function errorMessageOf(error: unknown): string | null {
	const message = errorBody(error)?.message;
	const text = Array.isArray(message) ? message.filter((part) => typeof part === 'string').join(' ') : message;
	return typeof text === 'string' && text.trim() ? text.trim() : null;
}

/** Whether the API itself answered the request, and not the network or a proxy on the way to it. */
export function isAnswered(error: unknown): boolean {
	return typeof errorBody(error)?.statusCode === 'number';
}

/**
 * Whether nobody knows if the change was made. The API refuses with a status below 500, before it changes anything; a
 * failure (500 and above) may come after the money went back.
 */
export function isUncertain(error: unknown): boolean {
	return !isAnswered(error) || (errorBody(error)?.statusCode ?? 0) >= 500;
}

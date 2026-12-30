import { HttpErrorResponse } from '@angular/common/http';

/**
 * Why a read gave no answer:
 *
 * - `off`: subscriptions are off for this organization, or the API does not have them;
 * - `permission`: signed out, or without the permission of the page;
 * - `not-found`: the API has no such record in the selected organization;
 * - `failed`: anything else; trying again may help.
 */
export type PageRefusal = 'off' | 'permission' | 'not-found' | 'failed';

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

/** The answer of a route that does not exist or is off: `Cannot GET /api/subscriptions`. */
const MISSING_ROUTE = /^Cannot (GET|POST|PUT|DELETE) /;

export function refusalOf(error: unknown): PageRefusal {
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
	ENTITY_VERSION_CONFLICT: 'SUBSCRIPTIONS.ERRORS.CHANGED_MEANWHILE',
	IDEMPOTENCY_IN_PROGRESS: 'SUBSCRIPTIONS.ERRORS.IN_PROGRESS',
	SUBSCRIPTION_BILLING_CHARGE_IN_FLIGHT: 'SUBSCRIPTIONS.ERRORS.IN_PROGRESS',
	SUBSCRIPTION_BILLING_CYCLE_RESTATED: 'SUBSCRIPTIONS.ERRORS.CHANGED_MEANWHILE',
	SUBSCRIPTION_BILLING_RUN_IN_PROGRESS: 'SUBSCRIPTIONS.ERRORS.RUN_IN_PROGRESS',
	SUBSCRIPTION_BILLING_TRANSITION_INVALID: 'SUBSCRIPTIONS.ERRORS.CHANGED_MEANWHILE',
	SUBSCRIPTION_CHANGE_IN_FLIGHT: 'SUBSCRIPTIONS.ERRORS.IN_PROGRESS',
	SUBSCRIPTION_CURRENCY_MISMATCH: 'SUBSCRIPTIONS.ERRORS.OTHER_CURRENCY',
	SUBSCRIPTION_PLAN_CODE_IMMUTABLE: 'SUBSCRIPTIONS.ERRORS.CODE_IN_USE',
	SUBSCRIPTION_PLAN_CODE_TAKEN: 'SUBSCRIPTIONS.ERRORS.CODE_TAKEN',
	SUBSCRIPTION_PLAN_CURRENCY_IMMUTABLE: 'SUBSCRIPTIONS.ERRORS.CURRENCY_IN_USE',
	SUBSCRIPTION_PLAN_HAS_SUBSCRIBERS: 'SUBSCRIPTIONS.ERRORS.HAS_SUBSCRIBERS',
	SUBSCRIPTION_PLAN_INACTIVE: 'SUBSCRIPTIONS.ERRORS.PLAN_NOT_OFFERED',
	SUBSCRIPTION_PLAN_TARGET_CHANGED: 'SUBSCRIPTIONS.ERRORS.CHANGED_MEANWHILE',
	SUBSCRIPTION_PRORATION_IN_FLIGHT: 'SUBSCRIPTIONS.ERRORS.IN_PROGRESS'
};

/**
 * The translation key of a refused change; one that nobody foresaw reads as "not saved". When no answer came at all,
 * the change may have been made, and the text says so.
 */
export function changeRefusalKey(error: unknown): string {
	if (!isAnswered(error)) return 'SUBSCRIPTIONS.ERRORS.NO_ANSWER';
	return CHANGE_REFUSAL_KEYS[errorCodeOf(error) ?? ''] ?? 'SUBSCRIPTIONS.ERRORS.NOT_SAVED';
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

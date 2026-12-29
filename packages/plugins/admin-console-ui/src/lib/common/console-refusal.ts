import { HttpErrorResponse } from '@angular/common/http';

/**
 * Why a read of the console gave no answer:
 *
 * - `off`: the console is off for this tenant (the API answers every console route with a plain 404);
 * - `permission`: signed out, or without the permission of the page;
 * - `operator`: the person holds the permission but does not operate this installation;
 * - `operator-not-named`: the installation has several tenants and names no operator, so nobody may;
 * - `not-found`: the console answers, but knows no such job or failed job;
 * - `failed`: anything else; trying again may help.
 */
export type ConsoleRefusal = 'off' | 'permission' | 'operator' | 'operator-not-named' | 'not-found' | 'failed';

interface IApiErrorBody {
	code?: string;
	message?: unknown;
}

/** The body the API answered an error with, or nothing when the request never reached it. */
function errorBody(error: unknown): IApiErrorBody | null {
	const body = (error as HttpErrorResponse)?.error;
	return body && typeof body === 'object' ? (body as IApiErrorBody) : null;
}

export function refusalOf(error: unknown): ConsoleRefusal {
	const status = (error as HttpErrorResponse)?.status;
	const code = errorBody(error)?.code;
	if (status === 403 && code === 'ADMIN_OPERATOR_REQUIRED') return 'operator';
	if (status === 403 && code === 'ADMIN_OPERATOR_NOT_NAMED') return 'operator-not-named';
	if (status === 401 || status === 403) return 'permission';
	if (status === 404) {
		// The feature guard answers a route that is off as one that does not exist, without a code of the catalogue.
		const isMissingRecord = code === 'RESOURCE_NOT_FOUND' || code === 'JOB_DEAD_LETTER_NOT_FOUND';
		return isMissingRecord ? 'not-found' : 'off';
	}
	return 'failed';
}

/** Whether the refusal says the person is not the operator: no installation page answers them then. */
export function isOperatorRefusal(refusal: ConsoleRefusal | null): boolean {
	return refusal === 'operator' || refusal === 'operator-not-named';
}

/** The refusals of a change that have a text of their own, by the API's code. */
const CHANGE_REFUSAL_KEYS: Readonly<Record<string, string>> = {
	ADMIN_OPERATOR_REQUIRED: 'ADMIN_CONSOLE.NOTICE.OPERATOR',
	ADMIN_OPERATOR_NOT_NAMED: 'ADMIN_CONSOLE.NOTICE.OPERATOR_NOT_NAMED',
	ENTITY_VERSION_CONFLICT: 'ADMIN_CONSOLE.ERRORS.CHANGED_MEANWHILE',
	JOB_EXECUTION_ALREADY_RUNNING: 'ADMIN_CONSOLE.ERRORS.ALREADY_RUNNING',
	JOB_DEAD_LETTER_STATE_INVALID: 'ADMIN_CONSOLE.ERRORS.ALREADY_HANDLED',
	JOB_DEAD_LETTER_NOT_FOUND: 'ADMIN_CONSOLE.ERRORS.LETTER_NOT_FOUND',
	SERVICE_UNAVAILABLE: 'ADMIN_CONSOLE.ERRORS.QUEUE_UNAVAILABLE'
};

/** The translation key of a refused change, by its code; a refusal nobody foresaw reads as "not saved". */
export function changeRefusalKey(code: string | null | undefined): string {
	return CHANGE_REFUSAL_KEYS[code ?? ''] ?? 'ADMIN_CONSOLE.ERRORS.NOT_SAVED';
}

/** The code the API refused a request with, when it named one. */
export function errorCodeOf(error: unknown): string | null {
	return errorBody(error)?.code ?? null;
}

/** What the API itself wrote about a refusal (English), shown beside the translated text as its detail. */
export function errorMessageOf(error: unknown): string | null {
	const message = errorBody(error)?.message;
	const text = Array.isArray(message) ? message.filter((part) => typeof part === 'string').join(' ') : message;
	return typeof text === 'string' && text.trim() ? text.trim() : null;
}

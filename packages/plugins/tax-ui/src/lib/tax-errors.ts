import { HttpErrorResponse } from '@angular/common/http';

/** What a page shows: its records, or why it cannot. */
export type TaxPageView = 'loading' | 'ready' | 'unavailable' | 'forbidden' | 'error';

/** The code the API puts before some refusals (`TAX_REGIME_EMPTY: the tax regime …`). */
const REFUSAL_CODE = /^[A-Z][A-Z0-9_]+:\s*/;

/** What the API answers before a route runs: to a user without its permission, and while its feature is off. */
const FORBIDDEN = 'Forbidden resource';
const NO_ROUTE = /^Cannot [A-Z]+ \//;

/** A save of which only a part is in the API: a later request failed and the earlier ones could not be taken back. */
export class HalfSavedError extends Error {}

function statusOf(error: unknown): number {
	return (error as HttpErrorResponse | undefined)?.status ?? 0;
}

/**
 * Whether the API refused a request, and so wrote nothing. After a lost connection, a timeout or a failure in the API
 * nobody can say whether it did.
 */
export function wasRefused(error: unknown): boolean {
	const status = statusOf(error);
	return status >= 400 && status < 500 && status !== 408;
}

/** The feature gate answers 404 for every tax route while the feature is off. */
export function viewOfLoadError(error: unknown): TaxPageView {
	switch (statusOf(error)) {
		case 404:
			return 'unavailable';
		case 403:
			return 'forbidden';
		default:
			return 'error';
	}
}

/** Whether a read was refused for a missing permission, which a page can live without for a list it only names. */
export function isForbidden(error: unknown): boolean {
	return statusOf(error) === 403;
}

/**
 * The API's own reason for refusing a request, written for a reader, or the fallback key when it gave none (no
 * connection, a server failure).
 */
export function refusalText(error: unknown, fallbackKey: string): string {
	const status = statusOf(error);
	if (error instanceof HalfSavedError) return 'TAX_ENGINE.ERRORS.HALF_SAVED';
	const message: unknown = (error as HttpErrorResponse | undefined)?.error?.message;
	const text = (Array.isArray(message) ? message.join('. ') : typeof message === 'string' ? message : '').trim();
	if (!text || status < 400 || status >= 500) return fallbackKey;
	if (status === 403 && text === FORBIDDEN) return 'TAX_ENGINE.ERRORS.NOT_ALLOWED';
	if (status === 404 && NO_ROUTE.test(text)) return 'TAX_ENGINE.COMMON.UNAVAILABLE';
	const reason = text.replace(REFUSAL_CODE, '');
	return reason.charAt(0).toUpperCase() + reason.slice(1);
}

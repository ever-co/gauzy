import { HttpErrorResponse } from '@angular/common/http';

/**
 * Why a read of the catalog gave no answer:
 *
 * - `permission`: signed out, or without the permission of that list;
 * - `missing`: no such row, or the catalog is off for this tenant (its routes then answer as if they did not exist);
 * - `failed`: anything else; trying again may help.
 */
export type CatalogRefusal = 'permission' | 'missing' | 'failed';

export function refusalOf(error: unknown): CatalogRefusal {
	const status = (error as HttpErrorResponse)?.status;
	if (status === 401 || status === 403) return 'permission';
	return status === 404 ? 'missing' : 'failed';
}

/** What the API wrote about a refused change (English), shown under the translated sentence as its detail. */
export function errorMessageOf(error: unknown): string | null {
	const body = (error as HttpErrorResponse)?.error as { message?: unknown } | null | undefined;
	const message = body && typeof body === 'object' ? body.message : null;
	const text = Array.isArray(message) ? message.filter((part) => typeof part === 'string').join(' ') : message;
	return typeof text === 'string' && text.trim() ? text.trim() : null;
}

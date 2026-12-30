import { HttpContextToken, HttpStatusCode } from '@angular/common/http';

/**
 * Set on a read whose caller takes the API's 403 for an empty answer (a list the member's role may not read, such as
 * the clients of the timer's picker without ORG_CONTACT_VIEW), so `ServerErrorInterceptor` does not show its generic
 * error toast for that 403. Any other error of the request is still reported, a 403 that is not the API's own (see
 * {@link isApiForbidden}) included, and detecting that the server is down is not affected.
 */
export const SKIP_FORBIDDEN_NOTIFICATION = new HttpContextToken<boolean>(() => false);

/**
 * The API refused the read for the member's permissions: a 403 whose body is the API's own error. A 403 from something
 * in between (a proxy or firewall) says nothing about the member's role, so it is not taken for an empty answer.
 */
export function isApiForbidden(error: unknown): boolean {
	const response = error as { status?: number; error?: { statusCode?: number } | string | null } | null;
	const body = response?.error;
	return (
		response?.status === HttpStatusCode.Forbidden &&
		typeof body === 'object' &&
		body?.statusCode === HttpStatusCode.Forbidden
	);
}

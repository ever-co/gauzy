import { Injectable, Injector } from '@angular/core';
import {
	HttpContextToken,
	HttpRequest,
	HttpHandler,
	type HttpEvent,
	HttpInterceptor,
	HttpErrorResponse
} from '@angular/common/http';
import { Router } from '@angular/router';
import { Observable, throwError } from 'rxjs';
import { catchError } from 'rxjs/operators';
import { HubstaffErrorCode, HttpStatus } from '@gauzy/contracts';

/** The page that authorizes a Hubstaff connection again. */
export const HUBSTAFF_AUTHORIZE_AGAIN_ROUTE = ['/pages/integrations/hubstaff/regenerate'];

/**
 * Set on a request by a page that says itself that the authorization has expired, and offers to give it again: the user
 * stays on that page. Off for every other request.
 */
export const HUBSTAFF_STAY_ON_EXPIRED_AUTHORIZATION = new HttpContextToken<boolean>(() => false);

/**
 * Sends the user to authorize Hubstaff again when the server says the connection's authorization has expired.
 *
 * The server holds each connection's tokens and renews them itself, so the page never fetches, refreshes or sends a
 * Hubstaff token: a `401` with {@link HubstaffErrorCode.AUTHORIZATION_EXPIRED} means Hubstaff refused the renewal
 * and only a new authorization helps. Every other answer passes through unchanged, and so does that one for a request
 * marked with {@link HUBSTAFF_STAY_ON_EXPIRED_AUTHORIZATION}.
 */
@Injectable()
export class HubstaffTokenInterceptor implements HttpInterceptor {
	constructor(private readonly injector: Injector) {}

	/**
	 * @param req The outgoing request.
	 * @param next The next handler in the chain.
	 * @returns The request's answer; its error, if any, is passed on after the redirect.
	 */
	intercept(req: HttpRequest<any>, next: HttpHandler): Observable<HttpEvent<any>> {
		if (!req.url.includes('/integration/hubstaff/')) {
			return next.handle(req);
		}

		return next.handle(req).pipe(
			catchError((error: HttpErrorResponse) => {
				if (isHubstaffAuthorizationExpired(error) && !req.context.get(HUBSTAFF_STAY_ON_EXPIRED_AUTHORIZATION)) {
					this.injector.get(Router).navigate(HUBSTAFF_AUTHORIZE_AGAIN_ROUTE);
				}
				return throwError(() => error);
			})
		);
	}
}

/**
 * Whether an answer says the Hubstaff connection must be authorized again.
 *
 * @param error The failed answer.
 */
export function isHubstaffAuthorizationExpired(error: HttpErrorResponse | undefined): boolean {
	return error?.status === HttpStatus.UNAUTHORIZED && error?.error?.code === HubstaffErrorCode.AUTHORIZATION_EXPIRED;
}

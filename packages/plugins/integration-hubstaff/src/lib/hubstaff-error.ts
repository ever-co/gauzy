import { HttpException, HttpStatus } from '@nestjs/common';
import { isAxiosError } from 'axios';
import { HubstaffErrorCode } from '@gauzy/contracts';

/**
 * What may be said about a failed call to Hubstaff: its status, its method and path, and the transport's error code.
 *
 * 🛑 **Nothing else of the call leaves the service.** The transport error holds the request it failed on: its
 * `Authorization: Bearer …` header, and for the token endpoint a form body with `client_secret`, the refresh
 * token or the authorization code. Logged whole, or carried inside an exception, it reached every log line,
 * error hook and error tracker on the way, whatever the client was finally sent.
 */
export interface IHubstaffFailure {
	/** Hubstaff's status, or 502 when no answer came back (refused, reset, timed out). */
	readonly status: number;
	/** The HTTP method, upper case. */
	readonly method?: string;
	/** The path called, without its query string, its fragment or any user information. */
	readonly path?: string;
	/** The transport's error code (e.g. `ECONNREFUSED`, `ERR_BAD_REQUEST`). */
	readonly code?: string;
}

/**
 * Describes a failed call by the fields {@link IHubstaffFailure} names, and none other.
 *
 * @param error What the call threw.
 * @returns The failure, or a bare 502 for something that is not a transport error.
 */
export function describeHubstaffFailure(error: unknown): IHubstaffFailure {
	if (!isAxiosError(error)) {
		return { status: HttpStatus.BAD_GATEWAY };
	}

	const url = typeof error.config?.url === 'string' ? error.config.url : undefined;

	return {
		status: error.response?.status ?? HttpStatus.BAD_GATEWAY,
		method: error.config?.method?.toUpperCase(),
		// Without the query string and the fragment, and without any `user:password@` the URL was given.
		path: url?.split(/[?#]/)[0].replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@]*@/i, '$1'),
		code: typeof error.code === 'string' ? error.code : undefined
	};
}

/**
 * One line for the log: status, method and path, never the request, its headers or its body.
 *
 * @param action What was being done, e.g. `fetch`.
 * @param failure The described failure.
 * @returns The log line.
 */
export function formatHubstaffFailure(action: string, failure: IHubstaffFailure): string {
	const call = [failure.method, failure.path].filter(Boolean).join(' ');

	return `Hubstaff ${action} failed with ${failure.status}${call ? ` on ${call}` : ''}${failure.code ? ` (${failure.code})` : ''}`;
}

/**
 * The exception a failed Hubstaff call is answered with. Its body is the described failure and a message, and it
 * keeps no reference to the transport error: neither as a member nor as its `cause`.
 */
export class HubstaffRequestException extends HttpException {
	constructor(failure: IHubstaffFailure, message = 'The Hubstaff request failed', status: number = failure.status) {
		super(
			{
				statusCode: status,
				message,
				hubstaff: {
					status: failure.status,
					...(failure.method ? { method: failure.method } : {}),
					...(failure.path ? { path: failure.path } : {}),
					...(failure.code ? { code: failure.code } : {})
				}
			},
			status
		);
		this.name = 'HubstaffRequestException';
	}
}

/**
 * The answer to a connection whose authorization Hubstaff no longer accepts: `401` with
 * {@link HubstaffErrorCode.AUTHORIZATION_EXPIRED}, so the page offers to authorize again, never a `500`.
 */
export class HubstaffAuthorizationExpiredException extends HttpException {
	constructor() {
		super(
			{
				statusCode: HttpStatus.UNAUTHORIZED,
				code: HubstaffErrorCode.AUTHORIZATION_EXPIRED,
				message: 'The Hubstaff authorization has expired. Authorize the integration again.'
			},
			HttpStatus.UNAUTHORIZED
		);
		this.name = 'HubstaffAuthorizationExpiredException';
	}
}

/**
 * A Hubstaff list longer than a read takes whole (`422`): an import never takes its first pages for all of it, and
 * a shorter range reads fewer records. A step of a sync run that meets it is not tried again: the same days read the
 * same list.
 */
export class HubstaffListTooLongException extends HttpException {
	readonly retryable = false;

	constructor(path: string, pages: number) {
		super(
			`Hubstaff list ${path} has more than ${pages} pages: import a shorter range`,
			HttpStatus.UNPROCESSABLE_ENTITY
		);
	}
}

/**
 * Whether `error` is one of Hubstaff's refusals a client acts on: an authorization to give again (`401`), a limit to
 * wait out (`429`) or a list too long for one read (`422`).
 *
 * @param error What a step caught.
 */
export function isHubstaffRefusal(error: unknown): boolean {
	if (error instanceof HubstaffListTooLongException) {
		return true;
	}
	const code = error instanceof HttpException ? (error.getResponse() as { code?: unknown })?.code : undefined;
	return code === HubstaffErrorCode.AUTHORIZATION_EXPIRED || code === HubstaffErrorCode.RATE_LIMITED;
}

/**
 * Throws `error` again, as it is, when it is one of Hubstaff's refusals a client acts on ({@link isHubstaffRefusal}).
 * A step that wraps its failures into its own `400` would otherwise hide what the page acts on.
 *
 * @param error What a step caught.
 */
export function keepHubstaffRefusal(error: unknown): void {
	if (isHubstaffRefusal(error)) {
		throw error;
	}
}

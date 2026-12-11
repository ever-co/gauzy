import { ArgumentsHost, HttpException, INestApplicationContext } from '@nestjs/common';
import { RequestContext } from '../context/request-context';
import { ERROR_OCCURRENCE_SINK, IErrorOccurrenceSink, IHttpErrorOccurrence } from './error-occurrence-sink';

/** The lowest status of a server error. */
const SERVER_ERROR_STATUS = 500;

/** The parts of an HTTP request the occurrence is built from. Structural, so a test can pass a literal. */
interface IReportedRequest {
	readonly method?: unknown;
	readonly originalUrl?: unknown;
	readonly url?: unknown;
	readonly route?: { readonly path?: unknown } | null;
	readonly params?: unknown;
}

function textOrNull(value: unknown): string | null {
	if (typeof value === 'string') {
		return value;
	}
	return null;
}

/** The requested path without its query string: a query value is never handed to the sink. */
function pathOf(request: IReportedRequest): string | null {
	const url = textOrNull(request.originalUrl) ?? textOrNull(request.url);
	if (url === null) {
		return null;
	}
	const queryStart = url.indexOf('?');
	if (queryStart === -1) {
		return url;
	}
	return url.slice(0, queryStart);
}

/** The route's parameters that are text: a wildcard's list of segments names no record. */
function paramsOf(request: IReportedRequest): Record<string, string> {
	const params: Record<string, string> = {};
	const isObject = typeof request.params === 'object' && request.params !== null;
	if (!isObject) {
		return params;
	}
	for (const [name, value] of Object.entries(request.params as Record<string, unknown>)) {
		if (typeof value === 'string') {
			params[name] = value;
		}
	}
	return params;
}

function httpErrorOccurrenceOf(thrown: unknown, httpStatus: number, request: IReportedRequest): IHttpErrorOccurrence {
	return {
		occurredAt: new Date(),
		httpStatus,
		error: thrown,
		method: textOrNull(request.method),
		route: textOrNull(request.route?.path),
		path: pathOf(request),
		params: paramsOf(request),
		traceId: RequestContext.currentTraceId() ?? null,
		tenantId: RequestContext.currentTenantId(),
		organizationId: RequestContext.currentOrganizationId(),
		userId: RequestContext.currentUserId()
	};
}

/** Any promise, one of another realm included, which `instanceof Promise` does not recognize. */
function isThenable(value: unknown): value is PromiseLike<unknown> {
	const isObject = typeof value === 'object' && value !== null;
	return isObject && typeof (value as { then?: unknown }).then === 'function';
}

/** A rejection of a sink written as `async` is ignored as its throw would be. */
function ignoreRejection(result: unknown): void {
	if (isThenable(result)) {
		Promise.resolve(result).catch(() => undefined);
	}
}

function reportServerError(
	sink: IErrorOccurrenceSink,
	answered: HttpException,
	host: ArgumentsHost,
	thrown: unknown
): void {
	const httpStatus = answered.getStatus();
	if (httpStatus < SERVER_ERROR_STATUS) {
		return;
	}
	const request: IReportedRequest = host.switchToHttp().getRequest() ?? {};
	const occurrence = httpErrorOccurrenceOf(thrown, httpStatus, request);
	const result: unknown = sink.recordHttpError(occurrence);
	ignoreRejection(result);
}

/**
 * Hands the server errors the global filters answer to the bound {@link ERROR_OCCURRENCE_SINK}.
 *
 * The filters call it once their reply is written, so the reply, its status, its body, its headers and when it is
 * sent are what they were without it. It hands over errors answered with 500 or above, and nothing at all while no
 * sink is bound. Nothing it does reaches the filter: an error of the error log is swallowed here, because the request
 * it would fail has already been answered.
 */
export class ErrorOccurrenceReporter {
	/**
	 * @param sink - The bound sink, or none.
	 */
	constructor(private readonly sink: IErrorOccurrenceSink | null = null) {}

	/**
	 * Hands the error to the sink when its reply is a server error.
	 *
	 * @param answered - The exception whose status the reply carried.
	 * @param host - The arguments host of the request.
	 * @param thrown - The exception as it reached the filter, when the reply answered another one.
	 */
	report(answered: HttpException, host: ArgumentsHost, thrown: unknown = answered): void {
		if (this.sink === null) {
			return;
		}
		try {
			reportServerError(this.sink, answered, host, thrown);
		} catch {
			// The reply is written: a failure of the error log must not turn into a failure of the request.
		}
	}
}

/**
 * The sink a plugin of the application bound, from any module, or none.
 *
 * @param app - The application whose filters report to it.
 */
export function resolveErrorOccurrenceSink(app: INestApplicationContext): IErrorOccurrenceSink | null {
	try {
		return app.get<IErrorOccurrenceSink>(ERROR_OCCURRENCE_SINK, { strict: false }) ?? null;
	} catch {
		// Nothing bound: the filters report nothing.
		return null;
	}
}

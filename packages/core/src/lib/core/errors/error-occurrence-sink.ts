/**
 * The port a plugin binds to keep a log of server errors.
 *
 * The two global filters hand it each HTTP error they answer with status 500 or above, once the reply is written.
 * With nothing bound they hand it nothing, and every reply is what it was without it.
 *
 * Bound by the provider of the plugin that keeps the log; the bootstrap resolves it once, from any module, when it
 * registers the filters.
 */
export const ERROR_OCCURRENCE_SINK = Symbol('ERROR_OCCURRENCE_SINK');

/**
 * One server error as the filters hand it over: the facts of the request, and the exception as it reached them.
 *
 * Nothing here is safe to store as it is. The route's parameters and the exception's message can hold values a client
 * sent: the sink scrubs them before it keeps anything. The request body, its headers, its cookies and its query string
 * are never handed over.
 */
export interface IHttpErrorOccurrence {
	/** When the reply was written. */
	readonly occurredAt: Date;
	/** The status of the reply: 500 or above. */
	readonly httpStatus: number;
	/** The exception the filter answered. */
	readonly error: unknown;
	readonly method: string | null;
	/** The route the request matched, as it is declared (`/api/invoices/:id`); none when no route matched. */
	readonly route: string | null;
	/** The path requested, without its query string. */
	readonly path: string | null;
	/** The values of the route's parameters, by name. */
	readonly params: Readonly<Record<string, string>>;
	/** The id the reply and the log line of the request carry. */
	readonly traceId: string | null;
	readonly tenantId: string | null;
	readonly organizationId: string | null;
	readonly userId: string | null;
}

/** What a plugin binds to {@link ERROR_OCCURRENCE_SINK}. */
export interface IErrorOccurrenceSink {
	/**
	 * Takes one server error. Called once the reply is written, on the request's own turn of the event loop: it must
	 * return at once, and what it throws or rejects with is ignored.
	 *
	 * @param occurrence The error and the facts of its request.
	 */
	recordHttpError(occurrence: IHttpErrorOccurrence): void;
}

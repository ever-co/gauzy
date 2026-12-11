import type { NextFunction, Request, Response } from 'express';
import { ApiException } from '../core/errors';
import { findReservedFormKey, findReservedQueryKey, ReservedDataKey, reservedKeyRefusal } from './reserved-data-keys';

/** A request whose body bytes bootstrap kept as sent, with the charset the body parser read them with. */
type RequestWithRawBody = Request & { rawBody?: Buffer; rawBodyCharset?: string };

/**
 * Routes the check leaves alone, `*` standing for any one path segment; a route covers every path below it.
 *
 * - Deliveries a third party signs and sends as it likes, which their routes read as they came and never pass through
 *   the validation pipe: a sender cannot rename a key, so a refusal would only make it retry and then stop delivering.
 *   These are the billing provider's events, a payment connector's notifications, every integration's webhook and
 *   lifecycle events, the chat's incoming webhooks, and the mail deliveries of documents and of the inbox. Under
 *   `webhooks`, only the receiver of one integration is a delivery: the same name holds signed-in subscription routes.
 * - The offline upload, which keeps each payload as the device sent it and refuses `constructor`, `prototype` and
 *   `__proto__` in one with its own message, naming the operation.
 */
export const RESERVED_KEY_CHECK_EXEMPT_ROUTES: readonly string[] = [
	'/api/billing/webhook',
	'/api/public/invoice-payments/*/notifications',
	'/api/integration/*/webhook',
	'/api/integration/ever-works/webhooks',
	'/api/integration/*/installed',
	'/api/integration/*/uninstalled',
	'/api/integration/*/issue-created',
	'/api/integration/*/issue-updated',
	'/api/integration/*/issue-deleted',
	'/api/chat/hooks',
	'/api/plugins/docs/inbound-email',
	'/api/inbox/inbound',
	'/api/offline-sync/batches'
];

/** Routes match whatever the case, as the router matches them. */
function segmentsOf(path: string): string[] {
	return path
		.toLowerCase()
		.split('/')
		.filter((segment) => segment !== '');
}

function isUnderRoute(pathSegments: readonly string[], routeSegments: readonly string[]): boolean {
	if (pathSegments.length < routeSegments.length) {
		return false;
	}
	return routeSegments.every((segment, position) => segment === '*' || segment === pathSegments[position]);
}

/** The query and form parsers drop a `__proto__` key on every route; they keep the five other names. */
function isDroppedByParsers(key: string): boolean {
	return key === '__proto__';
}

function rawQueryOf(url: string): string {
	const queryStart = url.indexOf('?');
	if (queryStart === -1) {
		return '';
	}
	return url.slice(queryStart + 1);
}

/** The first field name of a form body as sent that the form parser drops, or `null` when there is no form or none. */
function droppedFormKeyOf(request: RequestWithRawBody): ReservedDataKey | null {
	const isForm = Boolean(request.is('application/x-www-form-urlencoded'));
	if (!isForm || !request.rawBody) {
		return null;
	}
	return findReservedFormKey(request.rawBody, request.rawBodyCharset, isDroppedByParsers);
}

/** The refusal for the first key the form parser drops, else the query parser, or `null` when they drop none. */
function refusalFor(request: RequestWithRawBody): ApiException | null {
	const inForm = droppedFormKeyOf(request);
	if (inForm) {
		return reservedKeyRefusal(inForm, 'body');
	}
	const inQuery = findReservedQueryKey(rawQueryOf(request.url), isDroppedByParsers);
	if (inQuery) {
		return reservedKeyRefusal(inQuery, 'query');
	}
	return null;
}

/**
 * Refuses a request whose query string or form body names a `__proto__` key, at any depth, with a 400 that names the
 * key and its path: the query and form parsers drop that key without a word, so no route could ever read it. Mounted
 * after the body parsers, CORS and helmet. Every other key reaches the routes as the parsers read it, and the
 * validation pipe refuses a reserved one only where it would drop it (see `ReservedKeyValidationPipe`).
 *
 * @param exemptRoutes The routes left alone (see {@link RESERVED_KEY_CHECK_EXEMPT_ROUTES}).
 */
export function refuseReservedDataKeys(exemptRoutes: readonly string[] = RESERVED_KEY_CHECK_EXEMPT_ROUTES) {
	const exemptRouteSegments = exemptRoutes.map(segmentsOf);
	const isExempt = (path: string): boolean => {
		const pathSegments = segmentsOf(path);
		return exemptRouteSegments.some((routeSegments) => isUnderRoute(pathSegments, routeSegments));
	};

	return (request: Request, _response: Response, next: NextFunction): void => {
		if (isExempt(request.path)) {
			next();
			return;
		}
		const refusal = refusalFor(request);
		if (refusal) {
			next(refusal);
			return;
		}
		next();
	};
}

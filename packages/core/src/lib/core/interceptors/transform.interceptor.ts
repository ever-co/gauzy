import { Injectable, NestInterceptor, ExecutionContext, CallHandler, StreamableFile } from '@nestjs/common';
import { Observable } from 'rxjs';
import { catchError, map } from 'rxjs/operators';
import { instanceToPlain } from 'class-transformer';
import { toSafeHttpException } from './safe-http-exception';
import { scrubUserCredentials } from './user-credential-scrub';
import { respondsWithPayRate } from './employee-pay-rate-scrub';

/**
 * A response body with nothing to serialise: a primitive (`instanceToPlain` returns it unchanged), nothing at all,
 * bytes - a Buffer, a stream or a `StreamableFile` - or the event stream a GraphQL subscription field answers with,
 * which `instanceToPlain` would have copied property by property into a plain object. A copied event stream has
 * lost `Symbol.asyncIterator` and its methods, so graphql-js refuses it ("Subscription field must return Async
 * Iterable") and the socket closes with 4500 before the subscriber receives anything; each event the stream yields
 * is resolved, and serialised, on its own.
 */
export function isPassedThrough(data: unknown): boolean {
	return (
		data === null ||
		typeof data !== 'object' ||
		Buffer.isBuffer(data) ||
		data instanceof StreamableFile ||
		typeof (data as { pipe?: unknown }).pipe === 'function' ||
		typeof (data as { [Symbol.asyncIterator]?: unknown })[Symbol.asyncIterator] === 'function'
	);
}

/**
 * A handler's result as its caller receives it: class-transformer's `instanceToPlain`, then the credential columns of
 * any user that reached it WITHOUT its prototype (object spread, MikroORM `toJSON()`), where `@Exclude` cannot apply
 * (GHSA-hh83-hq74-gh9f). Only the pay rate route answers a pay rate; every other response loses it (see
 * employee-pay-rate-scrub.ts).
 *
 * @param ctx The execution context of the request.
 * @param data What the handler answered.
 * @returns The answer, without the columns it leaves out.
 */
export function serializeAnswer(ctx: ExecutionContext, data: unknown): unknown {
	if (isPassedThrough(data)) {
		return data;
	}
	return scrubUserCredentials(instanceToPlain(data), { keepPayRate: respondsWithPayRate(ctx) });
}

@Injectable()
export class TransformInterceptor implements NestInterceptor {
	/**
	 * Intercepts the execution context and the call handler.
	 * Transforms the data using class-transformer's instanceToPlain.
	 * Catches and handles errors, returning appropriate exceptions.
	 * @param ctx - The execution context.
	 * @param next - The call handler.
	 * @returns An observable that represents the intercepted response.
	 */
	intercept(ctx: ExecutionContext, next: CallHandler): Observable<any> {
		return next.handle().pipe(
			map((data) => serializeAnswer(ctx, data)),
			// Catch and handle errors
			// One rule for every error that escapes a controller — see `toSafeHttpException`:
			// BadRequest bodies intact, other HTTP exceptions keep their STRUCTURED body minus
			// driver/transport internals, non-HTTP errors become a real 5xx (never a 200).
			catchError((error: unknown) => {
				throw toSafeHttpException(error);
			})
		);
	}
}

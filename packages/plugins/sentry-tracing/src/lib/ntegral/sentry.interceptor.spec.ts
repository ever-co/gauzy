import { HttpException, NotFoundException, InternalServerErrorException } from '@nestjs/common';
import { lastValueFrom, throwError } from 'rxjs';
import { SentryInterceptor } from './sentry.interceptor';
import { SentryInterceptorOptions } from './sentry.interfaces';

jest.mock('@sentry/node', () => ({}));
jest.mock('@sentry/core', () => ({ httpRequestToRequestData: jest.fn() }));
// SentryService only reads the current request's tenant settings from @gauzy/core.
jest.mock('@gauzy/core', () => ({ RequestContext: { currentRequest: () => undefined } }));

class EntityNotFoundError extends Error {}

const shouldReport = (options: SentryInterceptorOptions | undefined, exception: any): boolean =>
	(new SentryInterceptor(options) as any).shouldReport(exception);

describe('SentryInterceptor.shouldReport', () => {
	beforeAll(() => {
		// The interceptor creates a SentryService without options, which only prints a hint.
		jest.spyOn(console, 'log').mockImplementation(() => undefined);
	});

	afterAll(() => jest.restoreAllMocks());

	it('reports everything without options or filters', () => {
		expect(shouldReport(undefined, new Error('boom'))).toBe(true);
		expect(shouldReport({}, new Error('boom'))).toBe(true);
	});

	it('reports everything with an empty filter list (what SentryCustomInterceptor passes)', () => {
		expect(shouldReport({ filters: [] }, new Error('boom'))).toBe(true);
		expect(shouldReport({ filters: [] }, new InternalServerErrorException())).toBe(true);
	});

	describe('with several filters', () => {
		const options: SentryInterceptorOptions = {
			filters: [
				{ type: HttpException, filter: (e: HttpException) => e.getStatus() < 500 },
				{ type: EntityNotFoundError }
			]
		};

		it('skips an exception matched by a type-only filter', () => {
			expect(shouldReport(options, new EntityNotFoundError())).toBe(false);
		});

		it('skips an exception matched by a type + predicate filter', () => {
			expect(shouldReport(options, new NotFoundException())).toBe(false);
		});

		it('reports an exception whose predicate does not match', () => {
			expect(shouldReport(options, new InternalServerErrorException())).toBe(true);
		});

		it('reports an exception of an unfiltered type', () => {
			expect(shouldReport(options, new TypeError('boom'))).toBe(true);
		});
	});
});

describe('SentryInterceptor, an error outside HTTP', () => {
	const data = { conversationId: 'conversation-1', token: 'message-secret' };

	const reportedFor = async (type: 'ws' | 'rpc', host: object) => {
		const scope = { setExtra: jest.fn(), setTag: jest.fn(), setUser: jest.fn() };
		const captureException = jest.fn();
		const interceptor = new SentryInterceptor();
		(interceptor as any).client = {
			instance: () => ({ withScope: (report: (scope: unknown) => void) => report(scope), captureException })
		};
		const context = { getType: () => type, switchToWs: () => host, switchToRpc: () => host };
		const error = new Error('boom');

		await expect(
			lastValueFrom(interceptor.intercept(context as any, { handle: () => throwError(() => error) }))
		).rejects.toBe(error);

		expect(captureException).toHaveBeenCalledWith(error);
		return scope;
	};

	it('names the socket event and the fields of its message, with neither the client nor a value', async () => {
		const client = { handshake: { auth: { token: 'handshake-secret' } } };
		const host = { getClient: () => client, getData: () => data, getPattern: () => 'chat:send' };

		const scope = await reportedFor('ws', host);

		expect(scope.setTag.mock.calls).toEqual([['ws_event', 'chat:send']]);
		expect(scope.setExtra.mock.calls).toEqual([['ws_data', ['conversationId', 'token']]]);
	});

	it('names the fields of a microservice call, without a value', async () => {
		const scope = await reportedFor('rpc', { getData: () => data });

		expect(scope.setExtra.mock.calls).toEqual([['rpc_data', ['conversationId', 'token']]]);
	});
});

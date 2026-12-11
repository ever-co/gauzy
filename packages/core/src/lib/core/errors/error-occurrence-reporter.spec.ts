import * as vm from 'vm';
import { ArgumentsHost, HttpException, HttpStatus, INestApplicationContext } from '@nestjs/common';
import { ErrorOccurrenceReporter, resolveErrorOccurrenceSink } from './error-occurrence-reporter';
import { ERROR_OCCURRENCE_SINK, IErrorOccurrenceSink, IHttpErrorOccurrence } from './error-occurrence-sink';

const INVOICE_ID = '4c1b7d1e-1f7a-4f60-9a51-1c7d2d6b8a01';

function hostOf(request: Record<string, unknown>): ArgumentsHost {
	return {
		switchToHttp: () => ({ getRequest: () => request, getResponse: () => ({}) })
	} as unknown as ArgumentsHost;
}

const invoiceRequest = {
	method: 'GET',
	originalUrl: `/api/invoices/${INVOICE_ID}?token=s3cr3t-value&page=2`,
	url: `/invoices/${INVOICE_ID}`,
	route: { path: '/api/invoices/:id' },
	params: { id: INVOICE_ID, rest: ['a', 'b'] },
	headers: { authorization: 'Bearer abc.def.ghi', cookie: 'session=1' },
	body: { password: 'Marie-password' }
};

function recordingSink(): IErrorOccurrenceSink & { received: IHttpErrorOccurrence[] } {
	const received: IHttpErrorOccurrence[] = [];
	return { received, recordHttpError: (occurrence) => received.push(occurrence) };
}

describe('ErrorOccurrenceReporter', () => {
	it('hands nothing over while no sink is bound', () => {
		const reporter = new ErrorOccurrenceReporter();

		expect(() =>
			reporter.report(new HttpException('down', HttpStatus.SERVICE_UNAVAILABLE), hostOf(invoiceRequest))
		).not.toThrow();
	});

	it('hands over an error answered with 500 or above, with the facts of its request', () => {
		const sink = recordingSink();
		const exception = new HttpException('Invoice could not be read', HttpStatus.INTERNAL_SERVER_ERROR);

		new ErrorOccurrenceReporter(sink).report(exception, hostOf(invoiceRequest));

		expect(sink.received).toHaveLength(1);
		const [occurrence] = sink.received;
		expect(occurrence.httpStatus).toBe(500);
		expect(occurrence.error).toBe(exception);
		expect(occurrence.method).toBe('GET');
		expect(occurrence.route).toBe('/api/invoices/:id');
		expect(occurrence.params).toEqual({ id: INVOICE_ID });
		expect(occurrence.occurredAt).toBeInstanceOf(Date);
		expect(occurrence.tenantId).toBeNull();
		expect(occurrence.userId).toBeNull();
	});

	it('never hands over the query string, the headers or the body of the request', () => {
		const sink = recordingSink();

		new ErrorOccurrenceReporter(sink).report(new HttpException('boom', 502), hostOf(invoiceRequest));

		const handed = JSON.stringify(sink.received[0]);
		expect(sink.received[0].path).toBe(`/api/invoices/${INVOICE_ID}`);
		expect(handed).not.toContain('s3cr3t-value');
		expect(handed).not.toContain('page=2');
		expect(handed).not.toContain('Bearer');
		expect(handed).not.toContain('session=1');
		expect(handed).not.toContain('Marie-password');
	});

	it('hands over nothing for an error answered below 500', () => {
		const sink = recordingSink();
		const reporter = new ErrorOccurrenceReporter(sink);

		reporter.report(new HttpException('missing', HttpStatus.NOT_FOUND), hostOf(invoiceRequest));
		reporter.report(new HttpException('conflict', HttpStatus.CONFLICT), hostOf(invoiceRequest));
		reporter.report(new HttpException('teapot', 499), hostOf(invoiceRequest));

		expect(sink.received).toHaveLength(0);
	});

	it('hands over the exception that was thrown when the reply answered another one', () => {
		const sink = recordingSink();
		const thrown = new Error('socket hang up');

		new ErrorOccurrenceReporter(sink).report(new HttpException('Internal server error', 500), hostOf({}), thrown);

		expect(sink.received[0].error).toBe(thrown);
		expect(sink.received[0].path).toBeNull();
		expect(sink.received[0].route).toBeNull();
		expect(sink.received[0].params).toEqual({});
	});

	it('never throws, whatever the sink does', () => {
		const throwing: IErrorOccurrenceSink = {
			recordHttpError: () => {
				throw new Error('buffer broken');
			}
		};
		const rejecting = {
			recordHttpError: () => Promise.reject(new Error('flush refused'))
		} as unknown as IErrorOccurrenceSink;
		const exception = new HttpException('boom', 500);

		expect(() => new ErrorOccurrenceReporter(throwing).report(exception, hostOf(invoiceRequest))).not.toThrow();
		expect(() => new ErrorOccurrenceReporter(rejecting).report(exception, hostOf(invoiceRequest))).not.toThrow();
	});

	it('ignores the rejection of a promise from another realm', async () => {
		const foreign = vm.runInNewContext('new Promise(() => undefined)') as PromiseLike<void>;
		const then = jest.spyOn(foreign, 'then');
		const sink = { recordHttpError: () => foreign } as unknown as IErrorOccurrenceSink;

		new ErrorOccurrenceReporter(sink).report(new HttpException('boom', 500), hostOf(invoiceRequest));
		await new Promise((resolve) => setImmediate(resolve));

		expect(foreign instanceof Promise).toBe(false);
		expect(then).toHaveBeenCalledWith(expect.any(Function), expect.any(Function));
	});

	it('never throws on a host without a request', () => {
		const sink = recordingSink();
		const broken = {
			switchToHttp: () => {
				throw new Error('no http');
			}
		} as unknown as ArgumentsHost;

		expect(() => new ErrorOccurrenceReporter(sink).report(new HttpException('boom', 500), broken)).not.toThrow();
		expect(sink.received).toHaveLength(0);
	});
});

describe('resolveErrorOccurrenceSink', () => {
	it('answers the sink a module of the application bound', () => {
		const sink = recordingSink();
		const get = jest.fn().mockReturnValue(sink);
		const app = { get } as unknown as INestApplicationContext;

		expect(resolveErrorOccurrenceSink(app)).toBe(sink);
		expect(get).toHaveBeenCalledWith(ERROR_OCCURRENCE_SINK, { strict: false });
	});

	it('answers none while nothing is bound', () => {
		const app = {
			get: () => {
				throw new Error('Nest could not find ERROR_OCCURRENCE_SINK element');
			}
		} as unknown as INestApplicationContext;

		expect(resolveErrorOccurrenceSink(app)).toBeNull();
	});
});

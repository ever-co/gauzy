import { ArgumentsHost, BadRequestException, HttpException, HttpStatus } from '@nestjs/common';
import { ApiErrorCode } from './api-error-codes';
import { ApiException } from './api-exception';
import { ApiExceptionFilter } from './api-exception.filter';
import { DatabaseErrorFilter } from './database-error.filter';
import { ErrorOccurrenceReporter } from './error-occurrence-reporter';
import { IErrorOccurrenceSink, IHttpErrorOccurrence } from './error-occurrence-sink';

/**
 * The two global filters with a sink bound: each server error reaches it once, after its reply is written, and every
 * reply is the one the filters write with nothing bound. The filters' own specs, which bind nothing, are unchanged.
 */

/** What happened, in order: the replies written and the errors the sink received. */
type Event = { kind: 'reply'; status: number; body: string } | { kind: 'sink'; occurrence: IHttpErrorOccurrence };

const request = { method: 'POST', url: '/api/invoices', originalUrl: '/api/invoices?draft=true', params: {} };
const response = {};

const host = {
	getType: () => 'http',
	switchToHttp: () => ({ getResponse: () => response, getRequest: () => request }),
	getArgByIndex: (index: number) => (index === 0 ? request : response)
} as unknown as ArgumentsHost;

function adapterRecording(events: Event[]) {
	return {
		reply: (_res: unknown, body: unknown, status: number) => {
			events.push({ kind: 'reply', status, body: JSON.stringify(body) });
		},
		isHeadersSent: () => false,
		end: () => undefined,
		status: () => undefined
	};
}

function sinkRecording(events: Event[]): IErrorOccurrenceSink {
	return { recordHttpError: (occurrence) => events.push({ kind: 'sink', occurrence }) };
}

function driverFailure() {
	return Object.assign(new Error('insert into "invoice" values ($1)'), {
		query: 'insert into "invoice" values ($1)',
		parameters: ['marie@example.com'],
		driverError: { code: '57P01', message: 'terminating connection' }
	});
}

/** The exceptions both filters answer, each a fresh instance. */
const SERVER_ERRORS: Array<[string, () => HttpException]> = [
	['an ApiException', () => new ApiException(HttpStatus.SERVICE_UNAVAILABLE, ApiErrorCode.INTERNAL_ERROR, 'Down.')],
	['a database payload', () => new HttpException(driverFailure(), HttpStatus.INTERNAL_SERVER_ERROR)],
	['a plain HttpException', () => new HttpException('Invoice could not be written', HttpStatus.BAD_GATEWAY)],
	['a database message', () => new HttpException('relation "invoice" does not exist', 500)]
];

function answerWithApiFilter(exception: HttpException, sink?: IErrorOccurrenceSink): Event[] {
	const events: Event[] = [];
	const reporter = new ErrorOccurrenceReporter(sink ?? sinkRecording([]));
	const filter = new ApiExceptionFilter(adapterRecording(events) as never, reporter);
	filter.catch(exception, host);
	return events;
}

function replyOf(events: Event[]) {
	return events.filter((event) => event.kind === 'reply').map((event) => ({ ...event, body: stripTimestamp(event) }));
}

/** The envelope carries the instant it was rendered, which two renders never share. */
function stripTimestamp(event: Event): string {
	if (event.kind !== 'reply') {
		return '';
	}
	const body = JSON.parse(event.body);
	delete body.timestamp;
	return JSON.stringify(body);
}

describe('the global filters with an error occurrence sink bound', () => {
	it.each(SERVER_ERRORS)('hand %s to the sink once, after the reply', (_name, error) => {
		const events: Event[] = [];
		const filter = new ApiExceptionFilter(
			adapterRecording(events) as never,
			new ErrorOccurrenceReporter(sinkRecording(events))
		);

		filter.catch(error(), host);

		expect(events.map((event) => event.kind)).toEqual(['reply', 'sink']);
	});

	it.each(SERVER_ERRORS)('write the same reply for %s as with nothing bound', (_name, error) => {
		const bound: Event[] = [];
		const unbound: Event[] = [];
		const withSink = new ApiExceptionFilter(
			adapterRecording(bound) as never,
			new ErrorOccurrenceReporter(sinkRecording(bound))
		);
		const withoutSink = new ApiExceptionFilter(adapterRecording(unbound) as never);

		withSink.catch(error(), host);
		withoutSink.catch(error(), host);

		expect(replyOf(bound)).toEqual(replyOf(unbound));
	});

	it('hand the sink the exception as it was thrown, with the status of its reply', () => {
		const events: Event[] = [];
		const exception = new HttpException(driverFailure(), HttpStatus.INTERNAL_SERVER_ERROR);

		answerWithApiFilter(exception, sinkRecording(events));

		const [received] = events;
		expect(received.kind).toBe('sink');
		if (received.kind === 'sink') {
			expect(received.occurrence.error).toBe(exception);
			expect(received.occurrence.httpStatus).toBe(500);
			expect(received.occurrence.path).toBe('/api/invoices');
		}
	});

	it('hand the sink nothing for an error answered below 500', () => {
		const events: Event[] = [];

		answerWithApiFilter(new BadRequestException(driverFailure()), sinkRecording(events));
		answerWithApiFilter(new HttpException('Invoice not found', HttpStatus.NOT_FOUND), sinkRecording(events));
		answerWithApiFilter(
			new ApiException(HttpStatus.CONFLICT, ApiErrorCode.ENTITY_VERSION_CONFLICT, 'Modified.'),
			sinkRecording(events)
		);

		expect(events).toHaveLength(0);
	});

	it('answer as before when the sink throws', () => {
		const events: Event[] = [];
		const throwing: IErrorOccurrenceSink = {
			recordHttpError: () => {
				throw new Error('buffer broken');
			}
		};
		const filter = new ApiExceptionFilter(adapterRecording(events) as never, new ErrorOccurrenceReporter(throwing));

		expect(() => filter.catch(new HttpException('Upstream failed', HttpStatus.BAD_GATEWAY), host)).not.toThrow();
		expect(events).toEqual([
			{ kind: 'reply', status: 502, body: '{"statusCode":502,"message":"Upstream failed"}' }
		]);
	});

	it('hand a server error the database filter answers alone to the sink once, after the reply', () => {
		const events: Event[] = [];
		const filter = new DatabaseErrorFilter(
			adapterRecording(events) as never,
			new ErrorOccurrenceReporter(sinkRecording(events))
		);

		filter.catch(new HttpException(driverFailure(), HttpStatus.INTERNAL_SERVER_ERROR), host);
		filter.catch(new HttpException('Upstream failed', HttpStatus.BAD_GATEWAY), host);

		expect(events.map((event) => event.kind)).toEqual(['reply', 'sink', 'reply', 'sink']);
	});

	it('leave a context without an HTTP reply to its own handler, reporting nothing', () => {
		const events: Event[] = [];
		const graphQlHost = { ...host, getType: () => 'graphql' } as unknown as ArgumentsHost;
		const filter = new ApiExceptionFilter(
			adapterRecording(events) as never,
			new ErrorOccurrenceReporter(sinkRecording(events))
		);
		const exception = new HttpException('boom', 500);

		expect(() => filter.catch(exception, graphQlHost)).toThrow(exception);
		expect(events).toHaveLength(0);
	});
});

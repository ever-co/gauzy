/**
 * The sink the global filters hand each server error to: it keeps a scrubbed, fingerprinted occurrence in a bounded
 * buffer, drops and counts what comes while the buffer is full, and never throws into the filter. It takes nothing
 * unless the deployment switched capture on, and masks a bounded prefix of a long message or frame only.
 *
 * `@gauzy/core` is the request log's redaction and the database error rules the scrubber reads by: its barrel boots
 * the whole application.
 */
jest.mock('@gauzy/core', () => ({
	...jest.requireActual('@gauzy/core/src/lib/logger/http-request-logger/redact-request-url'),
	...jest.requireActual('@gauzy/core/src/lib/core/errors/database-error')
}));

import { HttpException, Logger } from '@nestjs/common';
import { AdminErrorKind } from '@gauzy/contracts';
import { IHttpErrorOccurrence } from '@gauzy/core';
import * as deadLetterMask from '../dead-letters/dead-letter-mask';
import { ADMIN_ERROR_CAPTURE_ENV } from './admin-error-capture-switch';
import { ERROR_BUFFER_CAPACITY, ErrorOccurrenceSink } from './error-occurrence.sink';
import { MASKED_TEXT_MAX_LENGTH } from './error-scrubber';

const ACME_TENANT = '11111111-1111-4111-8111-111111111111';
const ACME_ORGANIZATION = '22222222-2222-4222-8222-222222222222';
const MARIE = '33333333-3333-4333-8333-333333333333';
const INVOICE_ID = '4c1b7d1e-1f7a-4f60-9a51-1c7d2d6b8a01';
/** Built at run time, so no source line holds a literal shaped like a provider token. */
const CARD_TOKEN = ['tok', 'live', '9a8b7c6d5e4f3a2b1c0d'].join('_');

/** The same failure, thrown at the same place, about the given invoice and recipient. */
function sendingFailed(invoiceId: string, recipient: string): HttpException {
	return new HttpException(`Invoice ${invoiceId} could not be sent to ${recipient}`, 500);
}

function invoiceFailure(
	facts: Partial<IHttpErrorOccurrence> = {},
	invoiceId = INVOICE_ID,
	recipient = 'marie@example.com'
): IHttpErrorOccurrence {
	return {
		occurredAt: new Date('2026-12-07T09:00:00.000Z'),
		httpStatus: 500,
		error: sendingFailed(invoiceId, recipient),
		method: 'POST',
		route: '/api/invoices/:id/send',
		path: `/api/invoices/${INVOICE_ID}/send`,
		params: { id: INVOICE_ID },
		traceId: 'f3a1c2d4e5b60718293a4b5c6d7e8f90',
		tenantId: ACME_TENANT,
		organizationId: ACME_ORGANIZATION,
		userId: MARIE,
		...facts
	};
}

/** The sink of a process where a tenant uses the console. */
function takingSink(): ErrorOccurrenceSink {
	const sink = new ErrorOccurrenceSink();
	sink.takeHttpErrors(true);
	return sink;
}

/** Sets a variable of the process, or removes it for `undefined`. */
function setEnv(name: string, value: string | undefined): void {
	if (value === undefined) {
		delete process.env[name];
	} else {
		process.env[name] = value;
	}
}

describe('ErrorOccurrenceSink', () => {
	const release = process.env['GAUZY_APP_VERSION'];
	const capture = process.env[ADMIN_ERROR_CAPTURE_ENV];

	beforeEach(() => {
		process.env['GAUZY_APP_VERSION'] = '98.4.0';
		process.env[ADMIN_ERROR_CAPTURE_ENV] = 'true';
		jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
	});

	afterEach(() => {
		if (release === undefined) {
			delete process.env['GAUZY_APP_VERSION'];
		} else {
			process.env['GAUZY_APP_VERSION'] = release;
		}
		setEnv(ADMIN_ERROR_CAPTURE_ENV, capture);
		jest.restoreAllMocks();
	});

	it('keeps a server error as an occurrence of its group, with its tenant, organization, user and record', () => {
		const sink = takingSink();

		sink.recordHttpError(invoiceFailure());

		const [draft] = sink.drain();
		expect(draft.group).toEqual({
			fingerprint: expect.stringMatching(/^[\da-f]{64}$/),
			kind: AdminErrorKind.HTTP,
			errorType: 'HttpException',
			message: 'Invoice {id} could not be sent to [REDACTED]',
			routeOrJob: 'POST /api/invoices/:id/send'
		});
		expect(draft.occurrence).toEqual({
			occurredAt: new Date('2026-12-07T09:00:00.000Z'),
			traceId: 'f3a1c2d4e5b60718293a4b5c6d7e8f90',
			tenantId: ACME_TENANT,
			organizationId: ACME_ORGANIZATION,
			userId: MARIE,
			httpStatus: 500,
			method: 'POST',
			path: '/api/invoices/:id/send',
			recordType: 'invoices',
			recordId: INVOICE_ID,
			jobExecutionId: null,
			deadLetterId: null,
			release: '98.4.0',
			stack: expect.stringMatching(/^HttpException: Invoice \{id\} could not be sent to \[REDACTED\]\n {4}at /)
		});
	});

	it('stores nothing the client sent that is no id: no email, token, quoted value or query', () => {
		const sink = takingSink();
		const error = new HttpException(`Payment "Acme card" refused for token=${CARD_TOKEN}`, 502);

		sink.recordHttpError(invoiceFailure({ error }));

		const stored = JSON.stringify(sink.drain());
		expect(stored).not.toContain('marie@example.com');
		expect(stored).not.toContain('Acme card');
		expect(stored).not.toContain(CARD_TOKEN);
	});

	it('gives two failures of the same kind the same group, whatever record they were about', () => {
		const sink = takingSink();
		const otherInvoice = '7e2a9c10-3b4d-4e5f-8a6b-0c1d2e3f4a5b';

		sink.recordHttpError(invoiceFailure());
		sink.recordHttpError(invoiceFailure({ params: { id: otherInvoice } }, otherInvoice, 'lea@example.com'));

		const [first, second] = sink.drain();
		expect(second.group.fingerprint).toBe(first.group.fingerprint);
		expect(second.occurrence.recordId).toBe(otherInvoice);
	});

	it('holds at most its capacity, and drops and counts what comes while it is full', () => {
		const sink = takingSink();

		for (let index = 0; index < ERROR_BUFFER_CAPACITY + 3; index++) {
			sink.recordHttpError(invoiceFailure());
		}

		expect(sink.size()).toBe(ERROR_BUFFER_CAPACITY);
		expect(sink.dropped()).toBe(3);
		expect(Logger.prototype.warn).toHaveBeenCalledTimes(1);
	});

	it('takes again once a flush emptied it', () => {
		const sink = takingSink();
		sink.recordHttpError(invoiceFailure());

		expect(sink.drain()).toHaveLength(1);
		expect(sink.size()).toBe(0);

		sink.recordHttpError(invoiceFailure());
		expect(sink.size()).toBe(1);
	});

	it('takes no server error while no tenant uses the console, and takes them again once one does', () => {
		const sink = new ErrorOccurrenceSink();

		sink.recordHttpError(invoiceFailure());
		expect(sink.size()).toBe(0);
		expect(sink.dropped()).toBe(0);

		sink.takeHttpErrors(true);
		sink.recordHttpError(invoiceFailure());
		sink.takeHttpErrors(false);
		sink.recordHttpError(invoiceFailure());
		expect(sink.size()).toBe(1);
	});

	it('never throws, and counts an error it cannot take as dropped', () => {
		const sink = takingSink();
		const unreadable = invoiceFailure({ params: null as unknown as Record<string, string> });

		expect(() => sink.recordHttpError(unreadable)).not.toThrow();
		expect(() =>
			sink.take(() => {
				throw new Error('cannot scrub');
			})
		).not.toThrow();
		expect(sink.size()).toBe(0);
		expect(sink.dropped()).toBe(2);
	});

	it('masks no more than the first 4 KB of an 80 KB message or frame, cut before a word', () => {
		const masked = jest.spyOn(deadLetterMask, 'maskDeadLetterText');
		const messageStart = 'eyJ'.repeat(1_300);
		const message = `${messageStart} ${'eyJ'.repeat(26_000)}`;
		const frameStart = `at handler ${'a.'.repeat(1_900)}`;
		const error = new HttpException(message, 500);
		error.stack = [
			`HttpException: ${message}`,
			`    ${frameStart} ${'a.'.repeat(40_000)}`,
			...Array.from({ length: 30 }, () => `    at ${'a.'.repeat(2_000)}`)
		].join('\n');
		const sink = takingSink();

		sink.recordHttpError(invoiceFailure({ error }));

		const texts = masked.mock.calls.map(([text]) => String(text));
		expect(message.length).toBeGreaterThan(80_000);
		expect(texts).toContain(messageStart);
		expect(texts).toContain(frameStart);
		expect(Math.max(...texts.map((text) => text.length))).toBeLessThanOrEqual(MASKED_TEXT_MAX_LENGTH);
		const frameText = texts.filter((text) => text.startsWith('at')).join('');
		expect(frameText.length).toBeLessThanOrEqual(MASKED_TEXT_MAX_LENGTH);
		expect(sink.size()).toBe(1);
	});

	describe('while the deployment has not switched capture on', () => {
		it.each([
			['unset', undefined],
			['empty', ''],
			['false', 'false']
		])('takes nothing, %s, even while a tenant uses the console', (_name, value) => {
			setEnv(ADMIN_ERROR_CAPTURE_ENV, value);
			const sink = takingSink();
			const draft = jest.fn();

			sink.recordHttpError(invoiceFailure());
			sink.take(draft);

			expect(sink.isCapturing()).toBe(false);
			expect(draft).not.toHaveBeenCalled();
			expect(sink.size()).toBe(0);
			expect(sink.dropped()).toBe(0);
			expect(Logger.prototype.warn).not.toHaveBeenCalled();
		});

		it('takes nothing for a value it does not understand, and says so once without the value', () => {
			process.env[ADMIN_ERROR_CAPTURE_ENV] = 'yes-7f3a';
			const sink = takingSink();

			sink.recordHttpError(invoiceFailure());

			expect(sink.size()).toBe(0);
			expect(Logger.prototype.warn).toHaveBeenCalledTimes(1);
			expect(Logger.prototype.warn).toHaveBeenCalledWith(expect.stringContaining(ADMIN_ERROR_CAPTURE_ENV));
			expect(Logger.prototype.warn).not.toHaveBeenCalledWith(expect.stringContaining('yes-7f3a'));
		});
	});
});

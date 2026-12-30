/**
 * What the error log keeps of a server error: never a secret, a token, an email address, a request body or a query
 * string, the driver's own text never, and at most the first 4 KB of the stack.
 *
 * `@gauzy/core` is the request log's redaction and the database error rules the scrubber reads by: its barrel boots
 * the whole application.
 */
jest.mock('@gauzy/core', () => ({
	...jest.requireActual('@gauzy/core/src/lib/logger/http-request-logger/redact-request-url'),
	...jest.requireActual('@gauzy/core/src/lib/core/errors/database-error')
}));

import { HttpException, InternalServerErrorException } from '@nestjs/common';
import { IHttpErrorOccurrence, REDACTED_VALUE } from '@gauzy/core';
import {
	MASKED_TEXT_MAX_LENGTH,
	maskSecrets,
	scrubError,
	scrubRequest,
	scrubStackText,
	STACK_MAX_LENGTH,
	stackOf
} from './error-scrubber';

const INVOICE_ID = '4c1b7d1e-1f7a-4f60-9a51-1c7d2d6b8a01';
const ORGANIZATION_ID = '9d0f3c55-2b1e-4c4e-8f3a-6a7b8c9d0e1f';
/** Built at run time, so no source line holds a whole signed token. */
// cspell:disable-next-line
const JWT = ['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiJtYXJpZSJ9', 'c2lnbmF0dXJlLXZhbHVl'].join('.');
/** Built at run time, so no source line holds a literal shaped like a provider key. */
const API_KEY = ['sk', 'live', '4f9a8b7c6d5e4f3a2b1c0d9e'].join('_');
/** A basic credential too short to look like a key, and a key of a scheme other than bearer or basic. */
const SHORT_BASIC = ['YT', 'pi'].join('');
const SCHEME_KEY = ['live', 'secret'].join('_');

function occurrenceOf(facts: Partial<IHttpErrorOccurrence>): IHttpErrorOccurrence {
	return {
		occurredAt: new Date('2026-12-07T09:00:00.000Z'),
		httpStatus: 500,
		error: new Error('boom'),
		method: 'GET',
		route: null,
		path: null,
		params: {},
		traceId: null,
		tenantId: null,
		organizationId: null,
		userId: null,
		...facts
	};
}

function driverFailure() {
	return Object.assign(new Error(`insert into "user" ("email") values ('marie@example.com')`), {
		query: `insert into "user" ("email") values ($1)`,
		parameters: ['marie@example.com', 'Marie-password'],
		driverError: { code: '23505', message: 'duplicate key value violates unique constraint "user_email"' }
	});
}

describe('maskSecrets', () => {
	it.each([
		['a JSON Web Token', `token ${JWT} expired`, JWT],
		['a JSON Web Token in brackets', `refused (${JWT})`, JWT],
		['an email address', 'no user marie@example.com', 'marie@example.com'],
		['an API key', `key ${API_KEY} refused`, API_KEY],
		['a bearer credential', 'Authorization: Bearer abcdef123456', 'abcdef123456'],
		['a short basic credential', `Authorization: Basic ${SHORT_BASIC}`, SHORT_BASIC],
		['a key of another authorization scheme', `Authorization: ApiKey ${SCHEME_KEY} refused`, SCHEME_KEY],
		['a password pair', 'password=Marie-password failed', 'Marie-password'],
		['URL credentials', 'connect postgres://gauzy:hidden-word@db:5432/gauzy refused', 'hidden-word']
	])('masks %s', (_name, text, secret) => {
		const masked = maskSecrets(text);

		expect(masked).not.toContain(secret);
		expect(masked).toContain(REDACTED_VALUE);
	});

	it('reads a long text with no email address in linear time', () => {
		const text = `failed ${'x'.repeat(100_000)} with no mailbox`;

		const startedAt = performance.now();
		const masked = maskSecrets(text);
		const elapsedMs = performance.now() - startedAt;

		expect(masked).toBe(text);
		expect(elapsedMs).toBeLessThan(1_000);
	});

	it('keeps an id, a word, a path and a short code', () => {
		const text = `Invoice ${INVOICE_ID} of order 42 failed in /app/dist/invoice.service.js with ETIMEDOUT`;

		expect(maskSecrets(text)).toBe(text);
	});
});

describe('scrubError', () => {
	it('keeps the type, the message and the frames of an error', () => {
		const error = new TypeError('Cannot read properties of undefined');

		const scrubbed = scrubError(error);

		expect(scrubbed.errorType).toBe('TypeError');
		expect(scrubbed.message).toBe('Cannot read properties of undefined');
		expect(scrubbed.frames.length).toBeGreaterThan(0);
		expect(scrubbed.frames.every((frame) => frame.startsWith('at '))).toBe(true);
	});

	it('reads the type and frames of the cause an HTTP exception wraps', () => {
		const cause = new RangeError('Invalid time value');
		const exception = new InternalServerErrorException('Report failed', { cause });

		const scrubbed = scrubError(exception);

		expect(scrubbed.errorType).toBe('RangeError');
		expect(scrubbed.message).toBe('Invalid time value');
	});

	it('describes a database failure by its code, never by the driver text, the statement or its values', () => {
		const exception = new HttpException(driverFailure(), 500);

		const scrubbed = scrubError(exception);
		const kept = JSON.stringify(scrubbed);

		expect(scrubbed.errorType).toBe('Error');
		expect(kept).not.toContain('insert into');
		expect(kept).not.toContain('marie@example.com');
		expect(kept).not.toContain('Marie-password');
		expect(kept).not.toContain('user_email');
	});

	it('replaces driver text thrown as a message', () => {
		const exception = new HttpException('relation "invoice" does not exist: SELECT * FROM "invoice" WHERE 1', 500);

		expect(scrubError(exception).message).not.toContain('SELECT');
	});

	it('masks the secrets of a message', () => {
		const exception = new HttpException(`Upstream refused api_key=${API_KEY} for marie@example.com`, 502);

		const scrubbed = scrubError(exception);

		expect(scrubbed.message).not.toContain(API_KEY);
		expect(scrubbed.message).not.toContain('marie@example.com');
	});

	it('masks the first 4 KB of a long message only, without the word the cut falls in', () => {
		const padding = 'x'.repeat(MASKED_TEXT_MAX_LENGTH - 'connect postgres://gauzy:hid'.length - 1);
		const error = new Error(`${padding} connect postgres://gauzy:hidden-word@db refused ${'eyJ'.repeat(27_000)}`);

		const scrubbed = scrubError(error);

		expect(scrubbed.message).toBe(`${padding} connect`);
		expect(scrubbed.frames.join('').length).toBeLessThanOrEqual(MASKED_TEXT_MAX_LENGTH);
	});

	it('names a value thrown that is no error', () => {
		const scrubbed = scrubError('socket closed');

		expect(scrubbed).toEqual({ errorType: 'Error', message: 'socket closed', frames: [] });
	});
});

describe('scrubStackText', () => {
	it('reads the type, the message and the frames the run ledger stored', () => {
		const text = [
			'QueryFailedError: deadlock detected',
			'    at PostgresQueryRunner.query (/app/node_modules/typeorm/driver/postgres/PostgresQueryRunner.js:219:19)',
			'    at async InvoiceReminderJob.run (/app/dist/invoice-reminder.job.js:42:7)'
		].join('\n');

		const scrubbed = scrubStackText(text);

		expect(scrubbed.errorType).toBe('QueryFailedError');
		expect(scrubbed.message).toBe('deadlock detected');
		expect(scrubbed.frames).toHaveLength(2);
	});

	it('reads a message stored alone, and none', () => {
		expect(scrubStackText('Scheduled job "billing" timed out after 30000ms.')).toEqual({
			errorType: 'Error',
			message: 'Scheduled job "billing" timed out after 30000ms.',
			frames: []
		});
		expect(scrubStackText(null)).toEqual({ errorType: 'Error', message: '', frames: [] });
	});

	it('masks a credential pair that heads a stored failure, and keeps the type of an error named after a secret', () => {
		const password = ['hunter', 'two'].join('');

		const pair = scrubStackText(`password: ${password}\n    at Sender.send (/app/sender.js:1:1)`);
		const expired = scrubStackText('TokenExpiredError: jwt expired');

		expect(pair.errorType).toBe('Error');
		expect(stackOf(pair.errorType, pair.message, pair.frames)).not.toContain(password);
		expect(expired).toEqual({ errorType: 'TokenExpiredError', message: 'jwt expired', frames: [] });
	});

	it('masks the secrets of a stored failure, on every line', () => {
		const text = `Error: webhook https://hooks.example.com/in?token=${API_KEY} refused\n    at Sender.send (/app/sender.js:1:1)`;

		expect(JSON.stringify(scrubStackText(text))).not.toContain(API_KEY);
	});
});

describe('stackOf', () => {
	it('writes the type, the message and the frames, and keeps the first 4 KB only', () => {
		const frames = Array.from({ length: 400 }, (_, index) => `at Step${index}.run (/app/step.js:${index}:1)`);

		const stack = stackOf('TypeError', 'Cannot read "{value}"', frames);

		expect(stack.startsWith('TypeError: Cannot read "{value}"\n    at Step0.run')).toBe(true);
		expect(stack.length).toBe(STACK_MAX_LENGTH);
	});
});

describe('scrubRequest', () => {
	it('keeps the method, the declared route and the record it names', () => {
		const occurrence = occurrenceOf({
			method: 'put',
			route: '/api/organization/:organizationId/invoices/:id',
			path: `/api/organization/${ORGANIZATION_ID}/invoices/${INVOICE_ID}`,
			params: { organizationId: ORGANIZATION_ID, id: INVOICE_ID }
		});

		expect(scrubRequest(occurrence)).toEqual({
			method: 'PUT',
			path: '/api/organization/:organizationId/invoices/:id',
			recordType: 'invoices',
			recordId: INVOICE_ID
		});
	});

	it('keeps no parameter that names no record by its id', () => {
		const occurrence = occurrenceOf({
			route: '/api/public/invoice/:id/:token',
			path: `/api/public/invoice/${INVOICE_ID}/${JWT}`,
			params: { id: INVOICE_ID, token: JWT }
		});

		const scrubbed = scrubRequest(occurrence);

		expect(JSON.stringify(scrubbed)).not.toContain(JWT);
		expect(scrubbed.recordType).toBe('invoice');
		expect(scrubbed.recordId).toBe(INVOICE_ID);
	});

	it('redacts the requested path by the request log rule when no route matched', () => {
		const occurrence = occurrenceOf({ path: `/api/shared-entity/token/${API_KEY}` });

		const scrubbed = scrubRequest(occurrence);

		expect(scrubbed.path).toBe(`/api/shared-entity/token/${REDACTED_VALUE}`);
		expect(scrubbed.recordId).toBeNull();
	});

	it('keeps no method HTTP does not spell', () => {
		expect(scrubRequest(occurrenceOf({ method: 'GET /admin' })).method).toBeNull();
		expect(scrubRequest(occurrenceOf({ method: null })).method).toBeNull();
	});
});

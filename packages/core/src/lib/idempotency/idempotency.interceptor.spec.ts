/**
 * What a retry under a failed key is answered with.
 *
 * The kernel's promise is that a key whose request was refused replays *the refusal* — and the audit
 * that produced this suite found it replaying the status alone. A client that retries a `428` and is
 * handed a bodyless `428` cannot tell which precondition it missed, which idempotency key was reused or
 * what the payer refusal said, so the code it switches on is gone exactly when it is needed. The record
 * therefore keeps the body the caller saw, and this suite drives the real interceptor twice over an
 * in-memory store to pin both halves: the write, and the replay.
 */
import { HttpException, HttpStatus } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Exclude } from 'class-transformer';
import { from, lastValueFrom } from 'rxjs';
import { RequestContext } from '../core/context/request-context';
import { ApiException } from '../core/errors/api-exception';
import { ApiErrorCode } from '../core/errors/api-error-codes';
import { IDEMPOTENT_METADATA_KEY } from './idempotency.policy';
import { IdempotencyInterceptor } from './idempotency.interceptor';

const SCOPE = 'subscription.bill';
const KEY = 'probe-key-12345678';

/** The store, in memory, keyed the way the kernel keys a row. */
function keyStore() {
	const rows = new Map<string, any>();
	let sequence = 0;

	return {
		rows,
		claim: jest.fn(async (input: any) => {
			const existing = rows.get(`${input.scope}:${input.key}`);

			if (existing && existing.requestHash !== input.requestHash) {
				return { outcome: 'REUSED_KEY', record: existing };
			}

			if (existing) {
				return {
					outcome: 'REPLAYED',
					record: existing,
					response: { status: existing.responseStatus, body: existing.responseBody }
				};
			}

			const record = { id: `key-${++sequence}`, ...input, status: 'IN_PROGRESS' };
			rows.set(`${input.scope}:${input.key}`, record);

			return { outcome: 'CLAIMED', record };
		}),
		complete: jest.fn(async (id: string, completion: any) => {
			for (const row of rows.values()) {
				if (row.id === id) {
					Object.assign(row, completion, { status: 'COMPLETED' });
				}
			}

			return undefined;
		}),
		fail: jest.fn(async (id: string, completion: any) => {
			for (const row of rows.values()) {
				if (row.id === id) {
					Object.assign(row, completion, { status: 'FAILED' });
				}
			}

			return undefined;
		})
	};
}

/** One HTTP request through the interceptor. */
function request(key?: string) {
	return {
		method: 'POST',
		originalUrl: '/api/subscriptions/sub-1/bill',
		params: { id: 'sub-1' },
		query: {},
		body: {},
		headers: key === undefined ? {} : { 'idempotency-key': key }
	};
}

/**
 * The surface: one route, whose handler is whatever the case needs.
 *
 * The metadata is written by hand because the suite drives the interceptor directly rather than through
 * a controller — what the decorator records is what the interceptor reads, and the policy suite already
 * pins the decorator itself.
 */
function surface(handler: () => Promise<unknown>, options: object = {}) {
	const store = keyStore();
	const interceptor = new IdempotencyInterceptor(store as never, new Reflector());
	const prototype = { bill: handler };
	const response = {
		statusCode: 0,
		status(code: number) {
			this.statusCode = code;

			return this;
		},
		setHeader: () => undefined
	};

	Reflect.defineMetadata(IDEMPOTENT_METADATA_KEY, { scope: SCOPE, required: false, ...options }, prototype.bill);

	const send = async (input: ReturnType<typeof request>) => {
		const context = {
			getType: () => 'http',
			getClass: () => class Controller {},
			getHandler: () => prototype.bill,
			switchToHttp: () => ({ getRequest: () => input, getResponse: () => response })
		} as never;

		try {
			// `from(...)` rather than a hand-written observable: `lastValueFrom` is what the interceptor
			// uses, and a double that is not an Observable escapes as an unhandled rejection instead of
			// reaching the assertion.
			const body = await lastValueFrom(
				interceptor.intercept(context, { handle: () => from(handler()) } as never) as never
			);

			return { status: response.statusCode, body, thrown: false };
		} catch (error) {
			return { status: response.statusCode, body: error, thrown: true };
		}
	};

	return { send, store, response };
}

describe('a key whose request was refused', () => {
	it('records the refusal body, not only its status', async () => {
		const refused = new ApiException(
			HttpStatus.PRECONDITION_REQUIRED,
			ApiErrorCode.VERSION_REQUIRED,
			'This write must state the version it was based on.'
		);
		const { send, store } = surface(async () => {
			throw refused;
		});

		await send(request(KEY));

		// Control: the row this pins is the one a client's retry reads. Recording the status alone left
		// every replay bodyless, so a caller could not tell a missing precondition from a payer refusal.
		const row = [...store.rows.values()][0];

		expect(row.status).toBe('FAILED');
		expect(row.responseStatus).toBe(HttpStatus.PRECONDITION_REQUIRED);
		expect(row.responseBody).toMatchObject({ code: ApiErrorCode.VERSION_REQUIRED });
		expect(String(row.responseBody.message)).toContain('state the version');
	});

	it('replays that body at that status when the caller retries', async () => {
		let attempts = 0;
		const { send } = surface(async () => {
			attempts += 1;

			throw new HttpException({ message: 'The payer was refused.', code: 'SUBSCRIPTION_PAYER_MISSING' }, 409);
		});

		await send(request(KEY));
		const retry = await send(request(KEY));

		// The retry ran no work — the whole point of the key — and what it answers is the first attempt's
		// own refusal: the stored status, and a body a client can branch on. The interceptor answers a
		// replay by setting the status and returning the stored body, which is how a success is replayed
		// too, so the retry is not an exception here — it is the same response the first caller received.
		expect(attempts).toBe(1);
		expect(retry.status).toBe(409);
		expect(retry.body).toMatchObject({ code: 'SUBSCRIPTION_PAYER_MISSING' });
		expect(String((retry.body as Record<string, unknown>).message)).toContain('payer was refused');
	});

	it('keeps the status alone when the thrown value carries no body', async () => {
		const { send, store } = surface(async () => {
			throw new Error('connection terminated unexpectedly');
		});

		await send(request(KEY));

		const row = [...store.rows.values()][0];

		// A non-HTTP failure has no body of its own — the filter builds one — so nothing is invented here.
		expect(row.responseStatus).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
		expect(row.responseBody).toBeUndefined();
	});
});

/**
 * An answer that leaves out what its caller may not see is no answer for another member of the organization, who may
 * see less. A route says so with `perCaller`; without it a key is replayed to whoever sends the same request.
 */
describe('a key another caller presents', () => {
	const sentBy = (id: string) => jest.spyOn(RequestContext, 'currentUserId').mockReturnValue(id);

	afterEach(() => jest.restoreAllMocks());

	it("is refused on a route whose answer is its caller's alone, and still replayed to that caller", async () => {
		const handler = jest.fn(async () => ({ project: 'Seen by the first caller' }));
		const { send } = surface(handler, { perCaller: true });

		sentBy('user-1');
		await send(request(KEY));
		sentBy('user-2');
		const other = await send(request(KEY));
		sentBy('user-1');
		const retry = await send(request(KEY));

		expect(handler).toHaveBeenCalledTimes(1);
		expect(other.thrown).toBe(true);
		expect((other.body as ApiException).getStatus()).toBe(HttpStatus.CONFLICT);
		expect((other.body as ApiException).code).toBe(ApiErrorCode.IDEMPOTENCY_KEY_REUSED);
		expect(retry).toMatchObject({ thrown: false, body: { project: 'Seen by the first caller' } });
	});

	it('is replayed on every other route, as before', async () => {
		const handler = jest.fn(async () => ({ id: 'invoice-1' }));
		const { send } = surface(handler);

		sentBy('user-1');
		await send(request(KEY));
		sentBy('user-2');
		const other = await send(request(KEY));

		expect(handler).toHaveBeenCalledTimes(1);
		expect(other).toMatchObject({ thrown: false, body: { id: 'invoice-1' } });
	});
});

/**
 * A GraphQL retry of a refused mutation (R1-07 of the #10254 review).
 *
 * The REST replay sets the stored status and answers the stored body — the same response the first caller
 * received. Over GraphQL there is no status to set for one field (the response is shared by the whole
 * document), and the stored body is an error envelope, not the field's type: returned as the field's value
 * it made GraphQL answer "Cannot return null for non-nullable field" (INTERNAL_ERROR), or a partly-null
 * object as a success — and the refusal code, the one thing the stored body is kept for, was lost. A
 * replayed refusal is raised again as the refusal it was.
 */
describe('a GraphQL retry of a mutation that was refused', () => {
	function graphqlSurface(handler: () => Promise<unknown>) {
		const store = keyStore();
		const interceptor = new IdempotencyInterceptor(store as never, new Reflector());
		const resolver = { billSubscription: handler };
		const response = { statusCode: 200, status: jest.fn(), setHeader: () => undefined };
		const req = { method: 'POST', headers: {}, res: response };

		Reflect.defineMetadata(IDEMPOTENT_METADATA_KEY, { scope: SCOPE, required: false }, resolver.billSubscription);

		const send = async () => {
			const args = [
				undefined,
				{ input: { id: 'sub-1', idempotencyKey: KEY } },
				{ req, res: response },
				{ fieldName: 'billSubscription', operation: { operation: 'mutation' } }
			];
			const context = {
				getType: () => 'graphql',
				getClass: () => class Resolver {},
				getHandler: () => resolver.billSubscription,
				getArgs: () => args,
				getArgByIndex: (index: number) => args[index]
			} as never;

			try {
				return {
					thrown: false,
					value: await lastValueFrom(interceptor.intercept(context, { handle: () => from(handler()) } as never) as never)
				};
			} catch (error) {
				return { thrown: true, value: error };
			}
		};

		return { send, store, response };
	}

	it('raises the stored refusal again, with its code and status, rather than answering it as the field’s data', async () => {
		let attempts = 0;
		const { send, response } = graphqlSurface(async () => {
			attempts += 1;

			throw new ApiException(HttpStatus.CONFLICT, ApiErrorCode.VERSION_REQUIRED, 'State the version.', {
				field: 'version'
			});
		});

		const first = await send();
		const retry = await send();

		expect(attempts).toBe(1);
		expect(first.thrown).toBe(true);
		expect(retry.thrown).toBe(true);
		expect(retry.value).toBeInstanceOf(ApiException);
		expect((retry.value as ApiException).getStatus()).toBe(HttpStatus.CONFLICT);
		expect((retry.value as ApiException).code).toBe(ApiErrorCode.VERSION_REQUIRED);
		expect((retry.value as ApiException).details).toEqual({ field: 'version' });
		expect(String((retry.value as ApiException).message)).toContain('State the version');
		// The response is the whole document's: one field's replay does not set its status.
		expect(response.status).not.toHaveBeenCalled();
	});

	it('still answers a settled success as the field’s data — control', async () => {
		let attempts = 0;
		const { send } = graphqlSurface(async () => {
			attempts += 1;

			return { id: 'invoice-1', total: '10.00' };
		});

		await send();
		const retry = await send();

		expect(attempts).toBe(1);
		expect(retry).toEqual({ thrown: false, value: { id: 'invoice-1', total: '10.00' } });
	});
});

describe('an answer that leaves a column out', () => {
	class LicenceRow {
		id = 'row-1';
		prefix = 'ABCD';
		issuedAt = new Date('2026-01-02T03:04:05.000Z');

		@Exclude({ toPlainOnly: true })
		digest = 'digest-of-the-row';
	}

	it('is recorded and replayed without that column, wherever the row sits in it', async () => {
		const { send, store } = surface(async () => ({ key: new LicenceRow(), others: [new LicenceRow()] }));

		await send(request(KEY));
		const replayed = await send(request(KEY));

		const row = { id: 'row-1', prefix: 'ABCD', issuedAt: '2026-01-02T03:04:05.000Z' };
		const recorded = [...store.rows.values()][0].responseBody;

		expect(recorded).toEqual({ key: row, others: [row] });
		expect(replayed.body).toEqual(recorded);
	});

	it('still records the row it created', async () => {
		const { send, store } = surface(async () => new LicenceRow());

		await send(request(KEY));

		expect(store.complete).toHaveBeenCalledWith('key-1', expect.objectContaining({ resourceId: 'row-1' }));
	});
});

describe('an answer that holds a credential shown once', () => {
	const CREDENTIAL = 'ABCD-EFGH-IJKL-MNOP';
	const environment = { ...process.env };
	const issue = () => surface(async () => ({ id: 'key-row', plaintextKey: CREDENTIAL }), { secretFields: ['plaintextKey'] });

	afterEach(() => {
		process.env = { ...environment };
	});

	it('is recorded without it in clear, and replayed with it', async () => {
		process.env.ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
		const { send, store } = issue();

		const first = await send(request(KEY));
		const recorded = [...store.rows.values()][0].responseBody;
		const replayed = await send(request(KEY));

		expect(first.body).toEqual({ id: 'key-row', plaintextKey: CREDENTIAL });
		expect(recorded.id).toBe('key-row');
		expect(JSON.stringify(recorded)).not.toContain(CREDENTIAL);
		expect(replayed.body).toEqual(first.body);
	});

	it('is recorded and replayed without it when the installation has no key to seal it with', async () => {
		delete process.env.ENCRYPTION_KEY;
		delete process.env.JWT_SECRET;
		const { send, store } = issue();

		const first = await send(request(KEY));
		const replayed = await send(request(KEY));

		expect(first.body).toEqual({ id: 'key-row', plaintextKey: CREDENTIAL });
		expect([...store.rows.values()][0].responseBody).toEqual({ id: 'key-row' });
		expect(replayed.body).toEqual({ id: 'key-row' });
	});

	it('is replayed as it was recorded when that was before credentials were sealed', async () => {
		const { send, store } = issue();
		await send(request(KEY));
		[...store.rows.values()][0].responseBody = { id: 'key-row', plaintextKey: CREDENTIAL };

		expect((await send(request(KEY))).body).toEqual({ id: 'key-row', plaintextKey: CREDENTIAL });
	});

	it('leaves the credential out of the replay when the key that sealed it is gone', async () => {
		process.env.ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
		const { send } = issue();
		await send(request(KEY));
		process.env.ENCRYPTION_KEY = Buffer.alloc(32, 8).toString('base64');

		expect((await send(request(KEY))).body).toEqual({ id: 'key-row' });
	});
});

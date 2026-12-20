import { toApiErrorBody } from '../core/errors/api-error-body';
import { ApiException } from '../core/errors/api-exception';
import { MultiORMEnum } from '../core/utils';
import { GraphqlExceptionFilter } from '../graphql/errors/graphql-exception.filter';
import { IOperationStepDefinition } from './operation.contract';
import { OperationAwaitingRetryError } from './operation.service';
import { mikroOrmOperationStore, IOperationStore, Row, typeOrmOperationStore } from './testing/operation-store.harness';

/**
 * An operation left `FAILED` by an operator's retry, against a real database, under both ORMs.
 *
 * Until the retry took an operation back into the walk itself, a retry of an operation whose compensator
 * gave up settled it `FAILED` and handed it to `execute`, whose claim wrote a lease on the `FAILED` row.
 * `CHK_operation_status_terminal` refuses that on Postgres and MySQL, so those rows stayed `FAILED`: no
 * lease, every step walked, the undos that gave up still owed.
 *
 * Nothing writes `FAILED` any more, and a retry walks such a row's undo. Every other pass that reached one
 * ran into the table's rule as a raw driver error. It is refused instead, with the row left as it was and an
 * error that says what the operation waits for.
 *
 * **Why the database is real.** The rule is the table's, and the harness states it on SQLite as the
 * migrations do on Postgres and MySQL.
 */

const TYPE = 'ORDER_CHECKOUT';
const LEASE_MS = 30_000;
const WORKER = 'worker-driving';

/** What the plan's handlers did. */
interface ITrace {
	invoked: string[];
	compensated: string[];
}

/**
 * Registers `reserve` then `charge`: `charge` fails for good, and `reserve`'s undo works only when asked to.
 */
function plan(store: IOperationStore, undoWorks: () => boolean): ITrace {
	const trace: ITrace = { invoked: [], compensated: [] };

	store.registry.register(TYPE, {
		steps: ['reserve', 'charge'].map((name, index): IOperationStepDefinition => ({
			name,
			order: index + 1,
			retry: { maxAttempts: 1, baseMs: 0 },
			invoke: async () => {
				trace.invoked.push(name);

				if (name === 'charge') {
					throw Object.assign(new Error('charge was declined'), { retryable: false });
				}

				return { output: { [name]: 'done' }, compensationData: { undo: name } };
			},
			compensate: async () => {
				trace.compensated.push(name);

				if (!undoWorks()) {
					throw new Error(`the provider refused to undo ${name}`);
				}
			}
		}))
	});

	return trace;
}

describe.each([
	[MultiORMEnum.TypeORM, typeOrmOperationStore],
	[MultiORMEnum.MikroORM, mikroOrmOperationStore]
] as const)('An operation left FAILED by an earlier retry (%s, real SQLite)', (_orm, createStore) => {
	let store: IOperationStore;
	let undoWorks: boolean;
	let trace: ITrace;
	let id: string;

	beforeEach(async () => {
		store = await createStore();
		undoWorks = false;
		trace = plan(store, () => undoWorks);

		const { operation } = await store.service.start({ type: TYPE, input: {} });
		id = operation.id as string;

		await store.service.execute(id, { ownerId: WORKER, leaseMs: LEASE_MS });

		// The row as the earlier retry left it: the budgets of the undos that gave up reset, then the status
		// settled `FAILED` with no lease, and the claim that followed refused.
		await store.query(
			`UPDATE "operation_step" SET "attemptCount" = 0, "lastError" = NULL WHERE "operationId" = ? AND "status" = 'COMPENSATION_FAILED'`,
			[id]
		);
		await store.query(`UPDATE "operation" SET "status" = 'FAILED' WHERE "id" = ?`, [id]);
	});

	afterEach(async () => {
		jest.restoreAllMocks();
		await store?.close();
	});

	/** The rows as they stand, to compare before and after a refusal. */
	async function snapshot(): Promise<{ operation: Row; steps: Row[] }> {
		return { operation: await store.operationRow(id), steps: await store.stepRows(id) };
	}

	it.each([
		['execute', () => store.service.execute(id, { ownerId: WORKER, leaseMs: LEASE_MS })],
		['resume', () => store.service.resume(id, { ownerId: WORKER, leaseMs: LEASE_MS })],
		['compensate', () => store.service.compensate(id, { ownerId: WORKER, leaseMs: LEASE_MS })],
		['claim', () => store.service.claim(id, WORKER, LEASE_MS)]
	] as const)('refuses %s and leaves the operation as it was', async (_entry, pass) => {
		const before = await snapshot();

		// Control: the row is the legacy shape, with the undo of `reserve` still owed.
		expect(before.operation).toMatchObject({
			status: 'FAILED',
			lockedBy: null,
			lockedAt: null,
			leaseExpiresAt: null
		});
		expect(before.steps.find((step) => step.name === 'reserve')?.status).toBe('COMPENSATION_FAILED');

		const refusal = await pass().then(
			() => undefined,
			(error: unknown) => error
		);

		expect(refusal).toBeInstanceOf(OperationAwaitingRetryError);
		expect(refusal).toMatchObject({ code: 'OPERATION_AWAITING_RETRY', details: { operationId: id } });
		expect((refusal as ApiException).getStatus()).toBe(409);
		expect((refusal as Error).message).toBe(
			`The operation "${id}" failed and still owes an undo: retry it, and the retry walks that undo.`
		);
		expect(await snapshot()).toEqual(before);
		expect(trace).toEqual({ invoked: ['reserve', 'charge'], compensated: ['reserve'] });
	});

	it('answers an API client with the catalogued code, over REST and GraphQL', async () => {
		// A client branches on the code, not on the message: a 409 the filters fill in for themselves would
		// answer `CONCURRENT_MODIFICATION`, which tells a client to try again, and again is not what helps.
		const refusal = await store.service.resume(id, { ownerId: WORKER, leaseMs: LEASE_MS }).then(
			() => undefined,
			(error: unknown) => error
		);

		expect(refusal).toBeInstanceOf(ApiException);
		expect(toApiErrorBody(refusal as ApiException)).toMatchObject({
			statusCode: 409,
			error: 'Conflict',
			code: 'OPERATION_AWAITING_RETRY',
			details: { operationId: id }
		});
		expect(new GraphqlExceptionFilter().catch(refusal).extensions).toMatchObject({
			code: 'OPERATION_AWAITING_RETRY',
			status: 409,
			details: { operationId: id }
		});
	});

	it('walks the owed undo when an operator retries it', async () => {
		undoWorks = true;

		const retried = await store.service.retry(id, { ownerId: WORKER, leaseMs: LEASE_MS });

		expect(retried).toMatchObject({ finished: true, operation: { status: 'COMPENSATED' } });
		expect(trace).toEqual({ invoked: ['reserve', 'charge'], compensated: ['reserve', 'reserve'] });
		expect((await store.stepRows(id)).find((step) => step.name === 'reserve')?.status).toBe('COMPENSATED');
		expect(await store.operationRow(id)).toMatchObject({ lockedBy: null, lockedAt: null, leaseExpiresAt: null });
	});

	it('is still cancelled outright, with the owed undo left on its steps', async () => {
		// Unchanged here: whether a cancellation of such a row should settle it, refuse it or walk its undo is
		// a product decision, and until it is made the cancellation does what it did before.
		const cancelled = await store.service.cancel(id, { reason: 'written off' });

		expect(cancelled.status).toBe('CANCELED');
		expect((await store.stepRows(id)).find((step) => step.name === 'reserve')?.status).toBe('COMPENSATION_FAILED');
		expect(trace.compensated).toEqual(['reserve']);
	});
});

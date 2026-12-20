import { GqlModuleOptions, GraphQLTypesLoader } from '@nestjs/graphql';
import { GraphQLFormattedError, locatedError } from 'graphql';
import { GraphQLApiConfigurationOptions } from '@gauzy/common';
import { ConfigService } from '@gauzy/config';
import { toApiErrorBody } from '../core/errors/api-error-body';
import { ApiException } from '../core/errors/api-exception';
import { MultiORMEnum } from '../core/utils';
import { createGraphqlModuleOptions } from '../graphql/graphql-helper';
import { IOperationStepDefinition } from './operation.contract';
import { OperationResolver } from './operation.resolver';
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

/** What Apollo calls with every error of a response: the formatted error, then the error it was formatted from. */
type FormatError = (formatted: GraphQLFormattedError, error: unknown) => GraphQLFormattedError;

/**
 * The `formatError` the deployment hands Apollo, which renders every error a resolver throws: what a
 * GraphQL client receives is what this function answers.
 */
async function deploymentFormatError(): Promise<FormatError> {
	const options = (await createGraphqlModuleOptions(
		{ plugins: [], graphqlConfigOptions: {} } as unknown as ConfigService,
		{ mergeTypesByPaths: async () => 'type Query { hello: String }' } as unknown as GraphQLTypesLoader,
		{
			path: 'graphql',
			typePaths: [],
			playground: false,
			debug: false,
			resolverModule: class HostModule {}
		} as GraphQLApiConfigurationOptions
	)) as GqlModuleOptions & { formatError: FormatError };

	return options.formatError;
}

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

	/**
	 * The rows exactly as the database holds them, every column and no parsing: status, lease, budgets,
	 * `lastError`, `state`, `result` and `updatedAt` are compared as stored.
	 */
	async function stored(): Promise<{ operation: Row[]; steps: Row[] }> {
		return {
			operation: await store.query(`SELECT * FROM "operation" WHERE "id" = ?`, [id]),
			steps: await store.query(`SELECT * FROM "operation_step" WHERE "operationId" = ? ORDER BY "order"`, [id])
		};
	}

	/**
	 * How many rows the connection has written since it opened: every row an `INSERT`, `UPDATE` or `DELETE`
	 * touched, a write that kept every value and a write later rolled back included. The store is one in-memory
	 * database on one connection, so the service writes on the same one.
	 */
	async function rowsWritten(): Promise<number> {
		return Number((await store.query(`SELECT total_changes() AS "written"`))[0].written);
	}

	it.each([
		['execute', () => store.service.execute(id, { ownerId: WORKER, leaseMs: LEASE_MS })],
		['resume', () => store.service.resume(id, { ownerId: WORKER, leaseMs: LEASE_MS })],
		['compensate', () => store.service.compensate(id, { ownerId: WORKER, leaseMs: LEASE_MS })],
		['claim', () => store.service.claim(id, WORKER, LEASE_MS)]
	] as const)('refuses %s and leaves the operation as it was', async (_entry, pass) => {
		const before = await stored();

		// Control: the row is the legacy shape, with the undo of `reserve` still owed.
		expect(await store.operationRow(id)).toMatchObject({
			status: 'FAILED',
			lockedBy: null,
			lockedAt: null,
			leaseExpiresAt: null
		});
		expect(before.steps.find((step) => step.name === 'reserve')).toMatchObject({
			status: 'COMPENSATION_FAILED',
			attemptCount: 0
		});

		const written = await rowsWritten();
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
		// Refused on the row read under its lock, before any write: no statement wrote a row, not even one rolled
		// back with the refusal, and both rows hold exactly what they held.
		expect(await rowsWritten()).toBe(written);
		expect(await stored()).toEqual(before);
		expect(trace).toEqual({ invoked: ['reserve', 'charge'], compensated: ['reserve'] });
	});

	it('counts a write that keeps every value, and one rolled back, which is what lets the refusals rely on it', async () => {
		const written = await rowsWritten();

		await store.query(`UPDATE "operation" SET "status" = "status" WHERE "id" = ?`, [id]);
		expect(await rowsWritten()).toBe(written + 1);

		await store.query(`SAVEPOINT "probe"`);
		await store.query(`UPDATE "operation" SET "lockedBy" = 'probe' WHERE "id" = ?`, [id]);
		await store.query(`ROLLBACK TO "probe"`);
		await store.query(`RELEASE "probe"`);

		expect(await rowsWritten()).toBe(written + 2);
		expect(await store.operationRow(id)).toMatchObject({ status: 'FAILED', lockedBy: null });
	});

	it('answers resumeOperation over GraphQL with the conflict code, and a REST caller the same', async () => {
		// A client branches on the code, not on the message. A raw driver error reached a GraphQL client as
		// `INTERNAL_ERROR`, and a 409 without a catalogued code as `CONCURRENT_MODIFICATION`, which tells a
		// client to try again: neither says that the way out is an operator's retry.
		const resolver = new OperationResolver(store.service, {} as never);
		const thrown = await resolver.resumeOperation(id).then(
			() => undefined,
			(error: unknown) => error
		);

		// As Apollo hands it to the deployment. graphql-js wraps the resolver's exception in a located error, as
		// execution does; Apollo formats that wrapper into a plain object and passes both, the plain one first.
		const wrapped = locatedError(thrown, undefined, ['resumeOperation']);
		const formatError = await deploymentFormatError();
		const answered = formatError({ ...wrapped.toJSON(), extensions: { code: 'INTERNAL_SERVER_ERROR' } }, wrapped);

		expect(answered.message).toBe(
			`The operation "${id}" failed and still owes an undo: retry it, and the retry walks that undo.`
		);
		expect(answered.extensions).toMatchObject({
			code: 'OPERATION_AWAITING_RETRY',
			status: 409,
			details: { operationId: id }
		});
		// The REST envelope a route that drives the operation answers with, such as a billing run.
		expect(toApiErrorBody(thrown as ApiException)).toMatchObject({
			statusCode: 409,
			error: 'Conflict',
			code: 'OPERATION_AWAITING_RETRY',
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

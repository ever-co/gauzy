import { EntityManager as TypeOrmEntityManager } from 'typeorm';
import { EntityManager as MikroOrmEntityManager } from '@mikro-orm/core';
import { MultiORMEnum } from '../core/utils';
import { IOperationStepDefinition } from './operation.contract';
import { Operation } from './operation.entity';
import { mikroOrmOperationStore, IOperationStore, Row, typeOrmOperationStore } from './testing/operation-store.harness';

/**
 * A worker that stalls for longer than its whole lease, against a real database, under both ORMs.
 *
 * A worker renews its lease before it records what a step did, and the renewal refuses when another worker
 * holds the operation. That renewal was its own transaction, and the step row and the operation row were
 * written after it in two more: a worker that stalled between them — a pause, a slow disk, a lost
 * connection that came back — past the lease it had just renewed found the operation claimed by a
 * replacement and still wrote over it. The step row it wrote carries `compensationData`, so the undo the new
 * owner would run, and the operation row it wrote carries the cursor, the outputs and the variables the new
 * owner had moved on from.
 *
 * Each case lets the step's handler return (or throw), then stalls the worker right after the next
 * transaction it commits: the clock moves past its lease and a replacement claims the operation through
 * the runtime's own `claim`. From that moment the stale worker must write nothing at all — neither row
 * changes again, and the worker stops with `OPERATION_LEASE_LOST`.
 *
 * **Why the database is real.** The defect is which transaction a write lands in and what it was decided
 * on, and the rows read back from the table are what a replacement worker would find.
 */

const TYPE = 'ORDER_CHECKOUT';
const LEASE_MS = 30_000;

/** The stale worker's identity, and the identity of the worker that takes the operation over. */
const STALE = 'worker-stale';
const REPLACEMENT = 'worker-replacement';

/**
 * Stalls the worker right after the next transaction it commits, once armed.
 *
 * Every write the runtime decides under the operation row's lock is a transaction of the configured ORM,
 * so the moment between two of them is where a worker can pause: the clock then moves past every lease
 * already granted, as a stall longer than the lease would, and the replacement claims the operation.
 *
 * @returns `watch`, which names the operation, `arm`, which a step calls once it has done its work, and
 * what the replacement found.
 */
function stallAfterNextCommit(store: IOperationStore) {
	const realNow = Date.now;
	let skewMs = 0;
	let armed = false;
	let operationId: string | undefined;

	const stall = {
		/** Names the operation the replacement claims. */
		watch: (id: string) => {
			operationId = id;
		},
		arm: () => {
			armed = true;
		},
		/** The operation as the replacement claimed it, or null when it could not. */
		claimed: undefined as Operation | null | undefined,
		/** Both rows as they stood the moment the replacement held the operation. */
		atTakeover: undefined as { operation: Row; steps: Row[] } | undefined
	};

	jest.spyOn(Date, 'now').mockImplementation(() => realNow() + skewMs);

	const takeOver = async () => {
		// The stall outlasts every lease granted so far.
		skewMs += LEASE_MS * 10;

		stall.claimed = await store.service.claim(operationId as string, REPLACEMENT, LEASE_MS);
		stall.atTakeover = {
			operation: await store.operationRow(operationId as string),
			steps: await store.stepRows(operationId as string)
		};
	};

	const afterCommit = (prototype: any, method: string) => {
		const original = prototype[method];

		jest.spyOn(prototype, method).mockImplementation(async function (this: unknown, ...args: unknown[]) {
			const result = await original.apply(this, args);

			if (armed) {
				armed = false;
				await takeOver();
			}

			return result;
		});
	};

	afterCommit(TypeOrmEntityManager.prototype, 'transaction');
	afterCommit(MikroOrmEntityManager.prototype, 'transactional');

	return stall;
}

/** What the plan's handlers did. */
interface ITrace {
	invoked: string[];
	compensated: string[];
}

/**
 * Registers a plan over the named steps. The stalled step arms the stall once it has done its work, then
 * returns its output or throws, as `outcome` says.
 */
function plan(
	store: IOperationStore,
	names: string[],
	stalled: { step: string; outcome: 'returns' | 'throws'; arm: () => void }
): ITrace {
	const trace: ITrace = { invoked: [], compensated: [] };

	store.registry.register(TYPE, {
		steps: names.map((name, index): IOperationStepDefinition => ({
			name,
			order: index + 1,
			retry: { maxAttempts: 1, baseMs: 0 },
			invoke: async () => {
				trace.invoked.push(name);

				if (name === stalled.step) {
					// The worker stalls after the next transaction it commits from here.
					stalled.arm();

					if (stalled.outcome === 'throws') {
						throw new Error(`the provider timed out during ${name}`);
					}
				}

				return { output: { [name]: 'done' }, compensationData: { undo: name } };
			},
			compensate: async () => {
				trace.compensated.push(name);
			}
		}))
	});

	return trace;
}

describe.each([
	[MultiORMEnum.TypeORM, typeOrmOperationStore],
	[MultiORMEnum.MikroORM, mikroOrmOperationStore]
] as const)('A worker that stalls past its lease after a step (%s, real SQLite)', (_orm, createStore) => {
	let store: IOperationStore;

	beforeEach(async () => {
		store = await createStore();
	});

	afterEach(async () => {
		jest.restoreAllMocks();
		await store?.close();
	});

	/**
	 * Starts an operation of the plan and drives it with the stale worker.
	 *
	 * @returns What the drive threw, and both rows as they stand at the end.
	 */
	async function driveStale(
		names: string[],
		stalledStep: string,
		outcome: 'returns' | 'throws',
		options: { maxSteps?: number } = {}
	) {
		const stall = stallAfterNextCommit(store);
		const trace = plan(store, names, { step: stalledStep, outcome, arm: stall.arm });
		const { operation } = await store.service.start({ type: TYPE, input: {} });
		const id = operation.id as string;

		stall.watch(id);

		const error = await store.service.execute(id, { ownerId: STALE, leaseMs: LEASE_MS, ...options }).then(
			() => undefined,
			(thrown: unknown) => thrown
		);

		return {
			stall,
			trace,
			error,
			operation: await store.operationRow(id),
			steps: await store.stepRows(id)
		};
	}

	/** The takeover happened, and nothing the stale worker did reached either row after it. */
	function expectNothingWrittenAfterTakeover(outcome: Awaited<ReturnType<typeof driveStale>>) {
		// Control: the replacement did claim the operation, so the case is not passing on a worker that
		// simply never lost its lease.
		expect(outcome.stall.claimed).toMatchObject({ lockedBy: REPLACEMENT });
		expect(outcome.error).toMatchObject({ code: 'OPERATION_LEASE_LOST' });

		expect(outcome.operation).toEqual(outcome.stall.atTakeover?.operation);
		expect(outcome.steps).toEqual(outcome.stall.atTakeover?.steps);
		expect(outcome.operation.lockedBy).toBe(REPLACEMENT);
	}

	it('does not record a step that returned, nor start the next one, over the worker that took the operation over', async () => {
		const outcome = await driveStale(['reserve', 'charge'], 'reserve', 'returns');

		expectNothingWrittenAfterTakeover(outcome);
		// The stale worker invoked nothing after it lost the operation.
		expect(outcome.trace.invoked).toEqual(['reserve']);
	});

	it('does not record a step that failed, nor begin compensation, over the worker that took the operation over', async () => {
		const outcome = await driveStale(['reserve', 'charge'], 'charge', 'throws');

		expectNothingWrittenAfterTakeover(outcome);
		expect(outcome.operation.status).toBe('RUNNING');
		expect(outcome.trace.compensated).toEqual([]);
	});

	it('does not complete the operation over the worker that took it over after its last step', async () => {
		const outcome = await driveStale(['reserve'], 'reserve', 'returns');

		expectNothingWrittenAfterTakeover(outcome);
		expect(outcome.operation.status).toBe('RUNNING');
	});

	it('does not release the lease of the worker that took the operation over when its step budget runs out', async () => {
		const outcome = await driveStale(['reserve', 'charge'], 'reserve', 'returns', { maxSteps: 1 });

		expectNothingWrittenAfterTakeover(outcome);
		expect(outcome.operation.leaseExpiresAt).not.toBeNull();
	});
});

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
 * transaction it commits — or right before it, for the step's outcome itself: the clock moves past its
 * lease and a replacement claims the operation through the runtime's own `claim`. From that moment the
 * stale worker must write nothing at all — neither row changes again, and the worker stops with
 * `OPERATION_LEASE_LOST`.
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
 * Stalls the worker around the next transaction it opens, once armed: right after it commits, or right
 * before it starts.
 *
 * Every write the runtime decides under the operation row's lock is a transaction of the configured ORM,
 * so the moment between two of them is where a worker can pause: the clock then moves past every lease
 * already granted, as a stall longer than the lease would, and the replacement claims the operation.
 *
 * @param when Whether the takeover lands after the next commit or before the next transaction starts.
 *
 * @returns `watch`, which names the operation, `arm`, which a step calls once it has done its work, and
 * what the replacement found.
 */
function stallAroundNextTransaction(store: IOperationStore, when: 'after' | 'before' = 'after') {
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

	const around = (prototype: any, method: string) => {
		const original = prototype[method];

		jest.spyOn(prototype, method).mockImplementation(async function (this: unknown, ...args: unknown[]) {
			if (armed && when === 'before') {
				armed = false;
				await takeOver();
			}

			const result = await original.apply(this, args);

			if (armed && when === 'after') {
				armed = false;
				await takeOver();
			}

			return result;
		});
	};

	around(TypeOrmEntityManager.prototype, 'transaction');
	around(MikroOrmEntityManager.prototype, 'transactional');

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
					// The worker stalls around the next transaction it opens from here.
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
		options: { maxSteps?: number; when?: 'after' | 'before' } = {}
	) {
		const { when, ...execution } = options;
		const stall = stallAroundNextTransaction(store, when);
		const trace = plan(store, names, { step: stalledStep, outcome, arm: stall.arm });
		const { operation } = await store.service.start({ type: TYPE, input: {} });
		const id = operation.id as string;

		stall.watch(id);

		const error = await store.service.execute(id, { ownerId: STALE, leaseMs: LEASE_MS, ...execution }).then(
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

	it('refuses the outcome of a step that returned when the operation was taken over just before it is written', async () => {
		const outcome = await driveStale(['reserve', 'charge'], 'reserve', 'returns', { when: 'before' });

		expectNothingWrittenAfterTakeover(outcome);
		expect(outcome.steps[0].status).toBe('RUNNING');
		expect(outcome.steps[0].compensationData).toBeNull();
		expect(outcome.operation.state).not.toHaveProperty('stepOutputs');
	});

	it('refuses the outcome of a step that failed when the operation was taken over just before it is written', async () => {
		const outcome = await driveStale(['reserve'], 'reserve', 'throws', { when: 'before' });

		expectNothingWrittenAfterTakeover(outcome);
		expect(outcome.steps[0].status).toBe('RUNNING');
		expect(outcome.steps[0].lastError).toBeNull();
		expect(outcome.operation.attemptCount).toBe(outcome.stall.atTakeover?.operation.attemptCount);
		expect(outcome.trace.compensated).toEqual([]);
	});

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

	it('does not record a step over a replacement that ran it and released the lease while the worker stalled', async () => {
		const realNow = Date.now;
		let skewMs = 0;
		let invocations = 0;
		let replacement: { error: unknown; operation: Row; steps: Row[] } | undefined;

		jest.spyOn(Date, 'now').mockImplementation(() => realNow() + skewMs);

		store.registry.register(TYPE, {
			steps: ['reserve', 'charge'].map((name, index): IOperationStepDefinition => ({
				name,
				order: index + 1,
				retry: { maxAttempts: 1, baseMs: 0 },
				invoke: async (_input, context) => {
					const by = ++invocations === 1 ? STALE : REPLACEMENT;

					if (name === 'reserve' && by === STALE) {
						// The stale worker's step outlasts its lease. Meanwhile a replacement claims the
						// operation, runs this step itself, and — its step budget spent — releases the
						// lease, so the row has no holder when the stale worker comes back.
						skewMs += LEASE_MS * 10;

						const id = context.operationId as string;
						const error = await store.service
							.execute(id, { ownerId: REPLACEMENT, leaseMs: LEASE_MS, maxSteps: 1 })
							.then(
								() => undefined,
								(thrown: unknown) => thrown
							);

						replacement = {
							error,
							operation: await store.operationRow(id),
							steps: await store.stepRows(id)
						};
					}

					return { output: { by }, compensationData: { undo: by } };
				}
			}))
		});

		const { operation } = await store.service.start({ type: TYPE, input: {} });
		const id = operation.id as string;

		const error = await store.service.execute(id, { ownerId: STALE, leaseMs: LEASE_MS }).then(
			() => undefined,
			(thrown: unknown) => thrown
		);

		// Control: the replacement ran the step to completion and released the lease.
		expect(replacement?.error).toBeUndefined();
		expect(replacement?.operation.lockedBy).toBeNull();
		expect(replacement?.steps[0]).toMatchObject({
			status: 'COMPLETED',
			output: { by: REPLACEMENT },
			compensationData: { undo: REPLACEMENT }
		});

		expect(error).toMatchObject({ code: 'OPERATION_LEASE_LOST' });
		expect(await store.operationRow(id)).toEqual(replacement?.operation);
		expect(await store.stepRows(id)).toEqual(replacement?.steps);
	});

	it.each(['returns', 'throws'] as const)(
		'records no step and does not settle from a walk taken over while its compensator ran (compensator %s)',
		async (outcome) => {
			const realNow = Date.now;
			let skewMs = 0;
			let atTakeover: { claimed: Operation | null; operation: Row; steps: Row[] } | undefined;
			const compensated: string[] = [];

			jest.spyOn(Date, 'now').mockImplementation(() => realNow() + skewMs);

			store.registry.register(TYPE, {
				steps: ['reserve', 'charge'].map((name, index): IOperationStepDefinition => ({
					name,
					order: index + 1,
					retry: { maxAttempts: 1, baseMs: 0 },
					invoke: async () => {
						if (name === 'charge') {
							throw Object.assign(new Error('the card was declined'), { retryable: false });
						}

						return { output: { [name]: 'done' }, compensationData: { undo: name } };
					},
					compensate: async (_data, context) => {
						compensated.push(name);

						// The compensator outlasts the walk's lease, and a replacement claims the operation to walk it
						// itself.
						skewMs += LEASE_MS * 10;

						const id = context.operationId as string;
						atTakeover = {
							claimed: await store.service.claim(id, REPLACEMENT, LEASE_MS),
							operation: await store.operationRow(id),
							steps: await store.stepRows(id)
						};

						if (outcome === 'throws') {
							throw new Error('the refund provider timed out');
						}
					}
				}))
			});

			const { operation } = await store.service.start({ type: TYPE, input: {} });
			const id = operation.id as string;

			const error = await store.service.execute(id, { ownerId: STALE, leaseMs: LEASE_MS }).then(
				() => undefined,
				(thrown: unknown) => thrown
			);

			// Control: the replacement did take the walk over, with the step still marked as being undone.
			expect(atTakeover?.claimed).toMatchObject({ lockedBy: REPLACEMENT, status: 'COMPENSATING' });
			expect(atTakeover?.steps.find((step) => step.name === 'reserve')?.status).toBe('COMPENSATING');

			expect(error).toMatchObject({ code: 'OPERATION_LEASE_LOST' });
			expect(compensated).toEqual(['reserve']);
			expect(await store.operationRow(id)).toEqual(atTakeover?.operation);
			expect(await store.stepRows(id)).toEqual(atTakeover?.steps);
		}
	);

	it.each(['returns', 'throws'] as const)(
		'records no step and does not settle from a walk taken over just before it records a compensator that %s',
		async (outcome) => {
			// The compensator finishes within the lease. The stall lands right before the transaction that records
			// its outcome, so that write is the first one decided after the takeover.
			const stall = stallAroundNextTransaction(store, 'before');
			const compensated: string[] = [];

			store.registry.register(TYPE, {
				steps: ['reserve', 'charge'].map((name, index): IOperationStepDefinition => ({
					name,
					order: index + 1,
					retry: { maxAttempts: 1, baseMs: 0 },
					invoke: async () => {
						if (name === 'charge') {
							throw Object.assign(new Error('the card was declined'), { retryable: false });
						}

						return { output: { [name]: 'done' }, compensationData: { undo: name } };
					},
					compensate: async () => {
						compensated.push(name);
						stall.arm();

						if (outcome === 'throws') {
							throw new Error('the refund provider timed out');
						}
					}
				}))
			});

			const { operation } = await store.service.start({ type: TYPE, input: {} });
			const id = operation.id as string;

			stall.watch(id);

			const error = await store.service.execute(id, { ownerId: STALE, leaseMs: LEASE_MS }).then(
				() => undefined,
				(thrown: unknown) => thrown
			);

			expect(stall.claimed).toMatchObject({ lockedBy: REPLACEMENT, status: 'COMPENSATING' });
			expect(stall.atTakeover?.steps.find((step) => step.name === 'reserve')?.status).toBe('COMPENSATING');

			expect(error).toMatchObject({ code: 'OPERATION_LEASE_LOST' });
			expect(compensated).toEqual(['reserve']);
			expect(await store.operationRow(id)).toEqual(stall.atTakeover?.operation);
			expect(await store.stepRows(id)).toEqual(stall.atTakeover?.steps);
		}
	);
});

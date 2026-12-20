import { ConflictException } from '@nestjs/common';
import { MultiORMEnum } from '../core/utils';
import { IOperationStepDefinition } from './operation.contract';
import { Operation } from './operation.entity';
import { mikroOrmOperationStore, IOperationStore, Row, typeOrmOperationStore } from './testing/operation-store.harness';

/**
 * An operator's retry, against a real database, under both ORMs.
 *
 * A retry admitted the operation on a read that took no lock, reset the step budgets outside any lease,
 * and then settled the operation with no owner. Two faults came from that:
 * - **A worker that claimed a pending operation in between lost it.** `RUNNING → PENDING` is a legal edge,
 *   so the retry's settle emptied the worker's live lease, and the retry's own pass then ran the plan the
 *   worker was running.
 * - **An operation whose compensator gave up could not be retried at all.** The retry settled it `FAILED`
 *   and handed it to `execute`, whose claim writes a lease on that `FAILED` row, and
 *   `CHK_operation_status_terminal` refuses a lease on `FAILED`. The retry failed, and it left the operation
 *   `FAILED` with its budgets already reset.
 *
 * **Why the database is real.** The second fault is the table's own rule, which the in-memory store does not
 * have, and the first is about which row the retry decided on.
 */

const TYPE = 'ORDER_CHECKOUT';
const LEASE_MS = 30_000;

/** The worker that drives the operation, and the identity the operator's retry runs under. */
const WORKER = 'worker-driving';
const OPERATOR = 'operator-retry';

/** What the plan's handlers did. */
interface ITrace {
	invoked: string[];
	compensated: string[];
}

/**
 * Registers a plan over the named steps, with one attempt per step and per compensator.
 *
 * @param behaviour `failsAt`: the step that fails, for good. `undoWorks`: whether a compensator succeeds
 * at the moment it runs.
 */
function plan(
	store: IOperationStore,
	names: string[],
	behaviour: { failsAt?: string; undoWorks?: () => boolean } = {}
): ITrace {
	const trace: ITrace = { invoked: [], compensated: [] };

	store.registry.register(TYPE, {
		steps: names.map((name, index): IOperationStepDefinition => ({
			name,
			order: index + 1,
			retry: { maxAttempts: 1, baseMs: 0 },
			invoke: async () => {
				trace.invoked.push(name);

				if (name === behaviour.failsAt) {
					throw Object.assign(new Error(`${name} was declined`), { retryable: false });
				}

				return { output: { [name]: 'done' }, compensationData: { undo: name } };
			},
			compensate: async () => {
				trace.compensated.push(name);

				if (behaviour.undoWorks && !behaviour.undoWorks()) {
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
] as const)('An operator retrying an operation (%s, real SQLite)', (_orm, createStore) => {
	let store: IOperationStore;

	beforeEach(async () => {
		store = await createStore();
	});

	afterEach(async () => {
		jest.restoreAllMocks();
		await store?.close();
	});

	it('walks the undo again for an operation whose compensator gave up', async () => {
		let undoWorks = false;
		const trace = plan(store, ['reserve', 'charge'], { failsAt: 'charge', undoWorks: () => undoWorks });
		const { operation } = await store.service.start({ type: TYPE, input: {} });
		const id = operation.id as string;

		const failed = await store.service.execute(id, { ownerId: WORKER, leaseMs: LEASE_MS });

		// Control: the undo of `reserve` gave up, so the operation still owes it.
		expect(failed.operation.status).toBe('COMPENSATED');
		expect((await store.stepRows(id)).find((step) => step.name === 'reserve')?.status).toBe('COMPENSATION_FAILED');

		// The dependency the compensator needed is back, and the operator retries.
		undoWorks = true;

		const retried = await store.service.retry(id, { ownerId: OPERATOR, leaseMs: LEASE_MS });
		const row = await store.operationRow(id);

		expect(retried).toMatchObject({ finished: true, operation: { status: 'COMPENSATED' } });
		// The step that failed forwards is not invoked again: what the operation owes is the undo.
		expect(trace.invoked).toEqual(['reserve', 'charge']);
		expect(trace.compensated).toEqual(['reserve', 'reserve']);
		expect((await store.stepRows(id)).find((step) => step.name === 'reserve')?.status).toBe('COMPENSATED');
		expect(row).toMatchObject({ status: 'COMPENSATED', lockedBy: null, lockedAt: null, leaseExpiresAt: null });
		expect(row.result.compensationFailures).toEqual([]);
		// The cause is kept, and the undo that has now succeeded is no longer listed as one that gave up.
		expect(row.result.error).toMatchObject({ code: 'OPERATION_STEP_FAILED', message: 'charge was declined' });
		expect(row.result.error.compensationFailures).toBeUndefined();
		expect(JSON.parse(row.lastError).compensationFailures).toBeUndefined();
	});

	it('leaves a pending operation to the worker that claims it while the retry admits it', async () => {
		const trace = plan(store, ['reserve', 'charge']);
		const { operation } = await store.service.start({ type: TYPE, input: {} });
		const id = operation.id as string;

		// The worker claims the operation right after the retry has read it, before the retry writes.
		const admit = (store.service as any).requireInScope.bind(store.service);
		let claimed: Operation | null | undefined;
		let atClaim: { operation: Row; steps: Row[] } | undefined;

		jest.spyOn(store.service as any, 'requireInScope').mockImplementationOnce(async (operationId: unknown) => {
			const admitted = await admit(operationId);

			claimed = await store.service.claim(id, WORKER, LEASE_MS);
			atClaim = { operation: await store.operationRow(id), steps: await store.stepRows(id) };

			return admitted;
		});

		const error = await store.service.retry(id, { ownerId: OPERATOR, leaseMs: LEASE_MS }).then(
			() => undefined,
			(thrown: unknown) => thrown
		);

		// Control: the worker holds the operation, under a live lease.
		expect(claimed).toMatchObject({ lockedBy: WORKER, status: 'RUNNING' });

		// The retry is refused, and it wrote nothing: the worker's lease and the steps are as it took them.
		expect(error).toBeInstanceOf(ConflictException);
		expect(trace.invoked).toEqual([]);
		expect(await store.operationRow(id)).toEqual(atClaim?.operation);
		expect(await store.stepRows(id)).toEqual(atClaim?.steps);
	});
});

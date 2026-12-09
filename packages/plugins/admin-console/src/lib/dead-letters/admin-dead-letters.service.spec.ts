/**
 * The operator's dead letters: each one replayed once, discarded only with a reason, read with its secrets masked.
 *
 * The services are the real ones over an in-memory dead-letter table and a stand-in queue. `@gauzy/core` is the
 * kernel's CRUD base, error catalogue, bulk result and dead-letter rules: its barrel boots the whole application.
 */
jest.mock('@gauzy/core', () => jest.requireActual('../testing/job-services-core').jobServicesCore());
jest.mock('@gauzy/scheduler', () => ({ SchedulerQueueService: class SchedulerQueueService {} }));

import { HttpException, HttpStatus } from '@nestjs/common';
import { DeadLetterStatus } from '@gauzy/contracts';
import { ApiErrorCode, JobDeadLetter, REDACTED_VALUE } from '@gauzy/core';
import { InMemoryTypeOrmRepository } from '../testing/in-memory-typeorm.repository';
import { AdminDeadLetterStoreService } from './admin-dead-letter-store.service';
import { AdminDeadLettersService, replayJobIdOf } from './admin-dead-letters.service';

const MARIE = '6f1c2a40-0000-4000-8000-000000000001';
const ZOE = '6f1c2a40-0000-4000-8000-000000000002';
const ACME = '11111111-1111-4111-8111-111111111111';
const UNKNOWN = '99999999-9999-4999-8999-999999999999';
/** A letter id with letters in it, as the database answers it: lower case. */
const HEX_LETTER = 'abcdef12-3456-4789-8abc-def123456789';
const PAYLOAD = { tenantId: ACME, messageId: 'm-1', accessToken: 'tok_live_1' };

interface IRefusal {
	status: number;
	code: string;
	details: Record<string, unknown>;
}

/** The status, code and details a call was refused with. */
async function refusalOf(call: Promise<unknown>): Promise<IRefusal> {
	try {
		await call;
	} catch (error) {
		const refusal = error as HttpException & { code: string; details: Record<string, unknown> };
		return { status: refusal.getStatus(), code: refusal.code, details: refusal.details };
	}
	throw new Error('the call was not refused');
}

function world(options: { queue?: boolean } = {}) {
	const table = new InMemoryTypeOrmRepository<JobDeadLetter>();
	const store = new AdminDeadLetterStoreService(table as never, {} as never);
	// Holds each job id once, as BullMQ does not add a job whose id it already holds.
	const held = new Set<string>();
	const queue = {
		held,
		enqueue: jest.fn(async (job: { options: { jobId: string } }) => {
			held.add(job.options.jobId);
		})
	};
	let service = new AdminDeadLettersService(store, queue as never);
	if (options.queue === false) {
		service = new AdminDeadLettersService(store, undefined);
	}
	const letter = (overrides: Partial<JobDeadLetter> = {}): string => {
		const [row] = table.seed({
			tenantId: ACME,
			queueName: 'inbox-delivery',
			jobId: 'inbox-delivery-1',
			jobName: 'inbox.deliver',
			payload: PAYLOAD,
			status: DeadLetterStatus.NEW,
			attemptCount: 5,
			failedAt: new Date('2026-03-01T09:00:00.000Z'),
			lastError: 'Error: provider down',
			metadata: { stack: 'Error: provider down' },
			...overrides
		});
		return row.id as string;
	};
	const rowOf = (id: string) => table.rows.find((row) => row.id === id);
	return { service, store, queue, letter, rowOf };
}

describe('AdminDeadLettersService', () => {
	describe('replay', () => {
		it('puts the stored payload back on its queue once, and refuses a second replay with 409', async () => {
			const { service, queue, letter, rowOf } = world();
			const id = letter();

			const result = await service.replay([id], MARIE);
			const second = await refusalOf(service.replay([id], ZOE));

			expect(result).toMatchObject({
				succeededCount: 1,
				failedCount: 0,
				total: 1,
				succeeded: [{ index: 0, id }]
			});
			expect(queue.enqueue).toHaveBeenCalledTimes(1);
			expect(queue.enqueue).toHaveBeenCalledWith({
				queueName: 'inbox-delivery',
				jobName: 'inbox.deliver',
				data: PAYLOAD,
				options: { jobId: replayJobIdOf(id) }
			});
			expect(rowOf(id)).toMatchObject({
				status: DeadLetterStatus.REPLAYED,
				replayedByUserId: MARIE,
				metadata: { stack: 'Error: provider down', replayedJobId: replayJobIdOf(id) }
			});
			expect(second).toMatchObject({
				status: HttpStatus.CONFLICT,
				code: ApiErrorCode.JOB_DEAD_LETTER_STATE_INVALID
			});
		});

		it('puts the letter on its queue once when two operators replay it at the same moment', async () => {
			const { service, queue, letter, rowOf } = world();
			const id = letter();

			const outcomes = await Promise.allSettled([service.replay([id], MARIE), service.replay([id], ZOE)]);

			const fulfilled = outcomes.filter((outcome) => outcome.status === 'fulfilled');
			const rejected = outcomes.filter((outcome) => outcome.status === 'rejected') as PromiseRejectedResult[];
			expect(fulfilled).toHaveLength(1);
			expect(rejected).toHaveLength(1);
			expect((rejected[0].reason as HttpException).getStatus()).toBe(HttpStatus.CONFLICT);
			expect(queue.held).toEqual(new Set([replayJobIdOf(id)]));
			expect(rowOf(id).status).toBe(DeadLetterStatus.REPLAYED);
		});

		it('marks the letter only once its queue holds the job, so a replay stopped in between is finished by the next', async () => {
			const { service, store, queue, letter, rowOf } = world();
			const id = letter();
			jest.spyOn(store, 'markReplayed').mockRejectedValueOnce(new Error('Connection terminated'));

			const stopped = await refusalOf(service.replay([id], MARIE));

			expect(stopped).toMatchObject({
				status: HttpStatus.SERVICE_UNAVAILABLE,
				code: ApiErrorCode.SERVICE_UNAVAILABLE
			});
			expect(queue.held).toEqual(new Set([replayJobIdOf(id)]));
			expect(rowOf(id).status).toBe(DeadLetterStatus.NEW);

			const result = await service.replay([id], MARIE);

			expect(result).toMatchObject({ succeededCount: 1, failedCount: 0 });
			expect(queue.enqueue).toHaveBeenCalledTimes(2);
			expect(queue.held).toEqual(new Set([replayJobIdOf(id)]));
			expect(rowOf(id)).toMatchObject({
				status: DeadLetterStatus.REPLAYED,
				replayedByUserId: MARIE,
				metadata: { stack: 'Error: provider down', replayedJobId: replayJobIdOf(id) }
			});
		});

		it('refuses only the letter it cannot read again, and replays the rest of the selection', async () => {
			const { service, store, queue, letter, rowOf } = world();
			const first = letter();
			const second = letter({ jobId: 'inbox-delivery-2' });
			const third = letter({ jobId: 'inbox-delivery-3' });
			const findByIds = store.findByIds.bind(store);
			let reads = 0;
			jest.spyOn(store, 'findByIds').mockImplementation(async (ids) => {
				reads += 1;
				// The selection's read, then one read per letter: the second letter's fails.
				if (reads === 3) {
					throw new Error('Connection terminated unexpectedly');
				}
				return findByIds(ids);
			});

			const result = await service.replay([first, second, third], MARIE);

			expect(result).toMatchObject({ succeededCount: 2, failedCount: 1, total: 3 });
			expect(queue.held).toEqual(new Set([replayJobIdOf(first), replayJobIdOf(third)]));
			expect(rowOf(second).status).toBe(DeadLetterStatus.NEW);
		});

		it('answers the replay done when the mark failed after the database wrote it', async () => {
			const { service, store, queue, letter, rowOf } = world();
			const id = letter();
			const markReplayed = store.markReplayed.bind(store);
			jest.spyOn(store, 'markReplayed').mockImplementationOnce(async (...args) => {
				// The row is written, then the connection drops before the answer comes back.
				await markReplayed(...args);
				throw new Error('Connection terminated unexpectedly');
			});

			const result = await service.replay([id], MARIE);

			expect(result).toMatchObject({ succeededCount: 1, failedCount: 0, succeeded: [{ index: 0, id }] });
			expect(queue.held).toEqual(new Set([replayJobIdOf(id)]));
			expect(rowOf(id)).toMatchObject({ status: DeadLetterStatus.REPLAYED, replayedByUserId: MARIE });
		});

		it('does not queue a letter of the selection that another operator discarded while the replay ran', async () => {
			const { service, queue, letter, rowOf } = world();
			const first = letter();
			const second = letter({ jobId: 'inbox-delivery-2' });
			const enqueue = queue.enqueue.getMockImplementation();
			queue.enqueue.mockImplementationOnce(async (job: { options: { jobId: string } }) => {
				// While the first letter is queued, Zoé discards the second, which the replay read as new.
				await service.discard([second], 'Would charge twice', ZOE);
				return enqueue?.(job);
			});

			const result = await service.replay([first, second], MARIE);

			expect(result).toMatchObject({ succeededCount: 1, failedCount: 1, succeeded: [{ index: 0, id: first }] });
			expect(queue.held).toEqual(new Set([replayJobIdOf(first)]));
			expect(rowOf(second)).toMatchObject({
				status: DeadLetterStatus.DISCARDED,
				discardedReason: 'Would charge twice'
			});
		});

		it('refuses a discarded letter with 409 and enqueues nothing', async () => {
			const { service, queue, letter } = world();
			const id = letter({ status: DeadLetterStatus.DISCARDED, discardedReason: 'Duplicate' });

			const refusal = await refusalOf(service.replay([id], MARIE));

			expect(refusal).toMatchObject({
				status: HttpStatus.CONFLICT,
				code: ApiErrorCode.JOB_DEAD_LETTER_STATE_INVALID
			});
			expect(queue.enqueue).not.toHaveBeenCalled();
		});

		it('writes nothing and answers 503 when the queue does not take the job', async () => {
			const { service, queue, letter, rowOf } = world();
			const id = letter();
			queue.enqueue.mockRejectedValueOnce(new Error('Queue "inbox-delivery" is not registered.'));

			const refusal = await refusalOf(service.replay([id], MARIE));

			expect(refusal).toMatchObject({
				status: HttpStatus.SERVICE_UNAVAILABLE,
				code: ApiErrorCode.SERVICE_UNAVAILABLE
			});
			expect(rowOf(id)).toMatchObject({
				status: DeadLetterStatus.NEW,
				metadata: { stack: 'Error: provider down' }
			});
			expect(rowOf(id).replayedAt ?? null).toBeNull();
			expect(rowOf(id).replayedByUserId ?? null).toBeNull();

			await service.replay([id], MARIE);
			expect(rowOf(id).status).toBe(DeadLetterStatus.REPLAYED);
		});

		it('answers 503 and leaves every letter alone when this server has no queue connection', async () => {
			const { service, letter, rowOf } = world({ queue: false });
			const id = letter();

			const refusal = await refusalOf(service.replay([id], MARIE));

			expect(refusal).toMatchObject({
				status: HttpStatus.SERVICE_UNAVAILABLE,
				code: ApiErrorCode.SERVICE_UNAVAILABLE
			});
			expect(rowOf(id).status).toBe(DeadLetterStatus.NEW);
		});

		it('replays what it can of a selection and reports each other letter with the code it would answer alone', async () => {
			const { service, queue, letter } = world();
			const waiting = letter();
			const replayed = letter({ jobId: 'inbox-delivery-2', status: DeadLetterStatus.REPLAYED });

			const result = await service.replay([waiting, replayed, UNKNOWN], MARIE);

			expect(result).toMatchObject({
				succeededCount: 1,
				failedCount: 2,
				total: 3,
				succeeded: [{ index: 0, id: waiting }],
				failed: [
					{ index: 1, id: replayed, code: ApiErrorCode.JOB_DEAD_LETTER_STATE_INVALID },
					{ index: 2, id: UNKNOWN, code: ApiErrorCode.JOB_DEAD_LETTER_NOT_FOUND }
				]
			});
			expect(queue.enqueue).toHaveBeenCalledTimes(1);
		});

		it('answers the first refusal with every refusal in its details when nothing was replayed', async () => {
			const { service, letter } = world();
			const replayed = letter({ status: DeadLetterStatus.REPLAYED });

			const refusal = await refusalOf(service.replay([UNKNOWN, replayed], MARIE));

			expect(refusal.status).toBe(HttpStatus.NOT_FOUND);
			expect(refusal.code).toBe(ApiErrorCode.JOB_DEAD_LETTER_NOT_FOUND);
			expect(refusal.details.items).toEqual([
				expect.objectContaining({ index: 0, id: UNKNOWN, code: ApiErrorCode.JOB_DEAD_LETTER_NOT_FOUND }),
				expect.objectContaining({ index: 1, id: replayed, code: ApiErrorCode.JOB_DEAD_LETTER_STATE_INVALID })
			]);
		});

		it('finds a letter selected by its id in upper case or with spaces', async () => {
			const { service, queue, letter, rowOf } = world();
			const id = letter({ id: HEX_LETTER });

			const result = await service.replay([` ${HEX_LETTER.toUpperCase()} `], MARIE);

			expect(result).toMatchObject({
				succeededCount: 1,
				failedCount: 0,
				total: 1,
				succeeded: [{ index: 0, id }]
			});
			expect(queue.enqueue).toHaveBeenCalledTimes(1);
			expect(rowOf(id).status).toBe(DeadLetterStatus.REPLAYED);
		});

		it('replays a letter named twice once, counts every id of the request and refuses the repeat', async () => {
			const { service, queue, letter } = world();
			const first = letter({ id: HEX_LETTER });
			const second = letter({ jobId: 'inbox-delivery-2' });

			const result = await service.replay([first, HEX_LETTER.toUpperCase(), second], MARIE);

			expect(result).toMatchObject({
				total: 3,
				succeededCount: 2,
				failedCount: 1,
				succeeded: [
					{ index: 0, id: first },
					{ index: 2, id: second }
				],
				failed: [
					{
						index: 1,
						id: first,
						code: ApiErrorCode.VALIDATION_FAILED,
						details: { field: 'ids', firstIndex: 0 }
					}
				]
			});
			expect(queue.enqueue).toHaveBeenCalledTimes(2);
		});

		it("answers the letter's own refusal, not its repeat, when a selection naming one letter twice changes nothing", async () => {
			const { service, letter } = world();
			const replayed = letter({ status: DeadLetterStatus.REPLAYED });

			const refusal = await refusalOf(service.replay([replayed, replayed], MARIE));

			expect(refusal).toMatchObject({
				status: HttpStatus.CONFLICT,
				code: ApiErrorCode.JOB_DEAD_LETTER_STATE_INVALID
			});
			expect(refusal.details.items).toEqual([
				expect.objectContaining({ index: 0, code: ApiErrorCode.JOB_DEAD_LETTER_STATE_INVALID }),
				expect.objectContaining({ index: 1, code: ApiErrorCode.VALIDATION_FAILED })
			]);
		});
	});

	describe('discard', () => {
		it('finds a letter selected by its id in upper case', async () => {
			const { service, letter, rowOf } = world();
			const id = letter({ id: HEX_LETTER });

			const result = await service.discard([HEX_LETTER.toUpperCase()], 'Duplicate', MARIE);

			expect(result).toMatchObject({ succeededCount: 1, succeeded: [{ index: 0, id }] });
			expect(rowOf(id).status).toBe(DeadLetterStatus.DISCARDED);
		});

		it('discards a letter named twice once, and counts the repeat as refused', async () => {
			const { service, letter, rowOf } = world();
			const id = letter({ id: HEX_LETTER });

			const result = await service.discard([HEX_LETTER.toUpperCase(), id], 'Duplicate', MARIE);

			expect(result).toMatchObject({
				total: 2,
				succeededCount: 1,
				failedCount: 1,
				succeeded: [{ index: 0, id }],
				failed: [{ index: 1, id, code: ApiErrorCode.VALIDATION_FAILED }]
			});
			expect(rowOf(id)).toMatchObject({ status: DeadLetterStatus.DISCARDED, discardedReason: 'Duplicate' });
		});

		it('requires a reason: a blank one answers 400 and changes nothing', async () => {
			const { service, letter, rowOf } = world();
			const id = letter();

			const blank = await refusalOf(service.discard([id], '   ', MARIE));
			const absent = await refusalOf(service.discard([id], undefined, MARIE));

			expect(blank).toMatchObject({
				status: HttpStatus.BAD_REQUEST,
				code: ApiErrorCode.VALIDATION_REQUIRED_FIELD
			});
			expect(absent).toMatchObject({
				status: HttpStatus.BAD_REQUEST,
				code: ApiErrorCode.VALIDATION_REQUIRED_FIELD
			});
			expect(rowOf(id).status).toBe(DeadLetterStatus.NEW);
		});

		it('keeps the row and records why and who discarded it', async () => {
			const { service, queue, letter, rowOf } = world();
			const id = letter();

			const result = await service.discard([id], '  Customer account closed ', MARIE);

			expect(result).toMatchObject({ succeededCount: 1, succeeded: [{ index: 0, id }] });
			expect(rowOf(id)).toMatchObject({
				status: DeadLetterStatus.DISCARDED,
				discardedReason: 'Customer account closed',
				discardedAt: expect.any(Date),
				payload: PAYLOAD,
				metadata: { stack: 'Error: provider down', discardedByUserId: MARIE }
			});
			expect(queue.enqueue).not.toHaveBeenCalled();
		});

		it('refuses a replayed or discarded letter with 409', async () => {
			const { service, letter } = world();
			const replayed = letter({ status: DeadLetterStatus.REPLAYED });
			const discarded = letter({ jobId: 'inbox-delivery-2', status: DeadLetterStatus.DISCARDED });

			const onReplayed = await refusalOf(service.discard([replayed], 'Duplicate', MARIE));
			const onDiscarded = await refusalOf(service.discard([discarded], 'Duplicate', MARIE));

			expect(onReplayed).toMatchObject({
				status: HttpStatus.CONFLICT,
				code: ApiErrorCode.JOB_DEAD_LETTER_STATE_INVALID
			});
			expect(onDiscarded).toMatchObject({
				status: HttpStatus.CONFLICT,
				code: ApiErrorCode.JOB_DEAD_LETTER_STATE_INVALID
			});
		});
	});

	describe('reads', () => {
		it('lists letters without their payloads, with the payload size and who replayed or discarded them', async () => {
			const { service, letter } = world();
			const id = letter();
			await service.replay([id], MARIE);
			const discarded = letter({ jobId: 'inbox-delivery-2', failedAt: new Date('2026-03-02T09:00:00.000Z') });
			await service.discard([discarded], 'Duplicate', ZOE);

			const page = await service.list({});

			expect(page.total).toBe(2);
			expect(page.items[0]).toMatchObject({
				id: discarded,
				status: DeadLetterStatus.DISCARDED,
				discardedReason: 'Duplicate',
				discardedByUserId: ZOE,
				payloadSize: Buffer.byteLength(JSON.stringify(PAYLOAD))
			});
			expect(page.items[1]).toMatchObject({
				id,
				tenantId: ACME,
				status: DeadLetterStatus.REPLAYED,
				replayedByUserId: MARIE,
				replayedJobId: replayJobIdOf(id)
			});
			expect(page.items[0]).not.toHaveProperty('payload');
		});

		it("shows one letter's payload with its secrets masked, and 404 for a letter the store does not hold", async () => {
			const { service, letter } = world();
			const id = letter();

			const detail = await service.findOne(id);
			const missing = await refusalOf(service.findOne(UNKNOWN));

			expect(detail.payload).toEqual({ tenantId: ACME, messageId: 'm-1', accessToken: REDACTED_VALUE });
			expect(detail.metadata).toEqual({ stack: 'Error: provider down' });
			expect(detail.lastError).toBe('Error: provider down');
			expect(missing).toMatchObject({
				status: HttpStatus.NOT_FOUND,
				code: ApiErrorCode.JOB_DEAD_LETTER_NOT_FOUND
			});
		});

		it('masks a failure message that holds an email address or a token, in the list and in the detail', async () => {
			const { service, letter } = world();
			const id = letter({ lastError: 'Error: no mailbox for marie@example.com' });

			const page = await service.list({});
			const detail = await service.findOne(id);

			expect(page.items[0].lastError).toBe(REDACTED_VALUE);
			expect(detail.lastError).toBe(REDACTED_VALUE);
		});

		it('shows a letter asked for by its id in upper case', async () => {
			const { service, letter } = world();
			const id = letter({ id: HEX_LETTER });

			const detail = await service.findOne(HEX_LETTER.toUpperCase());

			expect(detail.id).toBe(id);
		});
	});
});

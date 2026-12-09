import { Logger } from '@nestjs/common';
import { DiscoveryService } from '@nestjs/core';
import { Metrics, Queue } from 'bullmq';
import { AdminQueueReader, QUEUE_READ_RETIRE_MS, QUEUE_READ_TIMEOUT_MS } from './admin-queue-reader.service';
import { AdminQueueCountsState } from './admin-workers.types';

const NOW = new Date('2026-11-30T09:00:00.000Z');

interface IQueueState {
	counts?: Record<string, number>;
	oldestWaitingAt?: Date;
	metrics?: Metrics;
}

const NO_METRICS: Metrics = { meta: { count: 0, prevTS: 0, prevCount: 0 }, data: [], count: 0 };

/** A queue handle over a stated store: the real class, so the reader recognises it, with its reads stubbed. */
function queueOf(name: string, state: IQueueState = {}): Queue {
	const queue = Object.create(Queue.prototype) as Queue;
	const waiting = state.oldestWaitingAt ? [{ timestamp: state.oldestWaitingAt.getTime() }] : [];
	return Object.assign(queue, {
		name,
		getJobCounts: jest.fn(async () => ({
			waiting: 0,
			active: 0,
			delayed: 0,
			completed: 0,
			failed: 0,
			...state.counts
		})),
		getWaiting: jest.fn(async () => waiting),
		getMetrics: jest.fn(async () => state.metrics ?? NO_METRICS)
	});
}

function readerOver(...instances: unknown[]): AdminQueueReader {
	const discovery = { getProviders: () => instances.map((instance) => ({ instance })) };
	return new AdminQueueReader(discovery as unknown as DiscoveryService);
}

describe('AdminQueueReader', () => {
	beforeEach(() => {
		// The store answers at 09:00 unless a case moves the clock.
		jest.useFakeTimers({ now: NOW });
	});

	afterEach(() => {
		jest.useRealTimers();
		jest.restoreAllMocks();
	});

	it('lists the queues this process registered, once per name, and none of its other providers', () => {
		const outbox = queueOf('event-outbox');
		const reader = readerOver({}, outbox, undefined, queueOf('event-outbox'), queueOf('webhooks'), 'value');

		const names = reader.registeredQueues().map((queue) => queue.name);

		expect(names).toEqual(['event-outbox', 'webhooks']);
		expect(reader.registeredQueues()[0]).toBe(outbox);
	});

	it("answers the store's counts, the oldest waiting job's age and an unknown throughput without metrics", async () => {
		const queue = queueOf('webhooks', {
			counts: { waiting: 12, active: 2, delayed: 3, completed: 40, failed: 1 },
			oldestWaitingAt: new Date('2026-11-30T08:59:15.000Z')
		});

		const reading = await readerOver(queue).read(queue, NOW);

		expect(reading).toEqual({
			state: AdminQueueCountsState.COUNTED,
			counts: {
				waiting: 12,
				active: 2,
				delayed: 3,
				completed: 40,
				failed: 1,
				oldestWaitingMs: 45_000,
				perMinute: null
			}
		});
		expect(queue.getJobCounts).toHaveBeenCalledWith('waiting', 'active', 'delayed', 'completed', 'failed');
		expect(queue.getWaiting).toHaveBeenCalledWith(0, 0);
	});

	it('answers no age when nothing waits', async () => {
		const queue = queueOf('webhooks');

		const reading = await readerOver(queue).read(queue, NOW);

		expect(reading.counts?.oldestWaitingMs).toBeNull();
	});

	it("answers the last full minute's completions while a consumer collects metrics", async () => {
		// The newest bucket (17) covers 08:58; the 20 completions since the newest point at 08:59:10 are 08:59's.
		const metrics = { meta: { count: 300, prevTS: NOW.getTime() - 50_000, prevCount: 280 }, data: [17], count: 9 };
		const queue = queueOf('webhooks', { metrics });

		const reading = await readerOver(queue).read(queue, NOW);

		expect(reading.counts?.perMinute).toBe(20);
		expect(queue.getMetrics).toHaveBeenCalledWith('completed', 0, 0);
	});

	it('answers the newest bucket when it covers the last full minute', async () => {
		const now = new Date('2026-11-30T09:00:40.000Z');
		const prevTS = new Date('2026-11-30T09:00:10.000Z').getTime();
		const metrics = { meta: { count: 305, prevTS, prevCount: 300 }, data: [17], count: 9 };
		const queue = queueOf('webhooks', { metrics });

		const reading = await readerOver(queue).read(queue, now);

		expect(reading.counts?.perMinute).toBe(17);
	});

	it('answers zero, not an old bucket, when the metrics prove no completion since a point 100 s old', async () => {
		const metrics = { meta: { count: 300, prevTS: NOW.getTime() - 100_000, prevCount: 300 }, data: [17], count: 9 };
		const queue = queueOf('webhooks', { metrics });

		const reading = await readerOver(queue).read(queue, NOW);

		expect(reading.counts?.perMinute).toBe(0);
	});

	it('answers an unknown throughput while no bucket covers the last full minute yet', async () => {
		const now = new Date('2026-11-30T09:00:40.000Z');
		const firstCompletion = new Date('2026-11-30T09:00:10.000Z').getTime();
		const metrics = { meta: { count: 1, prevTS: firstCompletion, prevCount: 0 }, data: [], count: 0 };
		const queue = queueOf('webhooks', { metrics });

		const reading = await readerOver(queue).read(queue, now);

		expect(reading.counts?.perMinute).toBeNull();
	});

	it('measures the ages of a shared read from the instant of each caller that joins it', async () => {
		const queue = queueOf('webhooks', {
			oldestWaitingAt: new Date('2026-11-30T08:59:00.000Z'),
			metrics: { meta: { count: 300, prevTS: NOW.getTime() - 50_000, prevCount: 280 }, data: [17], count: 9 }
		});
		let answerRead: (counts: Record<string, number>) => void = () => undefined;
		const stalled = new Promise<Record<string, number>>((resolve) => {
			answerRead = resolve;
		});
		jest.mocked(queue.getJobCounts).mockReturnValueOnce(stalled as never);
		const reader = readerOver(queue);
		const fiveMinutesLater = new Date(NOW.getTime() + 5 * 60_000);

		const first = reader.read(queue, NOW);
		const joining = reader.read(queue, fiveMinutesLater);
		answerRead({ waiting: 1, active: 0, delayed: 0, completed: 0, failed: 0 });
		const [firstReading, joiningReading] = await Promise.all([first, joining]);

		expect(queue.getJobCounts).toHaveBeenCalledTimes(1);
		expect(firstReading.counts).toEqual(expect.objectContaining({ oldestWaitingMs: 60_000, perMinute: 20 }));
		expect(joiningReading.counts).toEqual(expect.objectContaining({ oldestWaitingMs: 360_000, perMinute: null }));
	});

	it('answers unknown, not zero, for a minute that had not ended when the store answered', async () => {
		const metrics = { meta: { count: 300, prevTS: NOW.getTime() - 50_000, prevCount: 280 }, data: [17], count: 9 };
		const queue = queueOf('webhooks', { metrics });
		const reader = readerOver(queue);

		const atFive = await reader.read(queue, new Date('2026-11-30T09:05:00.000Z'));
		const atHalfPast = await reader.read(queue, new Date('2026-11-30T09:00:30.000Z'));

		expect(atFive.counts?.perMinute).toBeNull();
		expect(atHalfPast.counts?.perMinute).toBe(20);
	});

	it('answers zero completions a minute once the newest metric point is older than two minutes', async () => {
		const metrics = { meta: { count: 300, prevTS: NOW.getTime() - 120_001, prevCount: 300 }, data: [17], count: 9 };
		const queue = queueOf('webhooks', { metrics });

		const reading = await readerOver(queue).read(queue, NOW);

		expect(reading.counts?.perMinute).toBe(0);
	});

	it('answers a queue whose store fails as unreachable, never as empty', async () => {
		jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
		const queue = queueOf('webhooks');
		jest.mocked(queue.getJobCounts).mockRejectedValue(new Error('Connection is closed.'));

		const reading = await readerOver(queue).read(queue, NOW);

		expect(reading).toEqual({ state: AdminQueueCountsState.UNREACHABLE, counts: null });
		expect(Logger.prototype.warn).toHaveBeenCalledWith(expect.stringContaining('Connection is closed.'));
	});

	it('answers a queue whose store does not answer in time as unreachable', async () => {
		jest.useFakeTimers();
		jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
		const queue = queueOf('webhooks');
		jest.mocked(queue.getJobCounts).mockReturnValue(new Promise(() => undefined));

		const pending = readerOver(queue).read(queue, NOW);
		await jest.advanceTimersByTimeAsync(QUEUE_READ_TIMEOUT_MS);

		await expect(pending).resolves.toEqual({ state: AdminQueueCountsState.UNREACHABLE, counts: null });
	});

	it('keeps one read of a stalled queue outstanding across refreshes, and starts a new one once it settles', async () => {
		jest.useFakeTimers();
		jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
		const queue = queueOf('webhooks');
		let answerStalledRead: (counts: Record<string, number>) => void = () => undefined;
		const stalled = new Promise<Record<string, number>>((resolve) => {
			answerStalledRead = resolve;
		});
		jest.mocked(queue.getJobCounts).mockReturnValueOnce(stalled as never);
		const reader = readerOver(queue);

		for (let refresh = 0; refresh < 3; refresh += 1) {
			const pending = reader.read(queue, NOW);
			await jest.advanceTimersByTimeAsync(QUEUE_READ_TIMEOUT_MS);
			await expect(pending).resolves.toEqual({ state: AdminQueueCountsState.UNREACHABLE, counts: null });
		}
		expect(queue.getJobCounts).toHaveBeenCalledTimes(1);

		answerStalledRead({ waiting: 1, active: 0, delayed: 0, completed: 0, failed: 0 });
		await jest.advanceTimersByTimeAsync(0);
		const reading = await reader.read(queue, NOW);

		expect(reading.state).toBe(AdminQueueCountsState.COUNTED);
		expect(queue.getJobCounts).toHaveBeenCalledTimes(2);
	});

	it('holds two reads of a queue at most while the store answers none, however often the page refreshes', async () => {
		jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
		const queue = queueOf('webhooks');
		jest.mocked(queue.getJobCounts).mockReturnValue(new Promise(() => undefined));
		const reader = readerOver(queue);

		for (let refresh = 0; refresh < 10; refresh += 1) {
			const pending = reader.read(queue, NOW);
			await jest.advanceTimersByTimeAsync(QUEUE_READ_RETIRE_MS);
			await expect(pending).resolves.toEqual({ state: AdminQueueCountsState.UNREACHABLE, counts: null });
		}

		expect(queue.getJobCounts).toHaveBeenCalledTimes(2);
	});

	it('retires a read the store never answers, and a late answer leaves the fresh read in place', async () => {
		jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
		const queue = queueOf('webhooks');
		const counts = { waiting: 1, active: 0, delayed: 0, completed: 0, failed: 0 };
		const neverAnswered = deferredCounts();
		const fresh = deferredCounts();
		jest.mocked(queue.getJobCounts)
			.mockReturnValueOnce(neverAnswered.promise as never)
			.mockReturnValueOnce(fresh.promise as never);
		const reader = readerOver(queue);

		const first = reader.read(queue, NOW);
		await jest.advanceTimersByTimeAsync(QUEUE_READ_RETIRE_MS - 1);
		await expect(first).resolves.toEqual({ state: AdminQueueCountsState.UNREACHABLE, counts: null });
		void reader.read(queue, NOW);
		expect(queue.getJobCounts).toHaveBeenCalledTimes(1);

		await jest.advanceTimersByTimeAsync(1);
		const afterRetirement = reader.read(queue, NOW);
		expect(queue.getJobCounts).toHaveBeenCalledTimes(2);

		neverAnswered.answer(counts);
		await jest.advanceTimersByTimeAsync(0);
		const joining = reader.read(queue, NOW);
		fresh.answer(counts);

		await expect(afterRetirement).resolves.toEqual(
			expect.objectContaining({ state: AdminQueueCountsState.COUNTED })
		);
		await expect(joining).resolves.toEqual(expect.objectContaining({ state: AdminQueueCountsState.COUNTED }));
		expect(queue.getJobCounts).toHaveBeenCalledTimes(2);
	});
});

/** A store answer the case gives when it chooses. */
function deferredCounts() {
	let answer: (counts: Record<string, number>) => void = () => undefined;
	const promise = new Promise<Record<string, number>>((resolve) => {
		answer = resolve;
	});
	return { promise, answer: (counts: Record<string, number>) => answer(counts) };
}

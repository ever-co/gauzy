import { Injectable, Logger } from '@nestjs/common';
import { DiscoveryService } from '@nestjs/core';
import { Metrics, Queue } from 'bullmq';
import { messageOf } from '../schedule/repeating-pass';
import { AdminQueueCountsState, IAdminQueueCounts, IAdminQueueReading } from './admin-workers.types';

/** How long one queue's counts may take before the queue reads as unreachable. */
export const QUEUE_READ_TIMEOUT_MS = 2_000;

/** How long a shared read may stay unanswered before the next refresh starts a fresh one in its place. */
export const QUEUE_READ_RETIRE_MS = 5 * QUEUE_READ_TIMEOUT_MS;

const MINUTE_MS = 60_000;

function isQueue(instance: unknown): instance is Queue {
	return instance instanceof Queue;
}

/** One queue per name: two modules that register the same queue hold two handles on it. */
function uniqueByName(queues: Queue[]): Queue[] {
	const byName = new Map<string, Queue>();
	for (const queue of queues) {
		if (!byName.has(queue.name)) {
			byName.set(queue.name, queue);
		}
	}
	return [...byName.values()];
}

/** The work's answer, or a rejection once the bound passes first: a queue store that is down may never answer. */
async function withinMs<T>(work: Promise<T>, boundMs: number): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const bound = new Promise<never>((_, reject) => {
		timer = setTimeout(() => reject(new Error(`The queue store did not answer within ${boundMs} ms.`)), boundMs);
		timer.unref?.();
	});
	try {
		return await Promise.race([work, bound]);
	} finally {
		clearTimeout(timer);
	}
}

/** What the queue store answers for one queue, before any age is measured from it. */
interface IQueueObservation {
	counts: Record<string, number>;
	/** When the oldest waiting job was added; none when nothing waits. */
	oldestWaitingSince: number | null;
	completedMetrics: Metrics;
	/** When the store answered: the metrics tell nothing of a minute that had not ended by then. */
	observedAt: number;
}

async function observe(queue: Queue): Promise<IQueueObservation> {
	const counts = await queue.getJobCounts('waiting', 'active', 'delayed', 'completed', 'failed');
	const [oldest] = await queue.getWaiting(0, 0);
	const completedMetrics = await queue.getMetrics('completed', 0, 0);
	const observedAt = Date.now();
	return { counts, oldestWaitingSince: oldest?.timestamp ?? null, completedMetrics, observedAt };
}

function waitedMs(since: number | null, now: Date): number | null {
	if (since === null) {
		return null;
	}
	return Math.max(now.getTime() - since, 0);
}

function minuteOf(instantMs: number): number {
	return Math.floor(instantMs / MINUTE_MS);
}

/**
 * The jobs completed in the last full minute before `now`; unknown when the observation does not tell it: no metrics
 * collected, or a minute that had not ended when the store answered.
 */
function completedLastMinute(observation: IQueueObservation, now: Date): number | null {
	const metrics = observation.completedMetrics;
	const isCollected = metrics.meta.prevTS > 0;
	if (!isCollected) {
		return null;
	}
	const lastMinute = minuteOf(now.getTime()) - 1;
	const isObservedAfterLastMinute = minuteOf(observation.observedAt) > lastMinute;
	if (!isObservedAfterLastMinute) {
		return null;
	}
	return completedInEndedMinute(metrics, lastMinute);
}

/**
 * The jobs completed in a minute that had ended when the metrics were read.
 *
 * A consumer that collects metrics records each completion in `count`. When a completion lands in a later minute
 * than `prevTS`, it pushes the bucket of the minute before its own, and moves `prevTS` and `prevCount` to itself.
 * So the newest bucket covers the minute before `prevTS`'s, the completions since `prevTS` (`count - prevCount`) all
 * fall in `prevTS`'s minute, and no job completed in any later minute up to the read.
 */
function completedInEndedMinute(metrics: Metrics, lastMinute: number): number | null {
	const pointMinute = minuteOf(metrics.meta.prevTS);
	if (lastMinute > pointMinute) {
		return 0;
	}
	if (lastMinute === pointMinute) {
		return metrics.meta.count - metrics.meta.prevCount;
	}
	const [newestBucket] = metrics.data;
	const bucketCoversLastMinute = lastMinute === pointMinute - 1;
	if (bucketCoversLastMinute) {
		return newestBucket ?? null;
	}
	return null;
}

/** The observation's counts, with its ages measured from `now`. */
function countsAt(observation: IQueueObservation, now: Date): IAdminQueueCounts {
	return {
		waiting: observation.counts.waiting,
		active: observation.counts.active,
		delayed: observation.counts.delayed,
		completed: observation.counts.completed,
		failed: observation.counts.failed,
		oldestWaitingMs: waitedMs(observation.oldestWaitingSince, now),
		perMinute: completedLastMinute(observation, now)
	};
}

/**
 * The queues this process registered on the platform's queue layer, and their counts.
 *
 * A process holds a handle only on the queues its own modules register, so a queue that only another process
 * serves is not among them. A read that fails or outlasts {@link QUEUE_READ_TIMEOUT_MS} answers the queue as
 * unreachable, logged, and never as empty.
 */
@Injectable()
export class AdminQueueReader {
	private readonly logger = new Logger(AdminQueueReader.name);
	private readonly readsInFlight = new Map<string, Promise<IQueueObservation>>();
	/** The read of each queue retired unanswered that still runs against the store: one per queue at most. */
	private readonly abandonedReads = new Map<string, Promise<IQueueObservation>>();

	constructor(private readonly discovery: DiscoveryService) {}

	/** The queues this process registered, each once. */
	registeredQueues(): Queue[] {
		const instances = this.discovery.getProviders().map((wrapper) => wrapper.instance);
		return uniqueByName(instances.filter(isQueue));
	}

	/**
	 * What the queue store answers for one queue now.
	 *
	 * @param queue A queue this process registered.
	 * @param now The instant the ages are measured from.
	 */
	async read(queue: Queue, now: Date): Promise<IAdminQueueReading> {
		try {
			const observation = await withinMs(this.sharedObservationOf(queue), QUEUE_READ_TIMEOUT_MS);
			return { state: AdminQueueCountsState.COUNTED, counts: countsAt(observation, now) };
		} catch (error) {
			this.logger.warn(`Could not read the counts of queue "${queue.name}": ${messageOf(error)}`);
			return { state: AdminQueueCountsState.UNREACHABLE, counts: null };
		}
	}

	/**
	 * The read of the queue still in flight, or a new one. A read the bound gave up on keeps running against the
	 * store, so while the store stalls each queue holds one shared read, and at most one retired read besides, never
	 * one more per refresh. Only what the store answers is shared: each caller measures the ages from its own instant.
	 */
	private sharedObservationOf(queue: Queue): Promise<IQueueObservation> {
		const inFlight = this.readsInFlight.get(queue.name);
		if (inFlight) {
			return inFlight;
		}
		const read = observe(queue);
		this.readsInFlight.set(queue.name, read);
		this.retireOnceDoneOrStale(queue.name, read);
		return read;
	}

	/**
	 * Lets the next refresh start a fresh read once this one settles, or once it has gone unanswered for
	 * {@link QUEUE_READ_RETIRE_MS}: a store that never answers it would otherwise hold the queue unreachable for the
	 * life of the process.
	 *
	 * BullMQ's calls cannot be cancelled, so a retired read goes on until the store answers it. While an earlier
	 * retired read of the queue is still unanswered, this one is not retired but looked at again a period later: a
	 * store that answers nothing holds two reads of the queue at most, however often the page refreshes.
	 */
	private retireOnceDoneOrStale(name: string, read: Promise<IQueueObservation>): void {
		let timer: ReturnType<typeof setTimeout>;
		const retireIfStale = () => {
			if (this.abandonedReads.has(name)) {
				timer = this.after(QUEUE_READ_RETIRE_MS, retireIfStale);
				return;
			}
			this.abandonedReads.set(name, read);
			this.retire(name, read);
		};
		timer = this.after(QUEUE_READ_RETIRE_MS, retireIfStale);
		const settled = () => {
			clearTimeout(timer);
			this.retire(name, read);
			if (this.abandonedReads.get(name) === read) {
				this.abandonedReads.delete(name);
			}
		};
		read.then(settled, settled);
	}

	/** Calls `work` once `ms` passed; the process's exit is never held by the wait. */
	private after(ms: number, work: () => void): ReturnType<typeof setTimeout> {
		const timer = setTimeout(work, ms);
		timer.unref?.();
		return timer;
	}

	/** Forgets the read, unless a fresh read has taken its place. */
	private retire(name: string, read: Promise<IQueueObservation>): void {
		const isStillShared = this.readsInFlight.get(name) === read;
		if (isStillShared) {
			this.readsInFlight.delete(name);
		}
	}
}

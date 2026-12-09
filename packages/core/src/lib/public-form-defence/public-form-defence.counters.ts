import { setTimeout as delay } from 'node:timers/promises';
import { createClient } from 'redis';
import { REDIS_THROTTLER_TIMEOUT_MS } from '../throttler/redis-throttler.storage';
import { IPublicFormDefenceClock } from './public-form-defence.clock';

type RedisClient = ReturnType<typeof createClient>;

const KEY_PREFIX = 'public-form-defence:';

/**
 * Upper bound on the windows kept by the in-process store, so a spray of distinct email addresses cannot
 * grow it without limit. Ended windows are dropped first, the oldest live one only when none has ended.
 */
export const PUBLIC_FORM_COUNTERS_MEMORY_MAX_ENTRIES = 50_000;

/**
 * The window a use was taken from. Windows are fixed slices of time (`windowMs` long, counted from the
 * epoch), so a use given back reaches the window it was taken from and never a later one.
 */
export interface PublicFormUseReceipt {
	readonly key: string;
	readonly windowEndsAt: number;
}

/** A use taken, with the window to give it back to. */
export interface PublicFormGrantedUse {
	readonly granted: true;
	readonly receipt: PublicFormUseReceipt;
}

/** No use left in the window. */
export interface PublicFormRefusedUse {
	readonly granted: false;
	/** Seconds until the window ends. */
	readonly retryAfterSeconds: number;
}

/** The answer to one request for a use of an allowance. */
export type PublicFormAllowance = PublicFormGrantedUse | PublicFormRefusedUse;

/** True for a use taken, false for a refusal. */
export function isGrantedUse(allowance: PublicFormAllowance): allowance is PublicFormGrantedUse {
	return allowance.granted === true;
}

/**
 * Allowances of `limit` uses per window. A refused request takes nothing, and a use taken for a submission
 * that ends up refused or challenged is given back, so only accepted submissions spend an allowance.
 */
export interface PublicFormCounters {
	/** Takes one use; throws when the store cannot answer. */
	take(key: string, limit: number, windowMs: number): Promise<PublicFormAllowance>;
	/** Gives back one use to the window of its receipt; nothing once that window has ended. */
	giveBack(receipt: PublicFormUseReceipt): Promise<void>;
}

/** The window of `windowMs` that `now` falls in, for the key. */
function windowAt(key: string, now: number, windowMs: number): PublicFormUseReceipt {
	const index = Math.floor(now / windowMs);

	return { key: `${key}:${index}`, windowEndsAt: (index + 1) * windowMs };
}

/** A refusal until the window ends, never announced as less than a second. */
function refusedFor(remainingMs: number): PublicFormRefusedUse {
	const seconds = Math.ceil(remainingMs / 1_000);

	return { granted: false, retryAfterSeconds: Math.max(1, seconds) };
}

/** The uses counted in one window of the in-process store. */
interface MemoryWindow {
	readonly count: number;
	readonly endsAt: number;
}

/** The store of a deployment without Redis, timed by the defence's clock. */
export class MemoryPublicFormCounters implements PublicFormCounters {
	private readonly windows = new Map<string, MemoryWindow>();

	constructor(private readonly clock: IPublicFormDefenceClock) {}

	async take(key: string, limit: number, windowMs: number): Promise<PublicFormAllowance> {
		const now = this.clock.now();
		const window = windowAt(key, now, windowMs);
		const count = this.countOf(window.key, now);

		if (count >= limit) {
			return refusedFor(window.windowEndsAt - now);
		}

		this.windows.set(window.key, { count: count + 1, endsAt: window.windowEndsAt });

		return { granted: true, receipt: window };
	}

	/** A window whose every use came back is forgotten, so refused submissions leave nothing to evict others. */
	async giveBack(receipt: PublicFormUseReceipt): Promise<void> {
		const ended = receipt.windowEndsAt <= this.clock.now();
		const window = this.windows.get(receipt.key);

		if (ended || window === undefined) {
			return;
		}

		if (window.count <= 1) {
			this.windows.delete(receipt.key);
			return;
		}

		this.windows.set(receipt.key, { count: window.count - 1, endsAt: window.endsAt });
	}

	/** The uses counted in a window, making room for it when it is new. */
	private countOf(windowKey: string, now: number): number {
		const window = this.windows.get(windowKey);

		if (window !== undefined) {
			return window.count;
		}

		this.makeRoom(now);

		return 0;
	}

	/** When full, forgets every ended window; the oldest live one goes only when none has ended. */
	private makeRoom(now: number): void {
		if (this.windows.size < PUBLIC_FORM_COUNTERS_MEMORY_MAX_ENTRIES) {
			return;
		}

		for (const [key, window] of this.windows) {
			if (window.endsAt <= now) {
				this.windows.delete(key);
			}
		}

		if (this.windows.size < PUBLIC_FORM_COUNTERS_MEMORY_MAX_ENTRIES) {
			return;
		}

		const oldest = this.windows.keys().next();

		if (!oldest.done) {
			this.windows.delete(oldest.value);
		}
	}
}

/** Rejects once `milliseconds` have passed, unless `signal` cancels it first. */
async function failAfter(milliseconds: number, signal: AbortSignal): Promise<never> {
	await delay(milliseconds, undefined, { ref: false, signal });

	throw new Error(`Redis did not answer within ${milliseconds}ms`);
}

/**
 * Bounds one sequence of commands: a node-redis client that is disconnected parks commands in its offline
 * queue instead of rejecting them, and this sits on a public form's submission.
 */
async function withinDeadline<T>(operation: Promise<T>): Promise<T> {
	const cancel = new AbortController();

	try {
		return await Promise.race([operation, failAfter(REDIS_THROTTLER_TIMEOUT_MS, cancel.signal)]);
	} finally {
		cancel.abort();
	}
}

/** A client that is not connected is not asked: it would replay the commands long after this request. */
function assertConnected(client: RedisClient): void {
	if (client.isReady === false) {
		throw new Error('Redis client is not connected');
	}
}

/** The store shared by every API replica, on the platform's Redis. */
export class RedisPublicFormCounters implements PublicFormCounters {
	constructor(
		private readonly client: RedisClient,
		private readonly clock: IPublicFormDefenceClock
	) {}

	take(key: string, limit: number, windowMs: number): Promise<PublicFormAllowance> {
		const window = windowAt(`${KEY_PREFIX}${key}`, this.clock.now(), windowMs);

		return withinDeadline(this.takeInRedis(window, limit));
	}

	async giveBack(receipt: PublicFormUseReceipt): Promise<void> {
		if (receipt.windowEndsAt <= this.clock.now()) {
			return;
		}

		await withinDeadline(this.giveBackInRedis(receipt.key));
	}

	/**
	 * Counts the use first and takes it back when it went over the limit, so two replicas answering at the
	 * same moment never grant more than the limit between them.
	 */
	private async takeInRedis(window: PublicFormUseReceipt, limit: number): Promise<PublicFormAllowance> {
		assertConnected(this.client);

		const results = await this.client.multi().incr(window.key).pTTL(window.key).exec();
		const count = Number(results?.[0]);
		const keyRemainingMs = Number(results?.[1]);
		const remainingMs = Math.max(1, window.windowEndsAt - this.clock.now());

		if (!Number.isInteger(count)) {
			throw new Error('Redis returned no count');
		}

		// -1: the key has no expiry yet (first use of the window); -2: it vanished between the two commands.
		const hasExpiry = keyRemainingMs > 0;

		if (!hasExpiry) {
			await this.client.pExpire(window.key, remainingMs);
		}

		if (count > limit) {
			await this.client.decr(window.key);
			return refusedFor(remainingMs);
		}

		return { granted: true, receipt: window };
	}

	private async giveBackInRedis(redisKey: string): Promise<void> {
		assertConnected(this.client);

		const results = await this.client.multi().decr(redisKey).pTTL(redisKey).exec();
		const remainingMs = Number(results?.[1]);

		// The window ended before the use came back: the decrement made a key without expiry, which would
		// otherwise stay forever.
		if (remainingMs === -1) {
			await this.client.del(redisKey);
		}
	}
}

/**
 * Upper bound on the spent challenges kept by the in-process store. A spent challenge is never forgotten
 * before it expires, so once full the store refuses new spends instead of dropping a live one.
 */
export const PUBLIC_FORM_SPENT_CHALLENGES_MAX_ENTRIES = 50_000;

/** The solved challenges already spent, each kept until its challenge expires. */
export interface PublicFormSpentChallenges {
	/**
	 * Records a solved challenge as spent until `expiresAt`. `false` when it was spent before or cannot be
	 * kept; throws when the store cannot answer.
	 */
	spend(key: string, expiresAt: number): Promise<boolean>;
}

/** The spent challenges of a deployment without Redis, apart from the allowances so none is evicted. */
export class MemoryPublicFormSpentChallenges implements PublicFormSpentChallenges {
	private readonly expiries = new Map<string, number>();

	constructor(
		private readonly clock: IPublicFormDefenceClock,
		private readonly capacity: number = PUBLIC_FORM_SPENT_CHALLENGES_MAX_ENTRIES
	) {}

	async spend(key: string, expiresAt: number): Promise<boolean> {
		const now = this.clock.now();
		const spentUntil = this.expiries.get(key);

		if (spentUntil !== undefined && spentUntil > now) {
			return false;
		}

		if (!this.hasRoom(now)) {
			return false;
		}

		this.expiries.set(key, expiresAt);

		return true;
	}

	/** Forgets the challenges that expired when the store is full, and says whether one more fits. */
	private hasRoom(now: number): boolean {
		if (this.expiries.size < this.capacity) {
			return true;
		}

		for (const [key, expiresAt] of this.expiries) {
			if (expiresAt <= now) {
				this.expiries.delete(key);
			}
		}

		return this.expiries.size < this.capacity;
	}
}

/** The spent challenges shared by every API replica, each a Redis key that expires with its challenge. */
export class RedisPublicFormSpentChallenges implements PublicFormSpentChallenges {
	constructor(
		private readonly client: RedisClient,
		private readonly clock: IPublicFormDefenceClock
	) {}

	spend(key: string, expiresAt: number): Promise<boolean> {
		return withinDeadline(this.spendInRedis(`${KEY_PREFIX}spent:${key}`, expiresAt));
	}

	private async spendInRedis(redisKey: string, expiresAt: number): Promise<boolean> {
		assertConnected(this.client);

		const remainingMs = expiresAt - this.clock.now();
		const reply = await this.client.set(redisKey, '1', { NX: true, PX: Math.max(1, remainingMs) });

		return reply === 'OK';
	}
}

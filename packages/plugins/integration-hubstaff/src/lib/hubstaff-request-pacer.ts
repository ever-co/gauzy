import { HttpException, HttpStatus } from '@nestjs/common';
import { HubstaffErrorCode } from '@gauzy/contracts';

/** The shortest gap between two requests of one connection. */
export const HUBSTAFF_MIN_SPACING_MS = 1_000;

/** The gap between two requests of one connection while Hubstaff states no limit. */
export const HUBSTAFF_DEFAULT_SPACING_MS = 4_000;

/** The longest single wait a "too many requests" answer is honoured with. */
export const HUBSTAFF_MAX_RETRY_AFTER_MS = 15 * 60_000;

/** How long a sync, through a run or the existing sync routes, may wait for Hubstaff in total. */
export const HUBSTAFF_SYNC_WAIT_BUDGET_MS = 2 * 60 * 60_000;

/** How long a read a person waits for on the page (the organization and project pickers) may wait in total. */
export const HUBSTAFF_PAGE_WAIT_BUDGET_MS = 20_000;

/** How many connections the pacer remembers; the least recently used is forgotten past it. */
export const HUBSTAFF_PACER_MAX_ENTRIES = 1_000;

/**
 * How long one sync or one page read may still wait for Hubstaff: a "too many requests" pause, a retry's back-off
 * and the spacing between requests all count against it. Once spent, the read ends with
 * {@link HubstaffRateLimitedException} instead of waiting on.
 *
 * Only the waits Hubstaff's limits ask for count. The time requests take does not, nor does a renewal of the
 * connection's token: its lock and its token request each have their own time limit, and a renewal that runs out of
 * time is no rate limit.
 */
export class HubstaffWaitBudget {
	private spentMs = 0;
	private readonly exhaustedListeners = new Set<() => void>();

	constructor(readonly limitMs: number) {}

	/** A budget for a sync: two hours. */
	static forSync(): HubstaffWaitBudget {
		return new HubstaffWaitBudget(HUBSTAFF_SYNC_WAIT_BUDGET_MS);
	}

	/** A budget for a read a person waits for on the page: twenty seconds. */
	static forPage(): HubstaffWaitBudget {
		return new HubstaffWaitBudget(HUBSTAFF_PAGE_WAIT_BUDGET_MS);
	}

	/** The time left. */
	get remainingMs(): number {
		return Math.max(0, this.limitMs - this.spentMs);
	}

	/** The time waited so far. */
	get waitedMs(): number {
		return this.spentMs;
	}

	/**
	 * Takes `ms` from the budget.
	 *
	 * @param ms The wait about to be made.
	 * @param until When Hubstaff said requests are accepted again, for the refusal.
	 * @throws HubstaffRateLimitedException when the wait does not fit in what is left.
	 */
	spend(ms: number, until?: Date): void {
		if (ms > this.remainingMs) {
			throw new HubstaffRateLimitedException(until ?? new Date(Date.now() + ms));
		}
		this.spentMs += ms;
		if (this.remainingMs <= 0) {
			const listeners = [...this.exhaustedListeners];
			this.exhaustedListeners.clear();
			for (const listener of listeners) {
				listener();
			}
		}
	}

	/**
	 * Calls `listener` once nothing is left of the budget: at once when nothing is left now.
	 *
	 * @returns What stops the listening.
	 */
	onExhausted(listener: () => void): () => void {
		if (this.remainingMs <= 0) {
			listener();
			return () => undefined;
		}
		this.exhaustedListeners.add(listener);
		return () => {
			this.exhaustedListeners.delete(listener);
		};
	}
}

/**
 * The answer to a read that would have to wait for Hubstaff longer than it may: `429` with
 * {@link HubstaffErrorCode.RATE_LIMITED} and the time Hubstaff gave.
 */
export class HubstaffRateLimitedException extends HttpException {
	constructor(readonly retryAt: Date) {
		super(
			{
				statusCode: HttpStatus.TOO_MANY_REQUESTS,
				code: HubstaffErrorCode.RATE_LIMITED,
				message: 'Hubstaff is limiting requests. Try again later.',
				retryAt: retryAt.toISOString()
			},
			HttpStatus.TOO_MANY_REQUESTS
		);
		this.name = 'HubstaffRateLimitedException';
	}
}

/** What one connection's pace stands at. */
interface IPace {
	/** When its next request may leave. */
	nextAt: number;
	/** The gap to keep after the request in flight. */
	spacingMs: number;
	/** The tail of its queue: requests of one connection leave one after the other. */
	queue: Promise<void>;
	/** How many requests are running or waiting for their turn. */
	pending: number;
	/** How many of them wait with each budget: a run's requests share one. */
	pendingByBudget: Map<HubstaffWaitBudget, number>;
	/**
	 * The times each budget has been charged for waiting on this connection, in order and apart: a wait of its
	 * requests within them is taken already, by whichever of them waited for it. Times no wait can reach any more
	 * (before the oldest request waiting in the queue) are dropped.
	 */
	charged: WeakMap<HubstaffWaitBudget, Array<[number, number]>>;
	/** The end of the latest time any budget was charged for: a connection is remembered until then. */
	chargedTo: number;
	/** When each request waiting in the queue began to wait. */
	waitingSince: number[];
}

/** How much of the time from `from` to `to` the charged times cover. */
function coveredMs(charged: ReadonlyArray<readonly [number, number]>, from: number, to: number): number {
	return charged.reduce((ms, [start, end]) => ms + Math.max(0, Math.min(end, to) - Math.max(start, from)), 0);
}

/** The charged times with the time from `from` to `to` added: in order, and joined where they meet. */
function withCharged(
	charged: ReadonlyArray<readonly [number, number]>,
	from: number,
	to: number
): Array<[number, number]> {
	const joined: Array<[number, number]> = [];
	for (const [start, end] of [...charged, [from, to] as const].sort(([a], [b]) => a - b)) {
		const last = joined[joined.length - 1];
		if (last && start <= last[1]) {
			last[1] = Math.max(last[1], end);
		} else {
			joined.push([start, end]);
		}
	}
	return joined;
}

/**
 * Reads one header whatever its case: a plain object of headers, or an `AxiosHeaders`.
 *
 * @param headers The answer's headers.
 * @param names The names to try, in order.
 */
export function readHeader(headers: unknown, ...names: string[]): string | undefined {
	if (!headers || typeof headers !== 'object') {
		return undefined;
	}
	const entries = Object.entries(
		typeof (headers as { toJSON?: () => object }).toJSON === 'function'
			? (headers as { toJSON: () => object }).toJSON()
			: (headers as object)
	);
	for (const name of names) {
		const found = entries.find(([key]) => key.toLowerCase() === name.toLowerCase());
		if (found && found[1] !== undefined && found[1] !== null) {
			return String(Array.isArray(found[1]) ? found[1][0] : found[1]);
		}
	}
	return undefined;
}

/**
 * How long Hubstaff asked to wait, from `Retry-After` (seconds or an HTTP date) or, failing that, the limit's reset.
 *
 * @param headers The "too many requests" answer's headers.
 * @param now The time now.
 * @returns The wait, in milliseconds, or `undefined` when Hubstaff gave none.
 */
export function retryAfterMs(headers: unknown, now = Date.now()): number | undefined {
	const retryAfter = readHeader(headers, 'retry-after');
	if (retryAfter !== undefined) {
		const seconds = Number(retryAfter);
		if (Number.isFinite(seconds)) {
			return Math.max(0, seconds * 1000);
		}
		const at = Date.parse(retryAfter);
		if (Number.isFinite(at)) {
			return Math.max(0, at - now);
		}
	}
	const reset = resetMs(headers, now);
	return reset;
}

/** When the limit resets, from `RateLimit-Reset` / `X-RateLimit-Reset`: seconds from now, or an epoch time. */
function resetMs(headers: unknown, now: number): number | undefined {
	const reset = Number(readHeader(headers, 'ratelimit-reset', 'x-ratelimit-reset'));
	if (!Number.isFinite(reset) || reset < 0) {
		return undefined;
	}
	// Values past a billion are epoch seconds; smaller ones are seconds from now.
	return reset > 1e9 ? Math.max(0, reset * 1000 - now) : reset * 1000;
}

/**
 * The gap to keep before a connection's next request, from what Hubstaff said about its limit: the time left until
 * the limit resets shared out over the requests that remain, never under one second; four seconds when Hubstaff
 * said nothing; the whole time until the reset when no request remains.
 *
 * @param headers The last answer's headers.
 * @param now The time now.
 */
export function spacingFrom(headers: unknown, now = Date.now()): number {
	const remaining = Number(readHeader(headers, 'ratelimit-remaining', 'x-ratelimit-remaining'));
	const reset = resetMs(headers, now);
	if (!Number.isFinite(remaining) || reset === undefined) {
		return HUBSTAFF_DEFAULT_SPACING_MS;
	}
	if (remaining <= 0) {
		return Math.max(HUBSTAFF_MIN_SPACING_MS, reset);
	}
	return Math.max(HUBSTAFF_MIN_SPACING_MS, Math.ceil(reset / remaining));
}

/**
 * Paces the requests of each Hubstaff connection on their own. Requests of one connection leave one at a time,
 * spaced by what Hubstaff last said about its limit; a connection's pace never delays a request of another
 * connection, organization or tenant. It remembers at most {@link HUBSTAFF_PACER_MAX_ENTRIES} connections.
 */
export class HubstaffRequestPacer {
	private readonly paces = new Map<string, IPace>();

	constructor(
		private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
		private readonly now: () => number = Date.now
	) {}

	/**
	 * Runs `request` in the connection's turn: after the requests of the same connection before it, and after the
	 * gap Hubstaff's limit asks for. The time spent waiting, in the queue and for the gap, is taken from `budget`: a
	 * request that would wait longer than its budget allows ends with {@link HubstaffRateLimitedException} instead.
	 *
	 * A request that is answered "too many requests" should call {@link holdUntil} before it settles, so the
	 * connection's next request already waits for the pause.
	 *
	 * @param key The connection (tenant and connection id).
	 * @param budget What the caller may still wait.
	 * @param request The request; it answers the headers the next gap is read from.
	 */
	async inTurn<T>(key: string, budget: HubstaffWaitBudget, request: () => Promise<{ result: T; headers?: unknown }>): Promise<T> {
		const pace = this.pace(key);
		const previous = pace.queue;
		let release: () => void = () => undefined;
		const mine = new Promise<void>((resolve) => (release = resolve));
		// The next request waits for the one before this one as well, should this one give up while queued.
		pace.queue = previous.then(() => mine);
		const othersAhead = pace.pending - (pace.pendingByBudget.get(budget) ?? 0);
		pace.pending++;
		pace.pendingByBudget.set(budget, (pace.pendingByBudget.get(budget) ?? 0) + 1);
		try {
			await this.waitInQueue(pace, previous, budget, othersAhead > 0);
			// A pause can be set while this request sleeps: it is checked again before the request leaves. Each wait is
			// charged from the time it was worked out at, so what is slept is what was charged.
			let until = pace.nextAt;
			let from = this.now();
			while (until > from) {
				this.charge(pace, budget, from, until, new Date(until));
				await this.sleep(until - from);
				if (pace.nextAt <= until) {
					break;
				}
				from = Math.max(this.now(), until);
				until = pace.nextAt;
			}
			try {
				const { result, headers } = await request();
				pace.spacingMs = spacingFrom(headers, this.now());
				return result;
			} catch (error) {
				pace.spacingMs = Math.max(pace.spacingMs, HUBSTAFF_DEFAULT_SPACING_MS);
				throw error;
			} finally {
				// Never shorter than a pause the request set.
				pace.nextAt = Math.max(pace.nextAt, this.now() + pace.spacingMs);
			}
		} finally {
			pace.pending--;
			const left = (pace.pendingByBudget.get(budget) ?? 1) - 1;
			if (left > 0) {
				pace.pendingByBudget.set(budget, left);
			} else {
				pace.pendingByBudget.delete(budget);
			}
			release();
		}
	}

	/**
	 * Waits for the requests ahead in the connection's queue, at most what is left of `budget`.
	 *
	 * Behind requests of other budgets (a person's page, another caller), the time waited is taken from `budget`, less
	 * the time it was charged for already on this connection: the gaps and the queue of its own requests ahead, before
	 * or after it joined, are part of that same time. It waits out that time, then at most what is left.
	 *
	 * Behind the requests of its own budget only (the other calls of one run, started together), nothing is taken: each
	 * of those takes its own wait for Hubstaff's gap from the budget as it leaves, and the time this request spends
	 * behind them is that same time. Such a request waits for as long as the budget has time left, and ends with
	 * {@link HubstaffRateLimitedException} once it has none.
	 *
	 * @param othersAhead Whether a request of another budget is ahead of it.
	 */
	private async waitInQueue(
		pace: IPace,
		previous: Promise<void>,
		budget: HubstaffWaitBudget,
		othersAhead: boolean
	): Promise<void> {
		const startedAt = this.now();
		pace.waitingSince.push(startedAt);
		try {
			await this.queued(pace, previous, budget, othersAhead, startedAt);
			if (othersAhead) {
				this.charge(pace, budget, startedAt, this.now());
			}
		} finally {
			pace.waitingSince.splice(pace.waitingSince.indexOf(startedAt), 1);
		}
	}

	/** Waits for the requests ahead in the queue: see `waitInQueue`. */
	private queued(
		pace: IPace,
		previous: Promise<void>,
		budget: HubstaffWaitBudget,
		othersAhead: boolean,
		startedAt: number
	): Promise<void> {
		return new Promise<void>((resolve, reject) => {
			let settled = false;
			let timer: ReturnType<typeof setTimeout> | undefined;
			let stopListening: () => void = () => undefined;
			const settle = (end: () => void) => {
				if (settled) {
					return;
				}
				settled = true;
				clearTimeout(timer);
				stopListening();
				end();
			};
			const outOfTime = () =>
				settle(() =>
					reject(
						new HubstaffRateLimitedException(
							new Date(Math.max(pace.nextAt, this.now() + HUBSTAFF_DEFAULT_SPACING_MS))
						)
					)
				);
			// The budget says when nothing is left of it: a request does not check again and again, however little
			// is left while the requests ahead take their time. A turn come meanwhile still goes first. Behind another
			// budget's requests, the time its own requests ahead already paid for is still waited out.
			stopListening = budget.onExhausted(() => {
				clearTimeout(timer);
				const paidUntil = othersAhead
					? startedAt + coveredMs(pace.charged.get(budget) ?? [], startedAt, Infinity)
					: 0;
				timer = setTimeout(outOfTime, Math.max(0, paidUntil - this.now()));
				(timer as { unref?: () => void }).unref?.();
			});
			// Behind another budget's requests, the wait is this budget's own: at most what is left of it. Behind its
			// own run only, the time is the run's to spend: it waits on while the budget lasts.
			if (othersAhead && !settled) {
				clearTimeout(timer);
				// The time its own requests ahead already paid for is waited out as well, then what is left
				const paid = coveredMs(pace.charged.get(budget) ?? [], startedAt, Infinity);
				timer = setTimeout(outOfTime, paid + budget.remainingMs);
				(timer as { unref?: () => void }).unref?.();
			}
			previous.then(
				() => settle(resolve),
				(error: unknown) => settle(() => reject(error))
			);
		});
	}

	/**
	 * Takes from `budget` the part of a wait from `from` to `to` that it was not charged for on this connection yet:
	 * the waits of one run's requests overlap (a request queued behind a gap another one waits for), and the time is
	 * taken once. With `until`, a wait that does not fit what is left is refused; without, it takes at most what is
	 * left.
	 *
	 * @throws HubstaffRateLimitedException with `until`, when the wait does not fit.
	 */
	private charge(pace: IPace, budget: HubstaffWaitBudget, from: number, to: number, until?: Date): void {
		if (to <= from) {
			return;
		}
		const charged = pace.charged.get(budget) ?? [];
		const ms = to - from - coveredMs(charged, from, to);
		budget.spend(until ? ms : Math.min(ms, budget.remainingMs), until);
		// No wait reaches back before the oldest request still queued, nor before now
		const reach = Math.min(this.now(), ...pace.waitingSince);
		pace.charged.set(
			budget,
			withCharged(
				charged.filter(([, end]) => end > reach),
				from,
				to
			)
		);
		pace.chargedTo = Math.max(pace.chargedTo, to);
	}

	/**
	 * Takes a wait of `ms` from now, outside the connection's queue (a request's wait before it is tried again), from
	 * `budget`: the part of it the budget was charged for on this connection already, by the gaps and the queue of its
	 * other requests, is not taken again, and those later take none of it.
	 *
	 * @throws HubstaffRateLimitedException when the wait does not fit what is left of the budget.
	 */
	spendWait(key: string, budget: HubstaffWaitBudget, ms: number): void {
		const now = this.now();
		this.charge(this.pace(key), budget, now, now + ms, new Date(now + ms));
	}

	/**
	 * Holds every request of the connection until `untilMs`, as a "too many requests" answer asks.
	 *
	 * @param key The connection.
	 * @param untilMs When requests may leave again.
	 */
	holdUntil(key: string, untilMs: number): void {
		const pace = this.pace(key);
		pace.nextAt = Math.max(pace.nextAt, untilMs);
	}

	/** How many connections are remembered. */
	get size(): number {
		return this.paces.size;
	}

	private pace(key: string): IPace {
		let pace = this.paces.get(key);
		if (pace) {
			// Most recently used last, so the first entry is the one to forget.
			this.paces.delete(key);
			this.paces.set(key, pace);
			return pace;
		}
		pace = {
			nextAt: 0,
			spacingMs: HUBSTAFF_DEFAULT_SPACING_MS,
			queue: Promise.resolve(),
			pending: 0,
			pendingByBudget: new Map(),
			charged: new WeakMap(),
			chargedTo: 0,
			waitingSince: []
		};
		this.paces.set(key, pace);
		this.forgetIdle(key);
		return pace;
	}

	/**
	 * Forgets the least recently used connections past {@link HUBSTAFF_PACER_MAX_ENTRIES}, only those with no request
	 * running or queued, no gap or pause still to keep and no wait charged beyond now (a request waiting to be tried
	 * again): a busy connection is never forgotten, nor a wait charged twice.
	 *
	 * @param keep The connection just added.
	 */
	private forgetIdle(keep: string): void {
		if (this.paces.size <= HUBSTAFF_PACER_MAX_ENTRIES) {
			return;
		}
		const now = this.now();
		for (const [key, pace] of this.paces) {
			if (this.paces.size <= HUBSTAFF_PACER_MAX_ENTRIES) {
				return;
			}
			if (key !== keep && pace.pending === 0 && pace.nextAt <= now && pace.chargedTo <= now) {
				this.paces.delete(key);
			}
		}
	}
}

import { HubstaffErrorCode } from '@gauzy/contracts';
import {
	HUBSTAFF_DEFAULT_SPACING_MS,
	HUBSTAFF_MIN_SPACING_MS,
	HUBSTAFF_PACER_MAX_ENTRIES,
	HubstaffRateLimitedException,
	HubstaffRequestPacer,
	HubstaffWaitBudget,
	readHeader,
	retryAfterMs,
	spacingFrom
} from './hubstaff-request-pacer';

/** A clock the test moves, and a sleep that moves it. */
function clock(start = 1_000_000) {
	let now = start;
	const slept: number[] = [];
	return {
		now: () => now,
		sleep: async (ms: number) => {
			slept.push(ms);
			now += ms;
		},
		advance: (ms: number) => {
			now += ms;
		},
		slept
	};
}

/** A clock the test moves, whose first sleep lasts until the test ends it with `wake`. */
function heldClock() {
	const time = clock();
	let wake: () => void = () => undefined;
	const held = new Promise<void>((resolve) => (wake = resolve));
	let first = true;
	return {
		...time,
		sleep: async (ms: number) => {
			if (!first) {
				return time.sleep(ms);
			}
			first = false;
			time.slept.push(ms);
			await held;
			time.advance(ms);
		},
		wake: () => wake()
	};
}

describe('Hubstaff request pacing', () => {
	describe('spacingFrom', () => {
		it('shares the time until the reset out over the requests left', () => {
			expect(spacingFrom({ 'RateLimit-Remaining': '10', 'RateLimit-Reset': '60' })).toBe(6_000);
		});

		it('reads the headers whatever their case and prefix', () => {
			expect(spacingFrom({ 'x-ratelimit-remaining': '30', 'X-RATELIMIT-RESET': '60' })).toBe(2_000);
		});

		it('never spaces two requests by less than one second', () => {
			expect(spacingFrom({ 'ratelimit-remaining': '1000', 'ratelimit-reset': '10' })).toBe(HUBSTAFF_MIN_SPACING_MS);
		});

		it('waits until the reset when no request is left', () => {
			expect(spacingFrom({ 'ratelimit-remaining': '0', 'ratelimit-reset': '42' })).toBe(42_000);
		});

		it('reads a reset given as an epoch time', () => {
			const now = 1_700_000_000_000;
			expect(spacingFrom({ 'ratelimit-remaining': '5', 'ratelimit-reset': String(now / 1000 + 50) }, now)).toBe(10_000);
		});

		it('spaces by four seconds while Hubstaff states nothing', () => {
			expect(spacingFrom({})).toBe(HUBSTAFF_DEFAULT_SPACING_MS);
			expect(spacingFrom(undefined)).toBe(HUBSTAFF_DEFAULT_SPACING_MS);
		});
	});

	describe('retryAfterMs', () => {
		it('reads Retry-After in seconds', () => {
			expect(retryAfterMs({ 'Retry-After': '40' })).toBe(40_000);
		});

		it('reads Retry-After as a date', () => {
			const now = Date.parse('2026-12-20T10:00:00Z');
			expect(retryAfterMs({ 'retry-after': 'Sun, 20 Dec 2026 10:00:30 GMT' }, now)).toBe(30_000);
		});

		it('falls back to the limit’s reset, and to nothing', () => {
			expect(retryAfterMs({ 'ratelimit-reset': '12' })).toBe(12_000);
			expect(retryAfterMs({})).toBeUndefined();
		});

		it('reads an AxiosHeaders-like object', () => {
			expect(readHeader({ toJSON: () => ({ 'Retry-After': '3' }) }, 'retry-after')).toBe('3');
		});
	});

	describe('HubstaffWaitBudget', () => {
		it('refuses a wait past what is left with 429 and the rate-limited code', () => {
			const budget = new HubstaffWaitBudget(10_000);
			budget.spend(8_000);
			const until = new Date('2026-12-20T10:42:00Z');

			let thrown: unknown;
			try {
				budget.spend(5_000, until);
			} catch (error) {
				thrown = error;
			}

			expect(thrown).toBeInstanceOf(HubstaffRateLimitedException);
			expect((thrown as HubstaffRateLimitedException).getStatus()).toBe(429);
			expect((thrown as HubstaffRateLimitedException).getResponse()).toMatchObject({
				code: HubstaffErrorCode.RATE_LIMITED,
				retryAt: until.toISOString()
			});
			expect(budget.waitedMs).toBe(8_000);
		});

		it('gives a sync two hours and a page twenty seconds', () => {
			expect(HubstaffWaitBudget.forSync().limitMs).toBe(2 * 60 * 60_000);
			expect(HubstaffWaitBudget.forPage().limitMs).toBe(20_000);
		});
	});

	describe('HubstaffRequestPacer', () => {
		const answer = (headers: object = {}) => async () => ({ result: 'ok', headers });

		it('spaces the requests of one connection by what Hubstaff said', async () => {
			const time = clock();
			const pacer = new HubstaffRequestPacer(time.sleep, time.now);
			const budget = HubstaffWaitBudget.forSync();

			await pacer.inTurn('t:a', budget, answer({ 'ratelimit-remaining': '10', 'ratelimit-reset': '30' }));
			await pacer.inTurn('t:a', budget, answer({ 'ratelimit-remaining': '10', 'ratelimit-reset': '30' }));

			expect(time.slept).toEqual([3_000]);
			expect(budget.waitedMs).toBe(3_000);
		});

		it('never holds one connection’s request for another connection’s pace', async () => {
			const time = clock();
			const pacer = new HubstaffRequestPacer(time.sleep, time.now);
			const budget = HubstaffWaitBudget.forSync();

			await pacer.inTurn('t:a', budget, answer({ 'ratelimit-remaining': '0', 'ratelimit-reset': '600' }));
			await pacer.inTurn('t:b', budget, answer());
			await pacer.inTurn('u:a', budget, answer());

			expect(time.slept).toEqual([]);
		});

		it('sends the requests of one connection one at a time', async () => {
			const time = clock();
			const pacer = new HubstaffRequestPacer(time.sleep, time.now);
			const budget = HubstaffWaitBudget.forSync();
			const order: string[] = [];
			let release: () => void = () => undefined;

			const first = pacer.inTurn('t:a', budget, async () => {
				order.push('first starts');
				await new Promise<void>((resolve) => (release = resolve));
				order.push('first ends');
				return { result: 1, headers: { 'ratelimit-remaining': '100', 'ratelimit-reset': '1' } };
			});
			const second = pacer.inTurn('t:a', budget, async () => {
				order.push('second starts');
				return { result: 2 };
			});
			await new Promise((resolve) => setImmediate(resolve));
			release();

			await expect(Promise.all([first, second])).resolves.toEqual([1, 2]);
			expect(order).toEqual(['first starts', 'first ends', 'second starts']);
		});

		it('holds every request of a connection until a "too many requests" pause ends', async () => {
			const time = clock();
			const pacer = new HubstaffRequestPacer(time.sleep, time.now);
			const budget = HubstaffWaitBudget.forSync();

			pacer.holdUntil('t:a', time.now() + 40_000);
			await pacer.inTurn('t:a', budget, answer());

			expect(time.slept).toEqual([40_000]);
		});

		it('ends a wait that does not fit the budget with 429', async () => {
			const time = clock();
			const pacer = new HubstaffRequestPacer(time.sleep, time.now);
			pacer.holdUntil('t:a', time.now() + 60_000);

			await expect(pacer.inTurn('t:a', HubstaffWaitBudget.forPage(), answer())).rejects.toBeInstanceOf(
				HubstaffRateLimitedException
			);
			expect(time.slept).toEqual([]);
		});

		it('remembers a bounded number of connections', async () => {
			const time = clock();
			const pacer = new HubstaffRequestPacer(time.sleep, time.now);
			const budget = HubstaffWaitBudget.forSync();

			for (let index = 0; index < HUBSTAFF_PACER_MAX_ENTRIES + 25; index++) {
				pacer.holdUntil(`t:${index}`, 0);
			}
			await pacer.inTurn('t:last', budget, answer());

			expect(pacer.size).toBe(HUBSTAFF_PACER_MAX_ENTRIES);
		});

		it('ends a request queued behind others with 429 once its budget is spent waiting, and keeps the queue in order', async () => {
			const time = clock();
			const pacer = new HubstaffRequestPacer(time.sleep, time.now);
			const order: string[] = [];
			let release: () => void = () => undefined;

			const sync = pacer.inTurn('t:a', HubstaffWaitBudget.forSync(), async () => {
				order.push('sync starts');
				await new Promise<void>((resolve) => (release = resolve));
				order.push('sync ends');
				return { result: 'sync' };
			});
			const picker = pacer.inTurn('t:a', new HubstaffWaitBudget(30), async () => {
				order.push('picker starts');
				return { result: 'picker' };
			});
			const next = pacer.inTurn('t:a', HubstaffWaitBudget.forSync(), async () => {
				order.push('next starts');
				return { result: 'next' };
			});

			await expect(picker).rejects.toBeInstanceOf(HubstaffRateLimitedException);
			await new Promise((resolve) => setImmediate(resolve));
			expect(order).toEqual(['sync starts']);

			release();
			await expect(Promise.all([sync, next])).resolves.toEqual(['sync', 'next']);
			expect(order).toEqual(['sync starts', 'sync ends', 'next starts']);
		});

		it('takes the waits of one run’s requests queued together from its budget once', async () => {
			const time = clock();
			const pacer = new HubstaffRequestPacer(time.sleep, time.now);
			const budget = HubstaffWaitBudget.forSync();

			await Promise.all([1, 2, 3, 4].map((n) => pacer.inTurn('t:a', budget, async () => ({ result: n }))));

			// Three gaps of four seconds, each taken by the request that waited for it, and nothing for the
			// queue in front of them, which is those same gaps.
			expect(time.slept).toEqual([HUBSTAFF_DEFAULT_SPACING_MS, HUBSTAFF_DEFAULT_SPACING_MS, HUBSTAFF_DEFAULT_SPACING_MS]);
			expect(budget.waitedMs).toBe(3 * HUBSTAFF_DEFAULT_SPACING_MS);
		});

		it('takes the waits of a run’s requests queued behind a page’s request from its budget once', async () => {
			const time = clock();
			const pacer = new HubstaffRequestPacer(time.sleep, time.now);
			const budget = HubstaffWaitBudget.forSync();
			let release: () => void = () => undefined;

			const page = pacer.inTurn('t:a', HubstaffWaitBudget.forPage(), async () => {
				await new Promise<void>((resolve) => (release = resolve));
				return { result: 'page' };
			});
			const run = [1, 2, 3, 4].map((n) => pacer.inTurn('t:a', budget, async () => ({ result: n })));
			// The page's request takes two seconds
			await new Promise((resolve) => setImmediate(resolve));
			time.advance(2_000);
			release();

			await expect(Promise.all([page, ...run])).resolves.toEqual(['page', 1, 2, 3, 4]);
			// The two seconds behind the page, then Hubstaff's four gaps: nothing taken twice
			expect(time.slept).toEqual([
				HUBSTAFF_DEFAULT_SPACING_MS,
				HUBSTAFF_DEFAULT_SPACING_MS,
				HUBSTAFF_DEFAULT_SPACING_MS,
				HUBSTAFF_DEFAULT_SPACING_MS
			]);
			expect(budget.waitedMs).toBe(2_000 + 4 * HUBSTAFF_DEFAULT_SPACING_MS);
		});

		it('takes a gap once from a run whose request queued behind another caller after taking it', async () => {
			const time = heldClock();
			const pacer = new HubstaffRequestPacer(time.sleep, time.now);
			const run = HubstaffWaitBudget.forSync();
			pacer.holdUntil('t:a', time.now() + 900_000);

			const first = pacer.inTurn('t:a', run, async () => ({ result: 'first' }));
			// The first request has taken its 900 seconds and waits them out
			await new Promise((resolve) => setImmediate(resolve));
			const other = pacer.inTurn('t:a', HubstaffWaitBudget.forSync(), async () => ({ result: 'other' }));
			const second = pacer.inTurn('t:a', run, async () => ({ result: 'second' }));
			await new Promise((resolve) => setImmediate(resolve));
			time.wake();

			await expect(Promise.all([first, other, second])).resolves.toEqual(['first', 'other', 'second']);
			// The 900 seconds once, then the other caller's gap the second waited behind, then its own gap
			expect(run.waitedMs).toBe(900_000 + 2 * HUBSTAFF_DEFAULT_SPACING_MS);
		});

		it('keeps a run’s request queued behind another caller while a gap its run paid for lasts', async () => {
			const time = heldClock();
			const pacer = new HubstaffRequestPacer(time.sleep, time.now);
			// Fifty milliseconds are left once the first request took its five-second gap
			const run = new HubstaffWaitBudget(5_050);
			pacer.holdUntil('t:a', time.now() + 5_000);

			const first = pacer.inTurn('t:a', run, async () => ({ result: 'first' }));
			await new Promise((resolve) => setImmediate(resolve));
			const other = pacer.inTurn('t:a', HubstaffWaitBudget.forSync(), async () => ({ result: 'other' }));
			const second = pacer.inTurn('t:a', run, async () => ({ result: 'second' }));
			let ended = false;
			second.catch(() => undefined).finally(() => (ended = true));

			// Longer than what is left, within the gap the run paid for: still queued
			await new Promise((resolve) => setTimeout(resolve, 200));
			expect(ended).toBe(false);
			time.wake();

			await expect(Promise.all([first, other])).resolves.toEqual(['first', 'other']);
			// Then the gaps behind the other caller do not fit what is left
			await expect(second).rejects.toBeInstanceOf(HubstaffRateLimitedException);
		});

		it('keeps a request queued behind another caller for a gap its run paid for, its budget spent', async () => {
			const time = heldClock();
			const pacer = new HubstaffRequestPacer(time.sleep, time.now);
			// The first request takes a gap of 300 ms; fifty are left of the budget
			const run = new HubstaffWaitBudget(350);
			pacer.holdUntil('t:a', time.now() + 300);

			const first = pacer.inTurn('t:a', run, async () => ({ result: 'first' }));
			await new Promise((resolve) => setImmediate(resolve));
			const other = pacer.inTurn('t:a', HubstaffWaitBudget.forSync(), async () => ({ result: 'other' }));
			const second = pacer.inTurn('t:a', run, async () => ({ result: 'second' }));
			let ended = false;
			second.catch(() => undefined).finally(() => (ended = true));
			// Another request of the run spends what is left of its budget
			run.spend(50);

			// Within the gap the run paid for: still queued
			await new Promise((resolve) => setTimeout(resolve, 150));
			expect(ended).toBe(false);
			// Refused once that gap ends, while the requests ahead still hold the connection
			await new Promise((resolve) => setTimeout(resolve, 400));
			expect(ended).toBe(true);
			await expect(second).rejects.toBeInstanceOf(HubstaffRateLimitedException);

			time.wake();
			await expect(Promise.all([first, other])).resolves.toEqual(['first', 'other']);
		});

		it('takes a retry’s wait once from a run whose request waits behind another caller meanwhile', async () => {
			const time = clock();
			const pacer = new HubstaffRequestPacer(time.sleep, time.now);
			const run = HubstaffWaitBudget.forSync();
			let release: () => void = () => undefined;
			// Another caller's request holds the connection for four seconds
			const other = pacer.inTurn('t:a', HubstaffWaitBudget.forPage(), async () => {
				await new Promise<void>((resolve) => (release = resolve));
				return { result: 'other' };
			});
			const queued = pacer.inTurn('t:a', run, async () => ({ result: 'queued' }));
			await new Promise((resolve) => setImmediate(resolve));
			// Meanwhile a request of the run that failed waits two seconds before it is tried again
			pacer.spendWait('t:a', run, 2_000);
			time.advance(4_000);
			release();

			await expect(Promise.all([other, queued])).resolves.toEqual(['other', 'queued']);
			// The four seconds in the queue, the retry's two among them, then the gap after the other request
			expect(run.waitedMs).toBe(4_000 + HUBSTAFF_DEFAULT_SPACING_MS);
		});

		it('charges a queue wait that a retry’s wait charged later does not cover', async () => {
			const time = clock();
			const pacer = new HubstaffRequestPacer(time.sleep, time.now);
			const run = HubstaffWaitBudget.forSync();
			let release: () => void = () => undefined;
			const other = pacer.inTurn('t:a', HubstaffWaitBudget.forPage(), async () => {
				await new Promise<void>((resolve) => (release = resolve));
				return { result: 'other' };
			});
			const queued = pacer.inTurn('t:a', run, async () => ({ result: 'queued' }));
			await new Promise((resolve) => setImmediate(resolve));
			// One second into the queue wait, a request of the run waits five seconds before it is tried again
			time.advance(1_000);
			pacer.spendWait('t:a', run, 5_000);
			time.advance(2_000);
			release();

			await expect(Promise.all([other, queued])).resolves.toEqual(['other', 'queued']);
			// The run waited from the start of the queue wait to the end of the gap after the other request, once
			expect(run.waitedMs).toBe(3_000 + HUBSTAFF_DEFAULT_SPACING_MS);
		});

		it('remembers a connection while a retry’s wait charged on it lasts, so it is not charged again', () => {
			const time = clock();
			const pacer = new HubstaffRequestPacer(time.sleep, time.now);
			const run = HubstaffWaitBudget.forSync();
			pacer.spendWait('t:a', run, 10_000);
			for (let index = 0; index < HUBSTAFF_PACER_MAX_ENTRIES + 5; index++) {
				pacer.holdUntil(`t:other-${index}`, 0);
			}

			pacer.spendWait('t:a', run, 10_000);

			expect(run.waitedMs).toBe(10_000);
			expect(pacer.size).toBe(HUBSTAFF_PACER_MAX_ENTRIES);
		});

		it('refuses a gap that does not fit what is left, however the clock moves while it is worked out', async () => {
			let now = 1_000_000;
			// Each reading of the clock is a millisecond later than the one before
			const pacer = new HubstaffRequestPacer(
				jest.fn(async () => undefined),
				() => now++
			);
			pacer.holdUntil('t:a', 1_020_000);
			const request = jest.fn(async () => ({ result: 'sent' }));

			await expect(pacer.inTurn('t:a', new HubstaffWaitBudget(19_998), request)).rejects.toBeInstanceOf(
				HubstaffRateLimitedException
			);
			expect(request).not.toHaveBeenCalled();
		});

		it('refuses a retry’s wait that does not fit what is left of the budget', () => {
			const time = clock();
			const pacer = new HubstaffRequestPacer(time.sleep, time.now);

			expect(() => pacer.spendWait('t:a', new HubstaffWaitBudget(1_000), 2_000)).toThrow(
				HubstaffRateLimitedException
			);
		});

		it('keeps a request queued behind its own run waiting while the run’s budget has time left', async () => {
			const time = clock();
			const pacer = new HubstaffRequestPacer(time.sleep, time.now);
			// Enough for the one-second gap after the first request, not for the time the second spends queued
			const budget = new HubstaffWaitBudget(HUBSTAFF_MIN_SPACING_MS + 20);
			let release: () => void = () => undefined;

			const first = pacer.inTurn('t:a', budget, async () => {
				await new Promise<void>((resolve) => (release = resolve));
				return { result: 'first', headers: { 'ratelimit-remaining': '100', 'ratelimit-reset': '1' } };
			});
			const second = pacer.inTurn('t:a', budget, async () => ({ result: 'second' }));

			// Longer than the budget, in the queue only: the first request waited for nothing.
			await new Promise((resolve) => setTimeout(resolve, HUBSTAFF_MIN_SPACING_MS + 100));
			release();

			await expect(Promise.all([first, second])).resolves.toEqual(['first', 'second']);
			expect(budget.waitedMs).toBe(HUBSTAFF_MIN_SPACING_MS);
		});

		it('ends a request queued behind its own run with 429 once the run has spent its budget', async () => {
			const time = clock();
			const pacer = new HubstaffRequestPacer(time.sleep, time.now);
			const budget = new HubstaffWaitBudget(30);
			let release: () => void = () => undefined;

			const first = pacer.inTurn('t:a', budget, async () => {
				await new Promise<void>((resolve) => (release = resolve));
				return { result: 'first' };
			});
			const second = pacer.inTurn('t:a', budget, async () => ({ result: 'second' }));
			budget.spend(30);

			await expect(second).rejects.toBeInstanceOf(HubstaffRateLimitedException);
			release();
			await expect(first).resolves.toBe('first');
		});

		it('keeps a request with milliseconds left queued behind its own run, checking nothing again', async () => {
			const time = clock();
			const pacer = new HubstaffRequestPacer(time.sleep, time.now);
			const budget = new HubstaffWaitBudget(5);
			let release: () => void = () => undefined;

			const first = pacer.inTurn('t:a', budget, async () => {
				await new Promise<void>((resolve) => (release = resolve));
				return { result: 'first' };
			});
			const timers = jest.spyOn(global, 'setTimeout');
			const second = pacer.inTurn('t:a', budget, async () => ({ result: 'second' }));
			second.catch(() => undefined);

			// Forty times what is left of the budget, while the first request takes its time
			await new Promise((resolve) => setTimeout(resolve, 200));
			const started = timers.mock.calls.length;
			timers.mockRestore();
			release();

			// The test's own timer only: the queued request started none
			expect(started).toBe(1);
			await expect(first).resolves.toBe('first');
			// Then it needs Hubstaff's gap after the first, which the budget does not hold
			await expect(second).rejects.toBeInstanceOf(HubstaffRateLimitedException);
		});

		it("tells a budget's listeners once nothing is left of it, and a late one at once", () => {
			const budget = new HubstaffWaitBudget(10);
			const early = jest.fn();
			const stopped = jest.fn();
			budget.onExhausted(early);
			budget.onExhausted(stopped)();

			budget.spend(4);
			expect(early).not.toHaveBeenCalled();
			budget.spend(6);
			expect(early).toHaveBeenCalledTimes(1);
			expect(stopped).not.toHaveBeenCalled();

			const late = jest.fn();
			budget.onExhausted(late);
			expect(late).toHaveBeenCalledTimes(1);
		});

		it('holds the requests queued behind a "too many requests" answer for its pause', async () => {
			const time = clock();
			const pacer = new HubstaffRequestPacer(time.sleep, time.now);
			const budget = HubstaffWaitBudget.forSync();
			const refused = new Error('429');

			const first = pacer.inTurn('t:a', budget, async () => {
				pacer.holdUntil('t:a', time.now() + 40_000);
				throw refused;
			});
			const second = pacer.inTurn('t:a', budget, answer());

			await expect(first).rejects.toBe(refused);
			await expect(second).resolves.toBe('ok');
			expect(time.slept).toEqual([40_000]);
		});

		it('checks a pause set while a request slept before it leaves', async () => {
			const time = clock();
			const slept: number[] = [];
			let pacer: HubstaffRequestPacer;
			const sleep = async (ms: number) => {
				slept.push(ms);
				time.advance(ms);
				if (slept.length === 1) {
					pacer.holdUntil('t:a', time.now() + 10_000);
				}
			};
			pacer = new HubstaffRequestPacer(sleep, time.now);
			pacer.holdUntil('t:a', time.now() + 2_000);

			await pacer.inTurn('t:a', HubstaffWaitBudget.forSync(), answer());

			expect(slept).toEqual([2_000, 10_000]);
		});

		it('never forgets a connection with a request running', async () => {
			const time = clock();
			const pacer = new HubstaffRequestPacer(time.sleep, time.now);
			const order: string[] = [];
			let release: () => void = () => undefined;

			const first = pacer.inTurn('t:busy', HubstaffWaitBudget.forSync(), async () => {
				await new Promise<void>((resolve) => (release = resolve));
				order.push('first ends');
				return { result: 1 };
			});
			for (let index = 0; index < HUBSTAFF_PACER_MAX_ENTRIES + 5; index++) {
				pacer.holdUntil(`t:${index}`, 0);
			}
			const second = pacer.inTurn('t:busy', HubstaffWaitBudget.forSync(), async () => {
				order.push('second starts');
				return { result: 2 };
			});
			await new Promise((resolve) => setImmediate(resolve));
			release();

			await expect(Promise.all([first, second])).resolves.toEqual([1, 2]);
			expect(order).toEqual(['first ends', 'second starts']);
			expect(pacer.size).toBe(HUBSTAFF_PACER_MAX_ENTRIES);
		});
	});
});

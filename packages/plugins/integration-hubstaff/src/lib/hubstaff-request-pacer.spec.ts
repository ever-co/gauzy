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
	});
});

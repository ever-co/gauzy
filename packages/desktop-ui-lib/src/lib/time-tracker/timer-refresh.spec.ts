import {
	FOCUS_REFRESH_INTERVAL,
	isOverWeeklyLimit,
	readTimerSettings,
	readWithin,
	RUNNING_REFRESH_INTERVAL,
	SettingsReads,
	START_READ_LIMIT,
	TimerRefresh,
	weeklyLimitOf
} from './timer-refresh';

describe('TimerRefresh', () => {
	let now: number;
	let readSettings: jest.Mock<Promise<void>, []>;
	let refresh: TimerRefresh;

	beforeEach(() => {
		jest.useFakeTimers();
		now = 1_000_000;
		readSettings = jest.fn(() => Promise.resolve());
		refresh = new TimerRefresh(readSettings, () => now);
	});

	afterEach(() => {
		refresh.stopped();
		jest.useRealTimers();
	});

	it('reads the settings when the window gains focus, at most once a minute', () => {
		refresh.focused();
		expect(readSettings).toHaveBeenCalledTimes(1);

		now += FOCUS_REFRESH_INTERVAL - 1;
		refresh.focused();
		expect(readSettings).toHaveBeenCalledTimes(1);

		now += 1;
		refresh.focused();
		expect(readSettings).toHaveBeenCalledTimes(2);
	});

	it('reads the settings every 5 minutes while the timer runs, and no more once it stops', () => {
		refresh.started();
		jest.advanceTimersByTime(RUNNING_REFRESH_INTERVAL - 1);
		expect(readSettings).not.toHaveBeenCalled();

		jest.advanceTimersByTime(1);
		expect(readSettings).toHaveBeenCalledTimes(1);
		jest.advanceTimersByTime(RUNNING_REFRESH_INTERVAL);
		expect(readSettings).toHaveBeenCalledTimes(2);

		refresh.stopped();
		jest.advanceTimersByTime(3 * RUNNING_REFRESH_INTERVAL);
		expect(readSettings).toHaveBeenCalledTimes(2);
	});

	it('keeps one schedule when the timer is started again without a stop', () => {
		refresh.started();
		refresh.started();
		jest.advanceTimersByTime(RUNNING_REFRESH_INTERVAL);
		expect(readSettings).toHaveBeenCalledTimes(1);
	});

	it('goes on reading after a read that failed, offline for one', async () => {
		readSettings.mockRejectedValueOnce(new Error('offline'));
		refresh.started();
		jest.advanceTimersByTime(RUNNING_REFRESH_INTERVAL);
		await Promise.resolve();
		jest.advanceTimersByTime(RUNNING_REFRESH_INTERVAL);
		expect(readSettings).toHaveBeenCalledTimes(2);
	});
});

describe('readWithin', () => {
	beforeEach(() => jest.useFakeTimers());
	afterEach(() => jest.useRealTimers());

	it('waits for a read that answers in time', async () => {
		let answered = false;
		const read = new Promise<void>((resolve) => setTimeout(resolve, START_READ_LIMIT - 1)).then(() => {
			answered = true;
		});
		const waited = readWithin(read);
		await jest.advanceTimersByTimeAsync(START_READ_LIMIT - 1);
		await waited;
		expect(answered).toBe(true);
	});

	it('stops waiting for a slow read once the limit is past, and for a failed one at once', async () => {
		let waited = false;
		void readWithin(new Promise<void>(() => undefined)).then(() => (waited = true));
		await jest.advanceTimersByTimeAsync(START_READ_LIMIT - 1);
		expect(waited).toBe(false);
		await jest.advanceTimersByTimeAsync(1);
		expect(waited).toBe(true);

		await expect(readWithin(Promise.reject(new Error('offline')))).resolves.toBeUndefined();
	});
});

describe('TimerRefresh with a read that throws before it returns its promise', () => {
	it('takes it for a failed read, which leaves the timer as it was', () => {
		const refresh = new TimerRefresh(() => {
			throw new Error('No connection');
		});

		expect(() => refresh.focused()).not.toThrow();
	});
});

describe('SettingsReads', () => {
	let organizationId: string;
	let reads: SettingsReads;

	beforeEach(() => {
		organizationId = 'organization-1';
		reads = new SettingsReads();
	});

	it('applies reads that end in the order they started', () => {
		const first = reads.begin(() => organizationId);
		const second = reads.begin(() => organizationId);

		expect(first()).toBe(true);
		expect(second()).toBe(true);
	});

	it('applies nothing from a read that ends after a later one applied', () => {
		const slow = reads.begin(() => organizationId);
		const later = reads.begin(() => organizationId);

		expect(later()).toBe(true);
		expect(slow()).toBe(false);
	});

	it('still applies a read when a later one failed, since that one applied nothing', () => {
		const first = reads.begin(() => organizationId);
		reads.begin(() => organizationId);

		expect(first()).toBe(true);
	});

	it('applies nothing from a read made for the organization the user switched from', () => {
		const read = reads.begin(() => organizationId);
		organizationId = 'organization-2';

		expect(read()).toBe(false);
		expect(reads.begin(() => organizationId)()).toBe(true);
	});

	it('says which organization the settings applied last were read for', () => {
		expect(reads.appliedFor('organization-1')).toBe(false);

		const refused = reads.begin(() => organizationId);
		reads.begin(() => organizationId)();
		refused();
		expect(reads.appliedFor('organization-1')).toBe(true);

		// A read that applied nothing changes nothing
		organizationId = 'organization-2';
		reads.begin(() => 'organization-2');
		expect(reads.appliedFor('organization-1')).toBe(true);
		expect(reads.appliedFor('organization-2')).toBe(false);

		reads.begin(() => organizationId)();
		expect(reads.appliedFor('organization-2')).toBe(true);
		expect(reads.appliedFor('organization-1')).toBe(false);
	});
});

describe('readTimerSettings', () => {
	const fromServer = { id: 'user', from: 'server' };
	const stored = { id: 'user', from: 'store' };
	const failing = () => Promise.reject(new Error('Bad gateway'));

	it("gives the server's answer", async () => {
		await expect(
			readTimerSettings(
				() => Promise.resolve(fromServer),
				() => stored,
				{ keepApplied: () => true, offline: false }
			)
		).resolves.toBe(fromServer);
	});

	it.each([
		['fails', failing, false],
		['finds the timer offline', () => Promise.resolve(fromServer), true]
	])('gives nothing for a read that %s, when the settings applied are kept', async (_, read, offline) => {
		const failed = jest.fn();
		const keepApplied = () => true;

		await expect(readTimerSettings(read, () => stored, { keepApplied, offline, failed })).resolves.toBeNull();
		expect(failed).toHaveBeenCalledTimes(offline ? 0 : 1);
	});

	it('asks whether to keep the settings applied when the read fails, not when it starts', async () => {
		let keep = false;
		let fail: (error: Error) => void = () => undefined;
		const read = readTimerSettings(
			() => new Promise<typeof fromServer>((_, reject) => (fail = reject)),
			() => stored,
			{ keepApplied: () => keep, offline: false }
		);

		// Another read applied settings while this one waited
		keep = true;
		fail(new Error('Bad gateway'));

		await expect(read).resolves.toBeNull();
	});

	it.each([
		['fails', failing, false],
		['finds the timer offline', () => Promise.resolve(fromServer), true]
	])('gives the stored user for the first read, which may fall back, when it %s', async (_, read, offline) => {
		await expect(readTimerSettings(read, () => stored, { offline })).resolves.toBe(stored);
	});
});

describe('weeklyLimitOf', () => {
	it('gives the limit a read carries', () => {
		expect(weeklyLimitOf({ reWeeklyLimit: 40 })).toBe(40);
	});

	it.each([null, undefined, 0])('gives no limit for a read whose limit is %s', (limit) => {
		expect(weeklyLimitOf({ reWeeklyLimit: limit })).toBe(Infinity);
	});

	it('leaves the limit as it was for a read that does not carry it', () => {
		expect(weeklyLimitOf({})).toBeNull();
		expect(weeklyLimitOf(null)).toBeNull();
	});
});

describe('isOverWeeklyLimit', () => {
	it('is over only when the week worked more than the limit allows', () => {
		expect(isOverWeeklyLimit(10 * 3600 + 1, 10)).toBe(true);
		expect(isOverWeeklyLimit(10 * 3600, 10)).toBe(false);
	});

	it('is never over without a limit, so a cleared limit clears the warning', () => {
		expect(isOverWeeklyLimit(100 * 3600, Infinity)).toBe(false);
	});
});

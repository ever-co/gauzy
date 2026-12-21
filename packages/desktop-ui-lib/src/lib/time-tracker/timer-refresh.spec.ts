import {
	FOCUS_REFRESH_INTERVAL,
	readWithin,
	RUNNING_REFRESH_INTERVAL,
	START_READ_LIMIT,
	TimerRefresh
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

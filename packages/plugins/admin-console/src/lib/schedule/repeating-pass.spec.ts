import { Logger } from '@nestjs/common';
import { RepeatingPass } from './repeating-pass';

describe('RepeatingPass', () => {
	let warn: jest.SpyInstance;
	let debug: jest.SpyInstance;
	let log: jest.SpyInstance;

	beforeEach(() => {
		warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
		debug = jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
		log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
	});

	afterEach(() => {
		jest.useRealTimers();
		jest.restoreAllMocks();
	});

	it('runs on every tick of its period until it is stopped', async () => {
		jest.useFakeTimers();
		const pass = jest.fn(async () => undefined);
		const repeating = new RepeatingPass('heartbeat', 30_000, pass);

		repeating.start();
		await jest.advanceTimersByTimeAsync(90_000);
		await repeating.stop();
		await jest.advanceTimersByTimeAsync(90_000);

		expect(pass).toHaveBeenCalledTimes(3);
	});

	it('runs one pass at a time, leaving out a tick that comes while one runs', async () => {
		let finish: () => void = () => undefined;
		const pass = jest.fn(
			() =>
				new Promise<void>((resolve) => {
					finish = resolve;
				})
		);
		const repeating = new RepeatingPass('run requests', 10_000, pass);

		const first = repeating.runOnce();
		const second = repeating.runOnce();
		finish();
		await Promise.all([first, second]);

		expect(pass).toHaveBeenCalledTimes(1);
		expect(second).toBe(first);
	});

	it('logs a failure once as a warning, its repeats at debug level, and the recovery, without ever rejecting', async () => {
		const pass = jest
			.fn<Promise<void>, []>()
			.mockRejectedValueOnce(new Error('no such table: admin_worker_heartbeat'))
			.mockRejectedValueOnce(new Error('no such table: admin_worker_heartbeat'))
			.mockRejectedValueOnce(new Error('connection refused'))
			.mockResolvedValue(undefined);
		const repeating = new RepeatingPass('heartbeat', 30_000, pass);

		for (let tick = 0; tick < 4; tick++) {
			await expect(repeating.runOnce()).resolves.toBeUndefined();
		}

		expect(warn).toHaveBeenCalledTimes(2);
		expect(warn.mock.calls[0][0]).toContain('no such table: admin_worker_heartbeat');
		expect(warn.mock.calls[1][0]).toContain('connection refused');
		expect(debug).toHaveBeenCalledTimes(1);
		expect(log).toHaveBeenCalledTimes(1);
	});

	it('waits for the pass in progress when it is stopped', async () => {
		let finished = false;
		const repeating = new RepeatingPass('summaries', 60_000, async () => {
			await new Promise((resolve) => setTimeout(resolve, 20));
			finished = true;
		});

		void repeating.runOnce();
		await repeating.stop();

		expect(finished).toBe(true);
	});

	it('runs no pass asked for once it is stopped, even while the stop waits for the pass in progress', async () => {
		const usageRead = new RepeatingPass('console usage', 60_000, async () => {
			await new Promise((resolve) => setTimeout(resolve, 20));
		});
		const controlsPass = jest.fn(async () => undefined);
		const controls = new RepeatingPass('job controls', 10_000, controlsPass);
		// The first reads at boot: the controls pass runs once the usage read ends.
		const firstReads = usageRead.runOnce().then(() => controls.runOnce());

		await Promise.all([usageRead.stop(), controls.stop()]);
		await firstReads;
		controls.start();
		await controls.runOnce();

		expect(controlsPass).not.toHaveBeenCalled();
	});
});

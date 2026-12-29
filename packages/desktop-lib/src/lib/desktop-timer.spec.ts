/**
 * How `TimerHandler` routes its queue jobs, and the timer writes the asynchronous sync must not change.
 *
 * - `appSetting.asyncTimerDataSync` is off by default: jobs keep going through the in-memory `embedded-queue`
 *   exactly as before, and no queue file is created.
 * - When it is on, jobs go through the persistent queue (a real SQLite file in a temporary user data folder). A job
 *   that cannot be stored, or a queue that cannot be opened, falls back to the in-memory queue rather than be lost —
 *   after the stored jobs ahead of it, so it cannot overtake them.
 * - Turning the setting back off keeps running whatever the asynchronous session left behind, ahead of new jobs,
 *   until none is left; only then does the session move to the in-memory queue.
 * - A time slot is built only once the activity saved before it has been written, so it lands in the right slot.
 * - A stored job never marks a timer unsynced: offline sync may have uploaded the timer by the time the job runs.
 * - The offline flags written when the timer starts and stops are the ones offline sync relies on: a session tracked
 *   online but marked "started offline" or "unsynced" would be pushed to the API a second time.
 *
 * Electron, the local database and the activity sources cannot run here, so they are replaced by fakes.
 */
import * as fs from 'fs';
import * as moment from 'moment';
import * as os from 'os';
import * as path from 'path';

let userData = '';
let appSetting: Record<string, any> = {};
/** What the timer window last sent with `update_timer_auth_config`. */
let auth: Record<string, unknown> = {};

jest.mock(
	'electron',
	() => ({
		app: { getPath: () => userData, getName: () => 'gauzy-test', getVersion: () => '1.0.0' },
		screen: { getPrimaryDisplay: () => ({ workAreaSize: { width: 1920, height: 1080 } }) },
		// Somebody is using the computer all the time
		powerMonitor: { getSystemIdleTime: () => 0 }
	}),
	{ virtual: true }
);

/** The in-memory queue of the default path: runs each job as soon as it is created. */
const embedded = {
	createQueue: jest.fn(),
	jobs: [] as Array<{ type: string; data: unknown }>,
	processor: null as null | ((job: { data: unknown }) => Promise<void>)
};
jest.mock(
	'embedded-queue',
	() => ({
		Queue: { createQueue: (options: unknown) => embedded.createQueue(options) },
		Event: { Complete: 'complete' }
	}),
	{ virtual: true }
);

jest.mock('./desktop-store', () => ({
	LocalStore: {
		getStore: (key: string) => {
			if (key === 'appSetting') return appSetting;
			if (key === 'auth') return auth;
			if (key === 'project') return { aw: { host: 'http://localhost:5600', isAw: true } };
			return {};
		},
		updateApplicationSetting: jest.fn(),
		beforeRequestParams: () => ({})
	}
}));

jest.mock('./desktop-active-window', () => ({
	DesktopActiveWindow: class {
		active = false;
		on = jest.fn();
		start = jest.fn();
		stop = jest.fn();
		updateActivities = jest.fn();
	}
}));

jest.mock('@gauzy/desktop-activity', () => ({
	...jest.requireActual('@gauzy/desktop-activity'),
	DesktopEventCounter: class {
		// Long enough for every time slot to reset the activity tables after reading them.
		intervalDuration = 3_600;
		keyboardPercentage = 0;
		mousePercentage = 0;
		systemPercentage = 0;
		start = jest.fn();
		stop = jest.fn();
		reset = jest.fn();
	}
}));

jest.mock('./desktop-notifier', () => ({
	__esModule: true,
	default: class {
		timerActionNotification = jest.fn();
	}
}));

/** The screen capture permission (organization and employee) and the screenshot-desktop engine of the main process. */
const screenshots = {
	allowed: true,
	getScreenshot: jest.fn(async () => [{ img: Buffer.from('img'), name: 'Screen 0', id: '1' }])
};
jest.mock('./desktop-screenshot', () => ({
	detectActiveWindow: jest.fn(),
	getScreenshot: () => screenshots.getScreenshot(),
	isScreenshotCaptureAllowed: () => screenshots.allowed
}));
jest.mock('./desktop-wakatime', () => ({ metaData: { getActivity: jest.fn(async () => []), removeActivity: jest.fn() } }));

/** Stands in for the ActivityWatch event tables: saved by queue jobs, read and reset when a time slot is built. */
const collectActivities = jest.fn();
const activityTable = {
	rows: [] as Array<{ eventId: number; timerId: number; table?: string }>,
	held: null as Promise<void> | null
};
jest.mock('./integrations', () => {
	const service = (table: string) =>
		class {
			save = jest.fn(async (events: Array<{ eventId: number; timerId: number }>) => {
				if (activityTable.held) await activityTable.held;
				activityTable.rows.push(...events.map((event) => ({ ...event, table })));
			});
			clear = jest.fn(async () => {
				activityTable.rows = activityTable.rows.filter((row) => row.table !== table);
			});
		};
	return {
		ActivityWatchEventTableList: {
			AFK: 'afk_events',
			WINDOW: 'window_events',
			CHROME: 'chrome_events',
			FIREFOX: 'firefox_events',
			EDGE: 'edge_events'
		},
		ActivityWatchWindowService: service('window_events'),
		ActivityWatchAfkService: service('afk_events'),
		ActivityWatchChromeService: service('chrome_events'),
		ActivityWatchFirefoxService: service('firefox_events'),
		ActivityWatchEdgeService: service('edge_events'),
		ActivityWatchEventManager: { collectActivities: (...args: unknown[]) => collectActivities(...args) },
		ActivityWatchService: class {
			isConnected = true;
			clearAllEvents = jest.fn(async () => {
				activityTable.rows = [];
			});
			activities = jest.fn(async (timerId: number) =>
				activityTable.rows.filter((row) => row.timerId === timerId).map(({ eventId }) => ({ eventId }))
			);
			activityPercentage = jest.fn(async () => ({ keyboardPercentage: 0, mousePercentage: 0, systemPercentage: 0 }));
		}
	};
});

type TimerWrite = Record<string, unknown>;

/** Stands in for the `timers` table. `hold(which)` keeps the matching writes waiting until `release()`. */
const fakeTimerService = () => {
	let writes: TimerWrite[] = [];
	let held: Promise<void> | null = null;
	let holds: (write: TimerWrite) => boolean = () => false;
	let release: () => void = () => undefined;
	return {
		writes,
		update: jest.fn(async (timer: { id?: number; toObject(): TimerWrite }) => {
			const write = { id: timer.id, ...timer.toObject() };
			if (held && holds(write)) await held;
			writes.push(write);
		}),
		findLastOne: jest.fn(async () => null),
		hold(which: (write: TimerWrite) => boolean = () => true) {
			holds = which;
			held = new Promise<void>((resolve) => (release = resolve));
		},
		release() {
			held = null;
			release();
		},
		/** The `synced` value timer `id` ends up with. */
		syncedOf(id: number) {
			return writes.filter((write) => write.id === id && write.synced !== undefined).at(-1)?.synced;
		}
	};
};

let timerService = fakeTimerService();
const offlineMode = { enabled: false, connectivity: jest.fn(async () => undefined) };
jest.mock('./offline', () => ({
	DesktopOfflineModeHandler: {
		get instance() {
			return offlineMode;
		}
	},
	Timer: jest.requireActual('./offline/models/timer.model').Timer,
	TimerService: jest.fn(() => timerService),
	UserService: jest.fn(() => ({ retrieve: jest.fn(async () => ({ employeeId: 'employee-1' })) }))
}));

jest.mock('@gauzy/desktop-core', () => ({ logger: { info: jest.fn() } }));

const audit = {
	timerAuditInfo: jest.fn(async (_message: string) => undefined),
	timerAuditError: jest.fn(async (_message: string) => undefined)
};
jest.mock('./audit', () => ({ AuditLogHandler: { getInstance: () => audit } }));

jest.mock('@gauzy/contracts', () => ({
	ActivityType: { APP: 'APP', URL: 'URL' },
	TimeLogSourceEnum: { DESKTOP: 'DESKTOP' },
	TimerSyncStateEnum: { PENDING: 'PENDING', SYNCED: 'SYNCED' }
}));

import TimerHandler from './desktop-timer';
import { ASYNC_TIMER_SYNC_QUEUE_FILE, AsyncTimerSyncQueue } from './queues/async-timer-sync-queue';

const knex = { name: 'knex' } as any;
const window = { webContents: { send: jest.fn() } } as any;
const duration = (id: number, ms: number) => ({ type: 'update-duration-timer', data: { id, duration: ms } });
const windowEvents = (timerId: number, ...eventIds: number[]) => ({
	type: 'window_events',
	data: eventIds.map((eventId) => ({ eventId, timerId }))
});
const afkEvents = (timerId: number, ...eventIds: number[]) => ({
	type: 'afk_events',
	data: eventIds.map((eventId) => ({ eventId, timerId }))
});
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The persistent queue a handler uses right now (null: the in-memory queue). */
const asyncQueueOf = (handler: TimerHandler): Promise<AsyncTimerSyncQueue | null> =>
	(handler as any)._asyncTimerSync ?? Promise.resolve(null);

describe('TimerHandler', () => {
	let handlers: TimerHandler[] = [];
	const newHandler = () => {
		const handler = new TimerHandler();
		handlers.push(handler);
		return handler;
	};

	/** A previous asynchronous session that died with `jobs` still stored (the first one mid-write). */
	const crashedSession = async (...jobs: Array<{ type: string; data: unknown }>) => {
		const setting = appSetting;
		const timers = timerService;
		appSetting = { asyncTimerDataSync: true };
		timerService = fakeTimerService();
		// The stored jobs never get written; whatever is written before they are stored still is.
		timerService.hold((write) => write.duration !== undefined);
		const crashed = newHandler();
		for (const job of jobs) {
			await crashed.processWithQueue('gauzy-queue', job, knex);
		}
		await (await asyncQueueOf(crashed)).close(20);
		const stuck = timerService;
		appSetting = setting;
		timerService = timers;
		return stuck;
	};

	beforeEach(() => {
		userData = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-timer-'));
		appSetting = {};
		auth = {};
		offlineMode.enabled = false;
		timerService = fakeTimerService();
		activityTable.rows = [];
		activityTable.held = null;
		embedded.jobs = [];
		embedded.processor = null;
		embedded.createQueue.mockReset().mockImplementation(async () => ({
			process: (_name: string, processor: (job: { data: unknown }) => Promise<void>) => (embedded.processor = processor),
			on: jest.fn(),
			createJob: async (job: { type: string; data: unknown }) => {
				embedded.jobs.push(job);
				await embedded.processor({ data: job.data });
			}
		}));
		audit.timerAuditInfo.mockClear();
		audit.timerAuditError.mockClear();
		window.webContents.send.mockClear();
		collectActivities.mockClear();
		jest.spyOn(console, 'log').mockImplementation(() => undefined);
		jest.spyOn(console, 'warn').mockImplementation(() => undefined);
	});

	afterEach(async () => {
		for (const handler of handlers.splice(0)) {
			clearInterval(handler.intervalTimer);
			clearInterval(handler.intervalUpdateTime);
			await (await asyncQueueOf(handler))?.close(50);
		}
		jest.useRealTimers();
		jest.restoreAllMocks();
		fs.rmSync(userData, { recursive: true, force: true });
	});

	describe('processWithQueue', () => {
		/** An asynchronous session whose first job (1000 ms) is stored and held, so that it stays pending. */
		const sessionWithHeldJob = async () => {
			appSetting = { asyncTimerDataSync: true };
			const handler = newHandler();
			timerService.hold((write) => write.duration === 1000);
			await handler.processWithQueue('gauzy-queue', duration(1, 1000), knex);
			return { handler, queue: await asyncQueueOf(handler) };
		};
		const refuseEveryStore = (queue: AsyncTimerSyncQueue) =>
			jest.spyOn(queue, 'processWithQueue').mockRejectedValue(new Error('SQLITE_FULL: database or disk is full'));
		/** Stops `Date.now` at a time the test moves forward itself. */
		const stoppedClock = () => {
			const clock = { now: Date.now() };
			jest.spyOn(Date, 'now').mockImplementation(() => clock.now);
			return clock;
		};

		it.each([
			['absent', {}],
			['false', { asyncTimerDataSync: false }]
		])('keeps the in-memory queue when the setting is %s', async (_label, setting) => {
			appSetting = setting;
			const handler = newHandler();

			await handler.processWithQueue('gauzy-queue', duration(1, 1000), knex);
			await handler.processWithQueue('gauzy-queue', duration(1, 2000), knex);

			expect(embedded.createQueue).toHaveBeenCalledTimes(1);
			expect(embedded.createQueue).toHaveBeenCalledWith({ inMemoryOnly: true });
			expect(embedded.jobs.map((job) => job.type)).toEqual(['gauzy-queue-gauzy-test', 'gauzy-queue-gauzy-test']);
			expect(timerService.writes.map((write) => write.duration)).toEqual([1000, 2000]);
			expect(await asyncQueueOf(handler)).toBeNull();
			expect(fs.readdirSync(userData)).toEqual([]);
		});

		it('still audits and swallows a failing job on the in-memory queue', async () => {
			const handler = newHandler();
			timerService.update.mockRejectedValueOnce(new Error('disk I/O error'));

			await expect(handler.processWithQueue('gauzy-queue', duration(1, 1000), knex)).resolves.toBeUndefined();

			expect(audit.timerAuditError).toHaveBeenCalledWith(
				'[ProcessQueueMessage] Failed to process queue job (type: update-duration-timer): disk I/O error'
			);
		});

		it('sends jobs through the persistent queue when the setting is on', async () => {
			appSetting = { asyncTimerDataSync: true };
			const handler = newHandler();

			await handler.processWithQueue('gauzy-queue', duration(1, 1000), knex);
			await handler.processWithQueue('gauzy-queue', { type: 'update-timer-time-slot', data: { id: 1, timeSlotId: 'slot-1' } }, knex);
			await handler.processWithQueue('gauzy-queue', duration(1, 2000), knex);
			const queue = await asyncQueueOf(handler);

			expect(queue).toBeInstanceOf(AsyncTimerSyncQueue);
			expect(await queue.drain()).toBe(true);
			expect(embedded.createQueue).not.toHaveBeenCalled();
			expect(fs.existsSync(path.join(userData, ASYNC_TIMER_SYNC_QUEUE_FILE))).toBe(true);
			expect(timerService.writes).toEqual([
				expect.objectContaining({ id: 1, duration: 1000, synced: undefined }),
				expect.objectContaining({ id: 1, timeslotId: 'slot-1' }),
				expect.objectContaining({ id: 1, duration: 2000, synced: undefined })
			]);
		});

		it('reads the setting once, so a session never mixes the two queues', async () => {
			appSetting = { asyncTimerDataSync: true };
			const handler = newHandler();
			await handler.processWithQueue('gauzy-queue', duration(1, 1000), knex);

			appSetting = { asyncTimerDataSync: false };
			await handler.processWithQueue('gauzy-queue', duration(1, 2000), knex);

			expect(await (await asyncQueueOf(handler)).drain()).toBe(true);
			expect(embedded.createQueue).not.toHaveBeenCalled();
			expect(timerService.writes.map((write) => write.duration)).toEqual([1000, 2000]);
		});

		it('falls back to the in-memory queue when the persistent queue cannot be opened', async () => {
			appSetting = { asyncTimerDataSync: true };
			const root = userData;
			userData = path.join(root, 'missing', 'folder');
			const handler = newHandler();

			try {
				await handler.processWithQueue('gauzy-queue', duration(1, 1000), knex);
			} finally {
				userData = root;
			}

			expect(audit.timerAuditError).toHaveBeenCalledWith(
				expect.stringContaining('[processWithQueue] Persistent timer queue unavailable, using the in-memory queue')
			);
			expect(embedded.jobs).toHaveLength(1);
			expect(timerService.writes.map((write) => write.duration)).toEqual([1000]);
		});

		it('runs a job it cannot store in memory, after the stored jobs ahead of it', async () => {
			const { handler, queue } = await sessionWithHeldJob();
			refuseEveryStore(queue);

			const fallback = handler.processWithQueue('gauzy-queue', duration(1, 2000), knex);
			await sleep(50);
			expect(timerService.writes).toEqual([]);
			timerService.release();
			await fallback;

			expect(audit.timerAuditError).toHaveBeenCalledWith(
				'[processWithQueue] Could not store queue job (type: update-duration-timer), processing it in memory: SQLITE_FULL: database or disk is full'
			);
			// Run right there rather than handed to the in-memory queue, so it has finished before newer work runs.
			expect(embedded.createQueue).not.toHaveBeenCalled();
			expect(timerService.writes.map((write) => write.duration)).toEqual([1000, 2000]);
		});

		it('stores a job that failed to store once when the store accepts it at its turn, behind the jobs ahead', async () => {
			const { handler, queue } = await sessionWithHeldJob();
			jest.spyOn(queue, 'processWithQueue').mockRejectedValueOnce(new Error('SQLITE_BUSY: database is locked'));

			await handler.processWithQueue('gauzy-queue', duration(1, 2000), knex);
			timerService.release();

			expect(await queue.drain()).toBe(true);
			expect(embedded.createQueue).not.toHaveBeenCalled();
			expect(timerService.writes.map((write) => write.duration)).toEqual([1000, 2000]);
		});

		it.each([
			['the store accepts it again', 'once'],
			['the store still refuses everything', 'always']
		])(
			'never lets a newer job overtake an older one that could not be stored (%s)',
			async (_label, refusal) => {
				const { handler, queue } = await sessionWithHeldJob();
				if (refusal === 'once') {
					jest.spyOn(queue, 'processWithQueue').mockRejectedValueOnce(new Error('SQLITE_BUSY: database is locked'));
				} else {
					refuseEveryStore(queue);
				}

				// The 2000 ms update is refused and waits behind the held 1000 ms one…
				const older = handler.processWithQueue('gauzy-queue', duration(1, 2000), knex);
				await sleep(20);
				// …while the timer goes on: the 3000 ms update must still land after it.
				const newer = handler.processWithQueue('gauzy-queue', duration(1, 3000), knex);
				await sleep(20);
				timerService.release();
				await Promise.all([older, newer]);
				expect(await queue.drain()).toBe(true);

				expect(timerService.writes.map((write) => write.duration)).toEqual([1000, 2000, 3000]);
			},
			20_000
		);

		it('keeps a newer job behind an older one whose store attempt is still in flight', async () => {
			appSetting = { asyncTimerDataSync: true };
			const handler = newHandler();
			await handler.processWithQueue('gauzy-queue', duration(1, 1000), knex);
			const queue = await asyncQueueOf(handler);
			expect(await queue.drain()).toBe(true);
			const store = queue.processWithQueue.bind(queue);
			// The older job's first store attempt is slow, then refused; the retry is accepted.
			jest.spyOn(queue, 'processWithQueue').mockImplementationOnce(async () => {
				await sleep(50);
				throw new Error('SQLITE_BUSY: database is locked');
			});
			jest.spyOn(queue, 'processWithQueue').mockImplementation(store);

			const older = handler.processWithQueue('gauzy-queue', duration(1, 2000), knex);
			// Submitted while the older job is still being stored: it must not reach the store first.
			const newer = handler.processWithQueue('gauzy-queue', duration(1, 3000), knex);
			await Promise.all([older, newer]);
			expect(await queue.drain()).toBe(true);

			expect(timerService.writes.map((write) => write.duration)).toEqual([1000, 2000, 3000]);
		});

		it('waits once for a stuck backlog, however many refused jobs queue behind it', async () => {
			const { handler, queue } = await sessionWithHeldJob();
			refuseEveryStore(queue);
			// The stored 1000 ms job never settles; each wait round advances the clock by what it waited.
			const clock = stoppedClock();
			const settle = jest.spyOn(queue, 'settle').mockImplementation(async (ms?: number) => {
				clock.now += ms ?? 0;
				return false;
			});

			try {
				await Promise.all([
					handler.processWithQueue('gauzy-queue', duration(1, 2000), knex),
					handler.processWithQueue('gauzy-queue', duration(1, 3000), knex)
				]);

				// One 60 s wait in 5 s rounds for the pair, not one per job.
				expect(settle).toHaveBeenCalledTimes(12);
				expect(
					audit.timerAuditError.mock.calls.filter(([message]) => message.includes('still pending after'))
				).toHaveLength(1);
				// Both ran in memory, in order, once the wait was over.
				expect(timerService.writes.map((write) => write.duration)).toEqual([2000, 3000]);
			} finally {
				// Never leave the stored job held: teardown would wait for it.
				timerService.release();
			}
		});

		it('keeps waiting for the stored jobs ahead when a wait round cannot read the store', async () => {
			const { handler, queue } = await sessionWithHeldJob();
			refuseEveryStore(queue);
			const clock = stoppedClock();
			const realSettle = queue.settle.bind(queue);
			const settle = jest
				.spyOn(queue, 'settle')
				// The first round fails at once, close to the cut-off (so that the pause after it is short)...
				.mockImplementationOnce(async () => {
					clock.now += 60_000 - 20;
					throw new Error('SQLITE_IOERR: disk I/O error');
				})
				// ...and the stored job is applied during the next one.
				.mockImplementationOnce(async (ms?: number) => {
					timerService.release();
					return realSettle(ms);
				});

			try {
				await handler.processWithQueue('gauzy-queue', duration(1, 2000), knex);

				expect(settle.mock.calls.length).toBeGreaterThanOrEqual(2);
				expect(
					audit.timerAuditError.mock.calls.filter(([message]) => message.includes('Could not wait for'))
				).toHaveLength(1);
				// The refused job ran in memory only after the stored one, so it was not overwritten.
				expect(timerService.writes.map((write) => write.duration)).toEqual([1000, 2000]);
			} finally {
				timerService.release();
			}
		});

		it('stores a refused job behind stored jobs still pending at the cut-off, rather than run ahead of them', async () => {
			const { handler, queue } = await sessionWithHeldJob();
			// Refused when submitted and again at its turn; accepted at the cut-off.
			jest.spyOn(queue, 'processWithQueue')
				.mockRejectedValueOnce(new Error('SQLITE_BUSY: database is locked'))
				.mockRejectedValueOnce(new Error('SQLITE_BUSY: database is locked'));
			// The stored 1000 ms job never settles in time, and the cut-off has passed.
			jest.spyOn(queue, 'settle').mockResolvedValue(false);
			let clock = Date.now();
			jest.spyOn(Date, 'now').mockImplementation(() => (clock += 61_000));

			await handler.processWithQueue('gauzy-queue', duration(1, 2000), knex);
			(Date.now as jest.Mock).mockRestore();
			(queue.settle as jest.Mock).mockRestore();
			expect(timerService.writes).toEqual([]);
			timerService.release();

			expect(await queue.drain()).toBe(true);
			expect(embedded.createQueue).not.toHaveBeenCalled();
			expect(timerService.writes.map((write) => write.duration)).toEqual([1000, 2000]);
		});

		it('keeps a job it could not store behind the stored jobs ahead of it, even past one 5 s wait', async () => {
			const { handler, queue } = await sessionWithHeldJob();
			refuseEveryStore(queue);

			const fallback = handler.processWithQueue('gauzy-queue', duration(1, 2000), knex);
			await sleep(6_000);
			expect(timerService.writes).toEqual([]);
			timerService.release();
			await fallback;

			expect(timerService.writes.map((write) => write.duration)).toEqual([1000, 2000]);
		}, 20_000);

		it('lets a refused job still waiting its turn finish in memory before quitting returns', async () => {
			const { handler, queue } = await sessionWithHeldJob();
			refuseEveryStore(queue);
			handler.lastTimer = { id: 1 };
			// Short wait rounds, so that the waiting job notices the queue closing at once.
			jest.spyOn(queue, 'settle').mockImplementation(async (ms?: number) => {
				await sleep(Math.min(ms ?? 0, 50));
				return false;
			});
			// The in-memory run outlasts the queue's own shutdown (1 s, the held job being in flight).
			const processInMemory = (handler as any).ProcessQueueMessage.bind(handler);
			jest.spyOn(handler as any, 'ProcessQueueMessage').mockImplementation(async (...args: unknown[]) => {
				await sleep(1_500);
				return processInMemory(...args);
			});

			const refused = handler.processWithQueue('gauzy-queue', duration(1, 2000), knex);
			await sleep(20);
			try {
				await handler.stopTimer(null, window, knex, true);

				expect(queue.isClosed).toBe(true);
				expect(timerService.writes.map((write) => write.duration)).toContain(2000);
			} finally {
				timerService.release();
				await refused;
			}
		}, 20_000);

		it('with the setting turned back off, keeps running what the asynchronous session left behind — however long it takes — ahead of new jobs, then moves to the in-memory queue', async () => {
			const stuck = await crashedSession(duration(1, 1000), duration(1, 2000));
			stuck.release();
			// The jobs left behind take longer than any fixed window (here: until released).
			timerService.hold((write) => write.id === 1);
			const handler = newHandler();

			await handler.processWithQueue('gauzy-queue', duration(2, 500), knex);
			await sleep(100);
			expect(timerService.writes).toEqual([]);
			expect(embedded.createQueue).not.toHaveBeenCalled();

			timerService.release();
			expect(await (await asyncQueueOf(handler)).drain()).toBe(true);
			expect(timerService.writes.map(({ id, duration: ms }) => [id, ms])).toEqual([
				[1, 1000],
				[1, 2000],
				[2, 500]
			]);

			// Nothing is left behind any more: the rest of the session uses the in-memory queue.
			await handler.processWithQueue('gauzy-queue', duration(2, 1500), knex);
			expect(embedded.jobs).toHaveLength(1);
			expect(await asyncQueueOf(handler)).toBeNull();
			expect(timerService.writes.at(-1)).toMatchObject({ id: 2, duration: 1500 });
		});
	});

	describe('offline sync', () => {
		it('does not mark a timer unsynced again when a duration stored offline runs after the timer was uploaded', async () => {
			offlineMode.enabled = true;
			const stuck = await crashedSession(duration(1, 1000));
			stuck.release();

			// Next start, online: offline sync uploads timer 1 before the stored job gets its turn…
			offlineMode.enabled = false;
			appSetting = { asyncTimerDataSync: true };
			timerService.writes.push({ id: 1, synced: true });
			// …which comes when the first job of the session opens the queue.
			const handler = newHandler();
			await handler.processWithQueue('gauzy-queue', windowEvents(2, 10), knex);
			expect(await (await asyncQueueOf(handler)).drain()).toBe(true);

			expect(timerService.writes).toContainEqual(expect.objectContaining({ id: 1, duration: 1000 }));
			expect(timerService.syncedOf(1)).toBe(true);
		});

		it('applies what a previous run left stored before offline sync reads the timers', async () => {
			offlineMode.enabled = true;
			const stuck = await crashedSession(duration(1, 1000));
			stuck.release();

			// Next start, back online, before any job of the session: offline sync settles the stored jobs first.
			offlineMode.enabled = false;
			appSetting = { asyncTimerDataSync: true };
			const handler = newHandler();

			expect(await handler.settleQueuedTimerJobs(knex, 2_000)).toBe(true);
			expect(timerService.writes).toContainEqual(expect.objectContaining({ id: 1, duration: 1000 }));
			expect(timerService.syncedOf(1)).toBeUndefined();
		});

		it('skips offline sync while stored jobs are pending, and goes ahead after three skipped attempts in a row', async () => {
			appSetting = { asyncTimerDataSync: true };
			timerService.hold((write) => write.duration !== undefined);
			const handler = newHandler();
			await handler.processWithQueue('gauzy-queue', duration(1, 1000), knex);

			expect(await handler.readyForOfflineSync(knex, 20)).toBe(false);
			expect(await handler.readyForOfflineSync(knex, 20)).toBe(false);
			expect(await handler.readyForOfflineSync(knex, 20)).toBe(false);
			// A store that never settles cannot hold offline sync back for good.
			expect(await handler.readyForOfflineSync(knex, 20)).toBe(true);
			expect(audit.timerAuditError).toHaveBeenCalledWith(
				'[readyForOfflineSync] Stored timer jobs still pending after 3 skipped attempts; offline sync goes ahead'
			);
			// The count starts again: the next attempt is skipped too.
			expect(await handler.readyForOfflineSync(knex, 20)).toBe(false);

			timerService.release();
			expect(await handler.readyForOfflineSync(knex, 2_000)).toBe(true);
			expect(timerService.writes).toContainEqual(expect.objectContaining({ id: 1, duration: 1000 }));
		});

		it('does not wait for anything with the in-memory queue', async () => {
			const handler = newHandler();

			expect(await handler.readyForOfflineSync(knex, 50)).toBe(true);
			expect(await handler.settleQueuedTimerJobs(knex, 50)).toBe(true);
			expect(fs.readdirSync(userData)).toEqual([]);
		});

		it('still marks a timer unsynced as soon as a duration is queued offline', async () => {
			appSetting = { asyncTimerDataSync: true };
			offlineMode.enabled = true;
			timerService.hold((write) => write.duration !== undefined);
			const handler = newHandler();

			await handler.processWithQueue('gauzy-queue', duration(1, 1000), knex);

			// Written before the queued duration, which is still waiting.
			expect(timerService.writes).toEqual([expect.objectContaining({ id: 1, synced: false })]);
			timerService.release();
			expect(await (await asyncQueueOf(handler)).drain()).toBe(true);
			expect(timerService.writes.at(-1)).toMatchObject({ id: 1, duration: 1000 });
			expect(timerService.writes.at(-1).synced).toBeUndefined();
		});
	});

	describe('time slots', () => {
		it('puts the activity saved before a time slot into that slot, not the next one', async () => {
			appSetting = {
				asyncTimerDataSync: true,
				SCREENSHOTS_ENGINE_METHOD: 'ElectronDesktopCapturer',
				timer: { updatePeriod: 1 }
			};
			const handler = newHandler();
			handler.lastTimer = { id: 7 };
			let release: () => void = () => undefined;
			activityTable.held = new Promise<void>((resolve) => (release = resolve));
			await handler.processWithQueue('gauzy-queue', windowEvents(7, 1, 2), knex);

			const slot = handler.getAllActivities(knex, moment().subtract(1, 'minute'));
			await sleep(50);
			activityTable.held = null;
			release();

			expect((await slot).activities).toEqual([{ eventId: 1 }, { eventId: 2 }]);
			const next = await handler.getAllActivities(knex, moment());
			expect(next.activities).toEqual([]);
		});

		it('keeps an activity save that outlasts the time slot’s wait out of the next slot', async () => {
			appSetting = {
				asyncTimerDataSync: true,
				SCREENSHOTS_ENGINE_METHOD: 'ElectronDesktopCapturer',
				timer: { updatePeriod: 1 }
			};
			const handler = newHandler();
			handler.lastTimer = { id: 7 };
			let release: () => void = () => undefined;
			activityTable.held = new Promise<void>((resolve) => (release = resolve));
			await handler.processWithQueue('gauzy-queue', windowEvents(7, 1), knex);

			// The save is still waiting when the slot gives up on it (5 s) and resets the tables…
			const slot = await handler.getAllActivities(knex, moment().subtract(1, 'minute'));
			expect(slot.activities).toEqual([]);
			expect(audit.timerAuditError).toHaveBeenCalledWith(
				expect.stringContaining('[getAllActivities] Activity queued before this time slot was not written')
			);

			// …and only lands afterwards: the reset runs behind it, so the next slot does not carry it.
			activityTable.held = null;
			release();
			expect(await (await asyncQueueOf(handler)).drain()).toBe(true);
			expect(activityTable.rows).toEqual([]);
			const next = await handler.getAllActivities(knex, moment());
			expect(next.activities).toEqual([]);
		}, 20_000);
	});

	/**
	 * Issue #9872: a time slot takes no image unless the organization and the employee both allow screen capture. With
	 * the screenshot-desktop engine the main process took the images itself without asking, and with Electron's desktop
	 * capturer the renderer took them (WebRTC on Wayland) without being told.
	 */
	describe('screen capture permission', () => {
		beforeEach(() => {
			screenshots.allowed = true;
			screenshots.getScreenshot.mockClear();
		});

		const timeSlot = (engine: string) => {
			appSetting = { SCREENSHOTS_ENGINE_METHOD: engine, timer: { updatePeriod: 1 } };
			const handler = newHandler();
			handler.lastTimer = { id: 7 };
			return handler.getAllActivities(knex, moment().subtract(1, 'minute'));
		};

		it('takes no image with the screenshot-desktop engine when capture is not allowed', async () => {
			screenshots.allowed = false;

			const slot = await timeSlot('ScreenshotDesktopLib');

			expect(screenshots.getScreenshot).not.toHaveBeenCalled();
			expect(slot).toMatchObject({ type: 'ScreenshotDesktopLib', displays: [], allowScreenshotCapture: false });
		});

		it('takes the images with the screenshot-desktop engine when capture is allowed', async () => {
			const slot = await timeSlot('ScreenshotDesktopLib');

			expect(screenshots.getScreenshot).toHaveBeenCalledTimes(1);
			expect(slot.displays).toHaveLength(1);
			expect(slot.allowScreenshotCapture).toBe(true);
		});

		it("tells the renderer, which captures for Electron's desktop capturer, whether it may", async () => {
			screenshots.allowed = false;
			expect(await timeSlot('ElectronDesktopCapturer')).toMatchObject({
				type: 'ElectronDesktopCapturer',
				allowScreenshotCapture: false
			});

			screenshots.allowed = true;
			expect((await timeSlot('ElectronDesktopCapturer')).allowScreenshotCapture).toBe(true);
			expect(screenshots.getScreenshot).not.toHaveBeenCalled();
		});
	});

	/** The organization's activity level setting: whether keyboard and mouse input is counted while the timer runs. */
	describe('activity levels', () => {
		const PERIOD = 60;
		const { DesktopEventCounter } = jest.requireActual('@gauzy/desktop-activity');

		/** A running timer with the real input counter, a time slot every minute and one window event per slot. */
		const startedTimer = async () => {
			jest.useFakeTimers();
			appSetting = { SCREENSHOTS_ENGINE_METHOD: 'ElectronDesktopCapturer', timer: { updatePeriod: PERIOD / 60 } };
			const handler = newHandler();
			const internals = handler as any;
			internals._eventCounter = new DesktopEventCounter();
			internals._activityWatchService.isConnected = false;
			const counter = {
				start: jest.spyOn(internals._eventCounter, 'start'),
				stop: jest.spyOn(internals._eventCounter, 'stop')
			};
			jest.spyOn(handler, 'createTimer').mockImplementation(async () => {
				handler.lastTimer = { id: 7 };
			});
			await handler.startTimer(null, knex, window, null);
			return { handler, counter, activityWatch: internals._activityWatchService };
		};
		const slots = (): any[] =>
			window.webContents.send.mock.calls
				.filter(([channel]) => channel === 'prepare_activities_screenshot')
				.map(([, slot]) => slot);
		/** Lets the time slot under way run to its end, with `eventId` seen in the active window. */
		const nextSlot = async (handler: TimerHandler, eventId = 1) => {
			await handler.processWithQueue('gauzy-queue', windowEvents(7, eventId), knex);
			await jest.advanceTimersByTimeAsync(PERIOD * 1_000);
			return slots().at(-1);
		};
		const COUNTS = { keyboard: 0, mouse: 0, system: PERIOD };

		it.each([
			['was never read', {}],
			['is on', { measureActivityLevel: true }]
		])('counts input as before when the setting %s', async (_label, stored) => {
			auth = stored;
			const { handler, counter } = await startedTimer();

			const slot = await nextSlot(handler);

			expect(counter.start).toHaveBeenCalledTimes(1);
			expect(slot).toMatchObject({ ...COUNTS, duration: PERIOD, activities: [{ eventId: 1 }] });
			expect(slot).not.toHaveProperty('activityMeasured');
		});

		it('starts no input counter and sends no counts when the organization does not measure them', async () => {
			auth = { measureActivityLevel: false };
			const { handler, counter } = await startedTimer();

			const slot = await nextSlot(handler);

			expect(counter.start).not.toHaveBeenCalled();
			expect(slot).toMatchObject({ activityMeasured: false, duration: PERIOD, activities: [{ eventId: 1 }] });
			for (const count of Object.keys(COUNTS)) {
				expect(slot).not.toHaveProperty(count);
			}
		});

		it('takes no counts from ActivityWatch either, and does not ask it when the keyboard or mouse was in use', async () => {
			auth = { measureActivityLevel: false };
			const { handler, activityWatch } = await startedTimer();
			activityWatch.isConnected = true;
			activityWatch.activityPercentage.mockResolvedValue({
				keyboardPercentage: 1,
				mousePercentage: 1,
				systemPercentage: 1
			});

			const slot = await nextSlot(handler);

			expect(activityWatch.activityPercentage).not.toHaveBeenCalled();
			expect(slot).not.toHaveProperty('system');
			expect(collectActivities).toHaveBeenCalledTimes(PERIOD);
			expect(collectActivities).toHaveBeenLastCalledWith(expect.anything(), window, { input: false });
		});

		it('sends the app activity of a time slot once, with or without counts', async () => {
			auth = { measureActivityLevel: false };
			const { handler } = await startedTimer();

			for (let eventId = 1; eventId <= 9; eventId++) {
				// Off for slots 1 to 3, on for slots 4 to 6, off again after them
				auth = { measureActivityLevel: eventId >= 3 && eventId < 6 };
				expect((await nextSlot(handler, eventId)).activities).toEqual([{ eventId }]);
			}
			const measured = slots().map((slot) => slot.activityMeasured !== false);
			expect(measured).toEqual([false, false, false, true, true, true, false, false, false]);
		});

		it('sends it once too when the counter starts late, after a time slot that took a while to build', async () => {
			auth = { measureActivityLevel: false };
			const { handler } = await startedTimer();
			auth = { measureActivityLevel: true };
			// As a check of the connection or a screenshot does
			offlineMode.connectivity.mockImplementationOnce(() => sleep(2_000) as Promise<undefined>);
			await nextSlot(handler, 1);
			expect(slots()).toEqual([]);
			await jest.advanceTimersByTimeAsync(2_000);
			expect(slots().at(-1).activities).toEqual([{ eventId: 1 }]);

			// Two seconds short of a whole slot on the counter
			await handler.processWithQueue('gauzy-queue', windowEvents(7, 2), knex);
			await jest.advanceTimersByTimeAsync((PERIOD - 2) * 1_000);
			expect(slots().at(-1).activities).toEqual([{ eventId: 2 }]);
			expect((await nextSlot(handler, 3)).activities).toEqual([{ eventId: 3 }]);
		});

		it('sends it once too after a time slot whose app activity took a while to read', async () => {
			auth = { measureActivityLevel: false };
			const { handler, activityWatch } = await startedTimer();
			const read = activityWatch.activities.getMockImplementation();
			activityWatch.activities.mockImplementationOnce(async (timerId: number) => {
				await sleep(3_000);
				return read(timerId);
			});
			await nextSlot(handler, 1);
			await jest.advanceTimersByTimeAsync(3_000);
			expect(slots().at(-1).activities).toEqual([{ eventId: 1 }]);

			// Ends on time, three seconds short of a whole period
			await handler.processWithQueue('gauzy-queue', windowEvents(7, 2), knex);
			await jest.advanceTimersByTimeAsync((PERIOD - 3) * 1_000);
			expect(slots().at(-1)).toMatchObject({ duration: PERIOD - 3, activities: [{ eventId: 2 }] });
			expect((await nextSlot(handler, 3)).activities).toEqual([{ eventId: 3 }]);
		});

		it('keeps the app activity for the first time slot when a start collects it right away', async () => {
			auth = { measureActivityLevel: false };
			const { handler } = await startedTimer();
			await handler.processWithQueue('gauzy-queue', windowEvents(7, 1), knex);
			await jest.advanceTimersByTimeAsync(5_000);

			expect((await handler.collectAllActivities(knex, false)).activities).toEqual([{ eventId: 1 }]);
			await jest.advanceTimersByTimeAsync((PERIOD - 5) * 1_000);

			expect(slots()).toHaveLength(1);
			expect(slots()[0].activities).toEqual([{ eventId: 1 }]);
		});

		it('applies a change from the next time slot, both ways, with the timer still running', async () => {
			auth = { measureActivityLevel: true };
			const { handler, counter } = await startedTimer();
			const stopped = jest.spyOn(handler, 'stopTimerIntervalPeriod');

			await jest.advanceTimersByTimeAsync((PERIOD / 2) * 1_000);
			auth = { measureActivityLevel: false };
			await jest.advanceTimersByTimeAsync((PERIOD / 2) * 1_000);
			// The slot under way keeps the setting it began with
			expect(slots()).toEqual([expect.objectContaining(COUNTS)]);
			expect(counter.stop).toHaveBeenCalledTimes(1);

			await jest.advanceTimersByTimeAsync((PERIOD / 2) * 1_000);
			auth = { measureActivityLevel: true };
			await jest.advanceTimersByTimeAsync((PERIOD / 2) * 1_000);
			expect(slots()).toHaveLength(2);
			expect(slots().at(-1)).toMatchObject({ activityMeasured: false, duration: PERIOD });
			expect(slots().at(-1)).not.toHaveProperty('system');
			expect(counter.start).toHaveBeenCalledTimes(2);

			await jest.advanceTimersByTimeAsync(PERIOD * 1_000);
			expect(slots()).toHaveLength(3);
			expect(slots().at(-1)).toMatchObject(COUNTS);
			expect(stopped).not.toHaveBeenCalled();
		});

		it('applies a change to the time slot that begins when the timer switches to another task', async () => {
			auth = { measureActivityLevel: true };
			const { handler, counter } = await startedTimer();
			const switchedAt = moment();

			auth = { measureActivityLevel: false };
			handler.beginTimeSlot(switchedAt);

			expect(handler.timeSlotStart).toBe(switchedAt);
			expect(counter.stop).toHaveBeenCalledTimes(1);
			expect(await nextSlot(handler)).toMatchObject({ activityMeasured: false });
		});

		it('does not start the counter again when a time slot ends after the timer stopped', async () => {
			auth = { measureActivityLevel: false };
			const { handler, counter } = await startedTimer();
			auth = { measureActivityLevel: true };

			await handler.stopTimerIntervalPeriod();
			handler.beginTimeSlot();

			expect(counter.start).not.toHaveBeenCalled();
		});
	});

	describe('activity resets', () => {
		it('empties only the named tables, behind the saves queued before the reset', async () => {
			appSetting = { asyncTimerDataSync: true };
			const handler = newHandler();
			let release: () => void = () => undefined;
			activityTable.held = new Promise<void>((resolve) => (release = resolve));
			await handler.processWithQueue('gauzy-queue', afkEvents(7, 1), knex);

			await handler.clearActivityEvents(knex, ['afk_events' as any]);
			activityTable.held = null;
			release();
			await handler.processWithQueue('gauzy-queue', windowEvents(7, 2), knex);
			expect(await (await asyncQueueOf(handler)).drain()).toBe(true);

			expect(activityTable.rows).toEqual([{ eventId: 2, timerId: 7, table: 'window_events' }]);
		});

		it('empties the tables only after the saves ahead when the reset cannot be stored', async () => {
			appSetting = { asyncTimerDataSync: true };
			const handler = newHandler();
			let release: () => void = () => undefined;
			activityTable.held = new Promise<void>((resolve) => (release = resolve));
			await handler.processWithQueue('gauzy-queue', windowEvents(7, 1), knex);
			const queue = await asyncQueueOf(handler);
			jest.spyOn(queue, 'processWithQueue').mockRejectedValue(new Error('SQLITE_FULL: database or disk is full'));

			const reset = handler.clearActivityEvents(knex);
			await sleep(50);
			activityTable.held = null;
			release();
			await reset;

			// The save was written first, then the reset emptied the tables: nothing is left for the next slot.
			expect(activityTable.rows).toEqual([]);
			expect(audit.timerAuditError).toHaveBeenCalledWith(
				expect.stringContaining('[clearActivityEvents] Could not queue the activity reset')
			);
		});

		it('empties the tables right away with the in-memory queue, as before', async () => {
			const handler = newHandler();
			await handler.processWithQueue('gauzy-queue', windowEvents(7, 1), knex);
			await handler.processWithQueue('gauzy-queue', afkEvents(7, 2), knex);

			await handler.clearActivityEvents(knex, ['afk_events' as any]);
			expect(activityTable.rows).toEqual([{ eventId: 1, timerId: 7, table: 'window_events' }]);

			await handler.clearActivityEvents(knex);
			expect(activityTable.rows).toEqual([]);
			expect(fs.readdirSync(userData)).toEqual([]);
		});
	});

	describe('quitting', () => {
		it('applies the stored jobs and releases the queue when the timer stops to quit; later jobs use the in-memory queue', async () => {
			appSetting = { asyncTimerDataSync: true };
			const handler = newHandler();
			handler.lastTimer = { id: 1 };
			await handler.processWithQueue('gauzy-queue', duration(1, 1000), knex);
			const queue = await asyncQueueOf(handler);

			await handler.stopTimer(null, window, knex, true);

			expect(queue.isClosed).toBe(true);
			expect(timerService.writes).toContainEqual(expect.objectContaining({ id: 1, duration: 1000 }));
			await handler.processWithQueue('gauzy-queue', { type: 'update-timer-time-slot', data: { id: 1, timeSlotId: 'slot-9' } }, knex);
			expect(embedded.jobs).toHaveLength(1);
			expect(timerService.writes.at(-1)).toMatchObject({ id: 1, timeslotId: 'slot-9' });
			expect(audit.timerAuditError).not.toHaveBeenCalled();
		});

		it('keeps the queue open when the timer stops without quitting', async () => {
			appSetting = { asyncTimerDataSync: true };
			const handler = newHandler();
			handler.lastTimer = { id: 1 };
			await handler.processWithQueue('gauzy-queue', duration(1, 1000), knex);

			await handler.stopTimer(null, window, knex, false);

			expect((await asyncQueueOf(handler)).isClosed).toBe(false);
		});
	});

	describe('timer writes that offline sync relies on', () => {
		it.each([
			[false, { synced: true, isStartedOffline: false }],
			[true, { synced: false, isStartedOffline: true }]
		])('stamps the random-screenshot start (offline: %s) with %o', async (offline, flags) => {
			appSetting = { randomScreenshotTime: true, timer: { updatePeriod: 5 } };
			offlineMode.enabled = offline;
			const handler = newHandler();
			handler.lastTimer = { id: 7 };

			await handler.collectActivities(null, knex, window);

			expect(timerService.writes).toEqual([expect.objectContaining({ id: 7, ...flags })]);
		});

		it('stops the per-second duration updates when the timer stops, and stamps the stop with the offline flags', async () => {
			jest.useFakeTimers();
			appSetting = { timer: { updatePeriod: 5 } };
			const handler = newHandler();
			handler.lastTimer = { id: 7 };
			const queued = jest.spyOn(handler, 'processWithQueue').mockResolvedValue(undefined);

			await handler.collectActivities(null, knex, window);
			jest.advanceTimersByTime(3_000);
			expect(queued).toHaveBeenCalledTimes(3);
			expect(queued).toHaveBeenLastCalledWith('gauzy-queue', expect.objectContaining({ type: 'update-duration-timer' }), knex);

			await handler.stopTimerIntervalPeriod();
			jest.advanceTimersByTime(10_000);

			expect(queued).toHaveBeenCalledTimes(3);
			expect(timerService.writes).toEqual([
				expect.objectContaining({ id: 7, synced: true, isStoppedOffline: false, stopSyncState: 'PENDING' })
			]);
		});
	});
});

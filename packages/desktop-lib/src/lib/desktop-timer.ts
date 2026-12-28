import {
	ActivityType,
	IActivityWatchCollectEventData,
	ITimeLog,
	TimeLogSourceEnum,
	TimerSyncStateEnum,
	TimerActionTypeEnum
} from '@gauzy/contracts';
import { app, screen } from 'electron';
import * as moment from 'moment';
import { isActivityLevelMeasured } from './activity-level';
import { DesktopActiveWindow } from './desktop-active-window';
import { DesktopEventCounter } from '@gauzy/desktop-activity';
import NotificationDesktop from './desktop-notifier';
import { detectActiveWindow, getScreenshot, isScreenshotCaptureAllowed } from './desktop-screenshot';
import { LocalStore } from './desktop-store';
import { metaData } from './desktop-wakatime';
import { ActivityWatchEventManager, ActivityWatchEventTableList, ActivityWatchService } from './integrations';
import { IOfflineMode } from './interfaces';
import { DesktopOfflineModeHandler, Timer, TimerService, UserService } from './offline';
import { logger } from '@gauzy/desktop-core';
import { AuditLogHandler } from './audit';
import { redactSecretsForLog } from './config/desktop-secrets';
import {
	AsyncTimerSyncQueue,
	DEFAULT_TIMER_QUEUE,
	IAsyncTimerSyncQueueOptions,
	isAsyncTimerDataSyncEnabled
} from './queues/async-timer-sync-queue';
import { ITimerQueueJob, TimerQueueJobType, TimerQueueProcessor } from './queues/timer-queue-processor';
import { restoreUtilTypeChecks } from './queues/embedded-queue-node';

// embedded-queue is required lazily inside processWithQueue() to avoid
// loading it at module import time (before app.ready).

/** How long building a time slot waits for the activity saves queued before it (asynchronous sync only). */
const ACTIVITY_SETTLE_MS = 5_000;
/** How long a job that could not be stored waits for the stored jobs ahead of it before running in memory. */
const FALLBACK_SETTLE_MS = 5_000;
/** The longest that work bypassing the persistent queue keeps waiting, in rounds of `FALLBACK_SETTLE_MS`, for the jobs stored ahead. */
const FALLBACK_MAX_WAIT_MS = 60_000;
/** How many offline sync attempts in a row are skipped while stored timer jobs are still pending, before one goes ahead. */
const MAX_DEFERRED_SYNCS = 3;
/** How long quitting waits for the stored jobs to be applied, then for the running one; the rest runs on the next start. */
const QUIT_SETTLE_MS = 3_000;
const QUIT_CLOSE_MS = 1_000;

export default class TimerHandler {
	// How frequently to collect activities (ms)
	activitiesCollectionPeriod = 1000;
	timeRecordMinute = 0;
	timeRecordHours = 0;
	timeRecordSecond = 0;
	timeStart = null;
	intervalTimer = null;
	intervalUpdateTime = null;
	lastTimer: any;
	configs: any;
	notificationDesktop = new NotificationDesktop();
	timeSlotStart = null;
	isPaused = true;
	listener = false;
	nextScreenshot = 0;
	queue: any = null;
	// Deferred: app.getName() is unsafe before app.ready — resolved on first access
	private _appName: string | null = null;
	get appName(): string {
		if (!this._appName) this._appName = app.getName();
		return this._appName;
	}
	_eventCounter = new DesktopEventCounter();

	private _activeWindow = new DesktopActiveWindow();
	private _activities = [];
	private _offlineMode: IOfflineMode = DesktopOfflineModeHandler.instance;
	private _timerService = new TimerService();
	// Applies queue jobs to the local database, for the in-memory queue and the persistent one alike.
	private readonly _queueProcessor = new TimerQueueProcessor(this._timerService, this._offlineMode);
	// Persistent queue of the asynchronous timer data sync (`appSetting.asyncTimerDataSync`, off by default), or null
	// for the in-memory queue. Decided once, on the first job, so a session never mixes the two queues: a change of
	// the setting applies from the next start.
	private _asyncTimerSync: Promise<AsyncTimerSyncQueue | null> | null = null;
	// The setting is off but an earlier asynchronous session left jobs behind: new jobs queue behind them until none is
	// left, then the session moves to the in-memory queue.
	private _drainingLeftovers = false;
	// Every job for the persistent queue, in submission order (see `submitInOrder`): a job refused by the store must
	// still run before the newer ones, which would otherwise be stored ahead of it and then overwritten by it.
	private _submissions: Promise<void> = Promise.resolve();
	private _submissionsPending = 0;
	// While refused work waits for the stored jobs ahead: the one deadline all of it shares (see `submitInOrder`).
	private _fallbackDeadline: number | null = null;
	private _fallbackDeadlineAudited = false;
	private _deferredSyncs = 0;
	private _randomSyncPeriod: number = 1;
	// From `startTimer` until `stopTimerIntervalPeriod`: a time slot still being built when the timer stops ends after
	// that, and must not start the input counter again.
	private _isTracking = false;
	// Whether the time slot under way measures activity levels: the organization's setting as it was when the slot began.
	private _measuresActivity = true;
	// Since when the app activity held for the next time slot is collected, and whether the input counter counted all of
	// that time: not when it is off, or was started or stopped since by a change of the setting.
	private _activitiesSince = moment();
	private _isCountedThroughout = true;
	private readonly _activityWatchService: ActivityWatchService;
	private readonly _userService: UserService;
	private readonly _auditLogHandler: AuditLogHandler;

	constructor() {
		/**
		 * Handle windows change
		 */
		this._activeWindow.on('updated', async (win) => {
			try {
				this._activities.push({ ...win });
			} catch (e) {
				console.error('Error on handle window', e);
			}
		});

		this._activityWatchService = new ActivityWatchService();
		this._userService = new UserService();
		this._auditLogHandler = AuditLogHandler.getInstance();
	}

	async startTimer(setupWindow, knex, timeTrackerWindow, timeLog) {
		this._activities = [];

		await this.clearActivityEvents(knex);

		this._isTracking = true;
		this.measureActivity(isActivityLevelMeasured());
		this.beginCollecting(moment());
		this._activeWindow.start();

		const appSetting = LocalStore.getStore('appSetting');

		appSetting.timerStarted = true;

		LocalStore.updateApplicationSetting(appSetting);

		this.notificationDesktop.timerActionNotification(true);

		this.configs = LocalStore.getStore('configs');

		if (appSetting.randomScreenshotTime) {
			this.nextScreenshot = 0;
			this.timeSlotStart = moment();
			this.nextTickScreenshot();
		}

		this.timeStart = moment();

		await this.createTimer(timeLog);

		await this.collectActivities(setupWindow, knex, timeTrackerWindow);

		/*
		 * Start time interval for get set activities and screenshots
		 */
		if (!appSetting.randomScreenshotTime) {
			await this.startTimerIntervalPeriod(setupWindow, knex, timeTrackerWindow);
		}

		const lastTimer = await this._timerService.findLastOne();

		return {
			isStarted: true,
			lastTimer
		};
	}

	/*
	 * Begins a time slot at `startedAt`, with the organization's activity level setting as it is now. A slot keeps the
	 * setting it began with, so a change read while the timer runs applies from the next slot, and the timer goes on.
	 */
	public beginTimeSlot(startedAt = moment()): void {
		this.timeSlotStart = startedAt;
		const measured = isActivityLevelMeasured();
		if (this._isTracking && measured !== this._measuresActivity) {
			this.measureActivity(measured);
			this._isCountedThroughout = false;
		}
	}

	/* Counts keyboard and mouse input from now on, or stops counting it. */
	private measureActivity(measured: boolean): void {
		this._measuresActivity = measured;
		if (measured) {
			this._eventCounter.start();
		} else {
			this._eventCounter.stop();
		}
	}

	/* App activity is collected anew from `since`: what was held before is in the time slots already. */
	private beginCollecting(since: moment.Moment): void {
		this._activitiesSince = since;
		this._isCountedThroughout = this._measuresActivity;
	}

	/*
	 * Collect windows and afk activities
	 */
	async collectActivities(setupWindow, knex, timeTrackerWindow) {
		const appSetting = LocalStore.getStore('appSetting');

		let nextScreenShootLock = false;

		if (appSetting.randomScreenshotTime) {
			await this._auditLogHandler.timerAuditInfo(
				`[collectActivities] Stamping startedAt on local timer (id: ${this.lastTimer ? this.lastTimer.id : null}) before starting random-screenshot activity collection`
			);
			await this._timerService.update(
				new Timer({
					id: this.lastTimer ? this.lastTimer.id : null,
					startedAt: new Date(),
					synced: !this._offlineMode.enabled,
					isStartedOffline: this._offlineMode.enabled
				})
			);
			await this._auditLogHandler.timerAuditInfo(
				`[collectActivities] Local timer (id: ${this.lastTimer ? this.lastTimer.id : null}) startedAt stamped — random-screenshot collection interval ready`
			);
		}

		this.intervalTimer = setInterval(async () => {
			try {
				const appSetting = LocalStore.getStore('appSetting');

				await this.processWithQueue(
					`gauzy-queue`,
					{
						type: 'update-duration-timer',
						data: {
							id: this.lastTimer ? this.lastTimer.id : null,
							duration: moment().diff(moment(this.timeStart), 'milliseconds')
						}
					},
					knex
				);

				if (this._activityWatchService.isConnected) {
					const end = moment().toDate();
					const start = moment(this.timeSlotStart).toDate();
					const data: IActivityWatchCollectEventData = {
						start,
						end,
						timerId: this.lastTimer?.id
					};

					ActivityWatchEventManager.collectActivities(data, timeTrackerWindow, {
						input: this._measuresActivity
					});
				}

				this.calculateTimeRecord();

				timeTrackerWindow.webContents.send('timer_push', {
					second: this.timeRecordSecond,
					minute: this.timeRecordMinute,
					hours: this.timeRecordHours
				});

				if (appSetting.randomScreenshotTime) {
					const elapsedTime = Math.floor(moment.duration(this.timeRecordSecond, 'second').asMinutes());
					if (this.nextScreenshot === elapsedTime && !nextScreenShootLock) {
						nextScreenShootLock = true;
						await this.randomScreenshotUpdate(knex, timeTrackerWindow);
						nextScreenShootLock = false;
					}
				}
			} catch (error) {
				console.error('error', error);
			}
		}, this.activitiesCollectionPeriod);
	}

	calculateTimeRecord() {
		const now = moment();
		this.timeRecordSecond = now.diff(moment(this.timeStart), 'seconds');
		this.timeRecordHours = now.diff(moment(this.timeStart), 'hours');
		this.timeRecordMinute = now.diff(moment(this.timeStart), 'minutes');
	}

	async randomScreenshotUpdate(knex, timeTrackerWindow) {
		try {
			await this._activeWindow.updateActivities();
			console.log('Last Timer Id:', this.lastTimer ? this.lastTimer.id : null);
			const activities = await this.getAllActivities(knex, this.timeSlotStart);
			timeTrackerWindow.webContents.send('prepare_activities_screenshot', activities);
			this.nextTickScreenshot();
			console.log('Timeslot Start Time', this.timeSlotStart);
			this.beginTimeSlot();
		} catch (err) {
			console.error('Error on randomScreenshotUpdate', err);
		}
	}

	async startTimerIntervalPeriod(setupWindow, knex, timeTrackerWindow) {
		const appSetting = LocalStore.getStore('appSetting');
		const updatePeriod = appSetting.timer.updatePeriod;

		console.log('Update Period:', updatePeriod, 60 * 1000 * updatePeriod);

		this.timeSlotStart = moment();

		console.log('Timeslot Start Time', this.timeSlotStart);

		await this._auditLogHandler.timerAuditInfo(
			`[startTimerIntervalPeriod] Anchoring time-slot start on local timer (id: ${this.lastTimer ? this.lastTimer.id : null}) — startedAt: ${this.timeSlotStart.utc().toISOString()}, offlineMode: ${this._offlineMode.enabled}`
		);
		await this._timerService.update(
			new Timer({
				id: this.lastTimer ? this.lastTimer.id : null,
				startedAt: this.timeSlotStart.utc().toDate(),
				synced: !this._offlineMode.enabled,
				isStartedOffline: this._offlineMode.enabled
			})
		);
		await this._auditLogHandler.timerAuditInfo(
			`[startTimerIntervalPeriod] Local timer (id: ${this.lastTimer ? this.lastTimer.id : null}) time-slot start anchored — periodic screenshot/activity interval starting every ${updatePeriod} min`
		);

		this.intervalUpdateTime = setInterval(
			async () => {
				try {
					console.log('Start Timer Interval Period');
					await this._activeWindow.updateActivities();
					console.log('Last Timer Id:', this.lastTimer ? this.lastTimer.id : null);
					const activities = await this.getAllActivities(knex, this.timeSlotStart);
					console.log('Activities loaded');
					timeTrackerWindow.webContents.send('prepare_activities_screenshot', activities);
					console.log('Timeslot Start Time', this.timeSlotStart);
					this.beginTimeSlot();
				} catch (error) {
					await this._auditLogHandler.timerAuditError(
						`[startTimerIntervalPeriod] Failed to collect activities/screenshot for timer (id: ${this.lastTimer ? this.lastTimer.id : null}): ${error?.message ?? error}`
					);
				}
			},
			60 * 1000 * updatePeriod
		);
	}

	nextTickScreenshot() {
		const appSetting = LocalStore.getStore('appSetting');
		const updatePeriod = appSetting.timer.updatePeriod;
		const tickAdd = this.maxMinAdditionalTime(updatePeriod);
		this._randomSyncPeriod = Math.floor(Math.random() * (tickAdd.max - tickAdd.min + 1)) + tickAdd.min;
		this.nextScreenshot += this._randomSyncPeriod;
	}

	maxMinAdditionalTime(updatePeriod: number) {
		// Calculate the minimum additional time with a random multiplier between 0 and 1, ensuring it's at least 1 unit of time.
		const minAdditionalTime = Math.max(1, Math.floor(updatePeriod * Math.random()));

		// Calculate the maximum additional time as a random value between minAdditionalTime and updatePeriod
		const maxAdditionalTime =
			Math.floor(Math.random() * (updatePeriod - minAdditionalTime + 1)) + minAdditionalTime;

		return {
			max: maxAdditionalTime,
			min: minAdditionalTime
		};
	}

	/*
	 * Stop timer interval period after stop timer
	 */
	async stopTimerIntervalPeriod() {
		try {
			this._isTracking = false;
			this._eventCounter.stop();

			if (this._activeWindow?.active) await this._activeWindow.stop();

			clearInterval(this.intervalTimer);
			clearInterval(this.intervalUpdateTime);

			await this._auditLogHandler.timerAuditInfo(
				`[stopTimerIntervalPeriod] Stamping stoppedAt on local timer (id: ${this.lastTimer ? this.lastTimer.id : null}) — offlineMode: ${this._offlineMode.enabled}, stopSyncState: PENDING`
			);
			await this._timerService.update(
				new Timer({
					id: this.lastTimer ? this.lastTimer.id : null,
					stoppedAt: new Date(),
					synced: !this._offlineMode.enabled,
					isStoppedOffline: this._offlineMode.enabled,
					stopSyncState: TimerSyncStateEnum.PENDING
				})
			);
			await this._auditLogHandler.timerAuditInfo(
				`[stopTimerIntervalPeriod] Local timer (id: ${this.lastTimer ? this.lastTimer.id : null}) stoppedAt stamped — all intervals cleared, sync queued`
			);
		} catch (error) {
			await this._auditLogHandler.timerAuditError(
				`[stopTimerIntervalPeriod] Failed to stamp stoppedAt on local timer (id: ${this.lastTimer ? this.lastTimer.id : null}): ${error?.message ?? error}`
			);
		}

		console.log('Stop Timer Interval Period:', this.timeSlotStart, this.intervalTimer, this.intervalUpdateTime);
	}

	updateToggle(setupWindow, knex, isStop) {
		console.log('Update Toggle Timer');
		const params: any = {
			...LocalStore.beforeRequestParams()
		};

		if (isStop) params.manualTimeSlot = true;

		console.log('Update Toggle Timer End');
	}

	/*
	Get AW activities
	*/
	async getAllActivities(knex, lastTimeSlot) {
		try {
			// Activity saved before this slot is still queued (asynchronous sync): read the tables once it is written,
			// or it would miss this slot and, saved after the reset below, land in the next one.
			if (!(await this.settleTimerJobs(knex, ACTIVITY_SETTLE_MS))) {
				await this._auditLogHandler.timerAuditError(
					`[getAllActivities] Activity queued before this time slot was not written within ${ACTIVITY_SETTLE_MS} ms`
				);
			}
			console.log('Get All Activities Start for:', lastTimeSlot);
			const dataCollection = await this.activitiesCollection(knex, lastTimeSlot);
			console.log('Get All Activities End for:', lastTimeSlot);
			const result = await this.takeScreenshotActivities(lastTimeSlot, dataCollection, knex);
			console.log('Get All Activities Result');
			return result;
		} catch (error) {
			console.error('Get AW activity Error', error);
		}
	}

	async activitiesCollection(knex, lastTimeSlot) {
		try {
			console.log('Activities Collection Start:', lastTimeSlot);
			const params = LocalStore.beforeRequestParams();
			const appSetting = LocalStore.getStore('appSetting');
			const config = LocalStore.getStore('configs');

			logger.info(`App Setting: ${moment().format()}`, appSetting);
			logger.info(`Config: ${moment().format()}`, redactSecretsForLog(config));

			const lastTimerId = this.lastTimer ? this.lastTimer.id : null;
			const awActivities = await this._activityWatchService.activities(lastTimerId);

			// get Wakatime heartbeats
			let wakatimeHeartbeats = await metaData.getActivity(knex, {
				start: lastTimeSlot.utc().format('YYYY-MM-DD HH:mm:ss'),
				end: moment().utc().format('YYYY-MM-DD HH:mm:ss')
			});

			//calculate mouse and keyboard activity as per selected period
			const idsWakatime = [];

			// formatting window activities
			this._activities = this._activities
				.map((item) => {
					return item.data
						? {
								title: item.data.app || item.data.title,
								date: moment(item.timestamp).utc().format('YYYY-MM-DD'),
								time: moment(item.timestamp).utc().format('HH:mm:ss'),
								duration: Math.floor(item.duration),
								type: item.data.url ? ActivityType.URL : ActivityType.APP,
								taskId: params.taskId,
								projectId: params.projectId,
								organizationContactId: params.organizationContactId,
								organizationId: params.organizationId,
								employeeId: params.employeeId,
								source: TimeLogSourceEnum.DESKTOP,
								recordedAt: moment(item.timestamp).utc().toDate(),
								metaData: item.data
							}
						: null;
				})
				.filter((item) => !!item);

			// formatting Wakatime
			wakatimeHeartbeats = wakatimeHeartbeats.map((item) => {
				idsWakatime.push(item.id);

				const activityMetadata = {
					type: item.type,
					dependencies: item.dependencies,
					language: item.languages,
					project: item.projects,
					branches: item.branches,
					entity: item.entities,
					line: item.lines
				};

				return {
					title: item.editors,
					date: moment.unix(item.time).format('YYYY-MM-DD'),
					time: moment.unix(item.time).format('HH:mm:ss'),
					duration: 0,
					type: ActivityType.APP,
					taskId: params.taskId,
					organizationId: params.organizationId,
					projectId: params.projectId,
					organizationContactId: params.organizationContactId,
					employeeId: params.employeeId,
					metaData:
						this.configs &&
						(this.configs.db === 'sqlite' ||
							this.configs.db === 'better-sqlite' ||
							this.configs.db === 'better-sqlite3')
							? JSON.stringify(activityMetadata)
							: activityMetadata
				};
			});

			const allActivities = [...awActivities, ...wakatimeHeartbeats];

			if (!this._activityWatchService.isConnected) {
				allActivities.push(...this._activities);
			}

			console.log('Activities Collection End. Count:', allActivities.length);

			return { allActivities, idsWakatime };
		} catch (error) {
			console.error('Error on activitiesCollection', error);
			return null;
		}
	}

	async takeScreenshotActivities(lastTimeSlot, dataCollection, knex?) {
		console.log('Take Screenshot Activities Start:', lastTimeSlot);

		const now = moment();
		const measuresActivity = this._measuresActivity;
		const nowUtcFormat = now.utc().format();
		const start = lastTimeSlot.utc().format();
		const startedAt = now.utc().toDate();
		const params = LocalStore.beforeRequestParams();
		const projectInfo = LocalStore.getStore('project');
		const appSetting = LocalStore.getStore('appSetting');
		const config = LocalStore.getStore('configs');

		logger.info(`App Setting: ${now.format()}`, appSetting);
		logger.info(`Config: ${now.format()}`, redactSecretsForLog(config));

		const updatePeriod =
			parseInt(appSetting.randomScreenshotTime ? this._randomSyncPeriod : appSetting.timer.updatePeriod, 10) * 60;
		console.log('Update Period:', updatePeriod);

		const timeLogId = this.lastTimer ? this.lastTimer.timelogId : null;
		console.log('Time Log Id', timeLogId);

		const lastTimerId = this.lastTimer ? this.lastTimer.id : null;
		console.log('Last Timer Id', lastTimerId);

		const durationNow = now.diff(moment(lastTimeSlot), 'seconds');
		console.log('Duration Now:', durationNow);

		// A slot that measures no activity levels carries none, from the input counter or from ActivityWatch, and says so
		const activityPercentages = measuresActivity
			? await this.activityLevels(lastTimerId, durationNow)
			: { activityMeasured: false };

		let preparedActivities = null;

		// Check api connectivity before to take a screenshot
		await this._offlineMode.connectivity();

		// Issue #9872: no image is taken unless the organization and the employee both allow screen capture. The renderer,
		// which takes the screenshots with Electron's desktop capturer (or WebRTC on Wayland), is told the same.
		const allowScreenshotCapture = isScreenshotCaptureAllowed();

		switch (appSetting.SCREENSHOTS_ENGINE_METHOD || config.SCREENSHOTS_ENGINE_METHOD) {
			case 'ElectronDesktopCapturer':
				console.log('ElectronDesktopCapturer');
				preparedActivities = {
					screenSize: screen?.getPrimaryDisplay()?.workAreaSize,
					type: 'ElectronDesktopCapturer',
					displays: null,
					start: start,
					end: nowUtcFormat,
					tpURL: projectInfo.aw.host,
					tp: 'aw',
					taskId: params.taskId,
					organizationId: params.organizationId,
					projectId: params.projectId,
					organizationContactId: params.organizationContactId,
					timeUpdatePeriod: updatePeriod,
					employeeId: params.employeeId,
					...params,
					timerId: lastTimerId,
					timeLogId: timeLogId,
					startedAt: startedAt,
					activities: dataCollection?.allActivities,
					idsAw: dataCollection?.idsAw,
					idsWakatime: dataCollection?.idsWakatime,
					duration: durationNow,
					activeWindow: detectActiveWindow(),
					isAw: projectInfo.aw.isAw,
					isAwConnected: appSetting.awIsConnected,
					allowScreenshotCapture,
					...activityPercentages
				};
				break;

			case 'ScreenshotDesktopLib':
				console.log('ScreenshotDesktopLib');
				const displays = allowScreenshotCapture ? await getScreenshot() : [];

				preparedActivities = {
					screenSize: screen?.getPrimaryDisplay()?.workAreaSize,
					type: 'ScreenshotDesktopLib',
					displays,
					start: start,
					end: nowUtcFormat,
					tpURL: projectInfo.aw.host,
					tp: 'aw',
					taskId: params.taskId,
					organizationId: params.organizationId,
					projectId: params.projectId,
					organizationContactId: params.organizationContactId,
					employeeId: params.employeeId,
					timeUpdatePeriod: updatePeriod,
					...params,
					timerId: lastTimerId,
					timeLogId: timeLogId,
					startedAt: startedAt,
					activities: dataCollection?.allActivities,
					idsAw: dataCollection?.idsAw,
					idsWakatime: dataCollection?.idsWakatime,
					duration: durationNow,
					activeWindow: null,
					isAw: projectInfo.aw.isAw,
					isAwConnected: appSetting.awIsConnected,
					allowScreenshotCapture,
					...activityPercentages
				};
				break;

			default:
				console.log('SCREENSHOTS_ENGINE_METHOD is not set');
				break;
		}

		// The input counter also counts how long the activity held here was collected for. Without it the clock tells, so
		// the app activity of a full slot is reset all the same and does not come back in the next one. By the clock, a
		// slot that follows one built late is shorter than a period: from half of one on it is a full slot, not the
		// collection a start makes.
		const isFullSlot = this._isCountedThroughout
			? this._eventCounter.intervalDuration >= updatePeriod
			: now.diff(this._activitiesSince, 'seconds', true) >= updatePeriod / 2;

		if (isFullSlot) {
			console.log('Resetting Event Counter');
			this._eventCounter.reset();
			this.beginCollecting(now);
			console.log('Event Counter Reset');

			await this.clearActivityEvents(knex);
			console.log('Cleared All Events');

			this._activities = [];
		}

		return preparedActivities;
	}

	/* The seconds of the time slot with keyboard, mouse and overall activity, from ActivityWatch or the input counter. */
	private async activityLevels(
		timerId: number,
		duration: number
	): Promise<{ keyboard: number; mouse: number; system: number }> {
		const activityWatch = await this._activityWatchService.activityPercentage(timerId);
		const { keyboardPercentage, mousePercentage, systemPercentage } = this._activityWatchService.isConnected
			? activityWatch
			: this._eventCounter;

		return {
			keyboard: Math.round(keyboardPercentage * duration),
			mouse: Math.round(mousePercentage * duration),
			system: Math.round(systemPercentage * duration)
		};
	}

	async stopTimer(setupWindow, timeTrackerWindow, knex, quitApp) {
		console.log('TimerHandler -> Stop Timer');

		const appSetting = LocalStore.getStore('appSetting');

		appSetting.timerStarted = false;

		LocalStore.updateApplicationSetting(appSetting);

		this.notificationDesktop.timerActionNotification(false);

		/*
		 * Stop time interval after stop timer
		 */
		await this.stopTimerIntervalPeriod();

		if (quitApp) {
			await this.closeAsyncTimerSync().catch((error) => console.error('Error releasing the timer queue', error));
		}

		const lastTimer = await this._timerService.findLastOne();

		this.updateToggle(setupWindow, knex, true);

		this.isPaused = true;

		return {
			isStarted: false,
			lastTimer: lastTimer
		};
	}

	public async createTimer(timeLog: ITimeLog): Promise<void> {
		console.log('Create Timer');

		try {
			const project = LocalStore.getStore('project');

			const user = await this._userService.retrieve();

			const payload = {
				projectId: project?.projectId,
				employeeId: user.employeeId,
				timesheetId: timeLog?.timesheetId ?? null,
				timelogId: timeLog?.id ?? null,
				organizationTeamId: project?.organizationTeamId,
				taskId: project?.taskId,
				description: project?.note
			};

			if (this.isPaused) {
				await this._auditLogHandler.timerAuditInfo(
					`[createTimer] Saving new local timer record — offlineMode: ${this._offlineMode.enabled}, startSyncState: PENDING, version: v${app.getVersion()}`
				);
				await this._timerService.save(
					new Timer({
						...payload,
						day: this.todayLocalTimezone,
						duration: 0,
						synced: !this._offlineMode.enabled,
						isStartedOffline: this._offlineMode.enabled,
						isStoppedOffline: false,
						version: 'v' + app.getVersion(),
						startSyncState: TimerSyncStateEnum.PENDING
					})
				);
				await this._auditLogHandler.timerAuditInfo(
					`[createTimer] New local timer record saved successfully`
				);
			} else {
				await this._auditLogHandler.timerAuditInfo(
					`[createTimer] Timer already running — updating existing local timer (id: ${this.lastTimer.id}) with latest project/task payload`
				);
				await this._timerService.update(
					new Timer({
						...payload,
						id: this.lastTimer.id
					})
				);
				await this._auditLogHandler.timerAuditInfo(
					`[createTimer] Existing local timer (id: ${this.lastTimer.id}) updated with latest project/task payload`
				);
			}

			const lastSavedTimer = await this._timerService.findLastOne();

			if (lastSavedTimer) {
				this.lastTimer = lastSavedTimer;
			}

			this.isPaused = false;
		} catch (error) {
			await this._auditLogHandler.timerAuditError(
				`[createTimer] Failed to save/update local timer — ${error?.message ?? error}`
			);
		}
	}

	/* Returning the current date and time in the local timezone. */
	public get todayLocalTimezone() {
		const date = new Date();
		date.setHours(0, 0, 0, 0);
		return date;
	}

	/*
	 * Collect All activities after start and stop timer
	 */
	async collectAllActivities(knex, quitApp) {
		console.log(`Time Slot Start/End At ${quitApp ? 'End' : 'Beginning'}`, this.timeSlotStart);

		if (this.timeSlotStart) {
			console.log('Collection Started At: ', this.timeSlotStart);
			await this._activeWindow.updateActivities();
			console.log('Updated Activities');

			const activities = await this.getAllActivities(knex, this.timeSlotStart);

			console.log('Collection Ended At: ', this.timeSlotStart);

			return activities;
		} else {
			console.log('Time Slot Start is not set');
			return null;
		}
	}

	private async ProcessQueueMessage(job, knex) {
		try {
			await this._queueProcessor.process(job.data, knex);
		} catch (error) {
			await this.auditQueueJobFailure(job?.data, error);
		}
	}

	private async auditQueueJobFailure(job: ITimerQueueJob, error) {
		await this._auditLogHandler.timerAuditError(
			`[ProcessQueueMessage] Failed to process queue job (type: ${job?.type}): ${error?.message ?? error}`
		);
	}

	/*
	 * The persistent queue when `appSetting.asyncTimerDataSync` is on, otherwise null (the in-memory queue).
	 * With the setting off, jobs an earlier asynchronous session left behind keep running, ahead of new jobs, until
	 * none is left, so turning it off loses nothing and reorders nothing; without that session's file this is a no-op.
	 * If the persistent queue cannot be opened, or once it is closed, the in-memory queue is used.
	 */
	private async asyncTimerSync(knex): Promise<AsyncTimerSyncQueue | null> {
		this._asyncTimerSync ??= this.openAsyncTimerSync(knex);
		const queue = await this._asyncTimerSync;
		if (!queue || queue.isClosed) {
			return null;
		}
		if (this._drainingLeftovers && this.isIdle(queue)) {
			this._drainingLeftovers = false;
			this._asyncTimerSync = Promise.resolve(null);
			await queue.close();
			return null;
		}
		return queue;
	}

	/* A store that cannot be read counts as busy: jobs keep going to the persistent queue, or fall back from there. */
	private isIdle(queue: AsyncTimerSyncQueue): boolean {
		try {
			return queue.isIdle();
		} catch {
			return false;
		}
	}

	/*
	 * Empties the ActivityWatch event tables (`tables`, all five when absent). With the asynchronous sync the reset is a job
	 * of the timer queue, behind the event saves queued before it: a save still waiting there (a retry, a busy database)
	 * past the wait a time slot allows is then written before the reset rather than after it, so it can never surface in
	 * the next time slot. With the in-memory queue, or when the job cannot be stored, the tables are emptied right away,
	 * as before.
	 */
	public async clearActivityEvents(knex?, tables?: ActivityWatchEventTableList[]): Promise<void> {
		const queue = await this.asyncTimerSync(knex);
		if (queue) {
			const store = () =>
				queue.processWithQueue(
					DEFAULT_TIMER_QUEUE,
					{ type: TimerQueueJobType.CLEAR_ACTIVITY_EVENTS, data: tables?.length ? { tables } : {} },
					knex
				);
			// Not before the event saves queued ahead of it: one written after the reset would land in the next time slot.
			return this.submitInOrder(queue, 'clearActivityEvents', {
				store,
				runInMemory: () => this.resetActivityTables(knex, tables),
				refused: (error) =>
					this._auditLogHandler.timerAuditError(
						`[clearActivityEvents] Could not queue the activity reset, emptying the tables once the saves ahead are written: ${(error as Error)?.message ?? error}`
					)
			});
		}
		await this.resetActivityTables(knex, tables);
	}

	/* Empties the ActivityWatch event tables (`tables`, all five when absent) right away. */
	private async resetActivityTables(knex?, tables?: ActivityWatchEventTableList[]): Promise<void> {
		if (!tables?.length) {
			await this._activityWatchService.clearAllEvents();
			return;
		}
		await this._queueProcessor.process({ type: TimerQueueJobType.CLEAR_ACTIVITY_EVENTS, data: { tables } }, knex);
	}

	/*
	 * For offline sync, before it reads what to upload: resolves once the timer jobs stored so far — those an earlier run
	 * left behind included — have been applied to the local database, so it uploads the timers as they end up rather
	 * than as they were before a stored duration update ran (false after `timeoutMs`). Always true with the in-memory
	 * queue, which is not waited for, as before.
	 */
	public settleQueuedTimerJobs(knex, timeoutMs: number): Promise<boolean> {
		return this.settleTimerJobs(knex, timeoutMs);
	}

	/*
	 * Whether offline sync may read what to upload now. It waits (up to `timeoutMs`) for the timer jobs stored so far; while
	 * they are still pending it answers false, so that this sync attempt is skipped and made again on its next trigger,
	 * rather than upload a timer a pending job is about to change. After `MAX_DEFERRED_SYNCS` skipped attempts in a row it
	 * answers true anyway, so that a store that never settles cannot hold offline sync back for good. Always true with the
	 * in-memory queue.
	 */
	public async readyForOfflineSync(knex, timeoutMs: number): Promise<boolean> {
		if (await this.settleTimerJobs(knex, timeoutMs)) {
			this._deferredSyncs = 0;
			return true;
		}
		if (this._deferredSyncs < MAX_DEFERRED_SYNCS) {
			this._deferredSyncs++;
			await this._auditLogHandler.timerAuditInfo(
				`[readyForOfflineSync] Stored timer jobs still pending after ${timeoutMs} ms; offline sync skipped (${this._deferredSyncs}/${MAX_DEFERRED_SYNCS})`
			);
			return false;
		}
		this._deferredSyncs = 0;
		await this._auditLogHandler.timerAuditError(
			`[readyForOfflineSync] Stored timer jobs still pending after ${MAX_DEFERRED_SYNCS} skipped attempts; offline sync goes ahead`
		);
		return true;
	}

	/*
	 * Waits for the jobs stored ahead before work that bypasses the persistent queue (a job, or a reset, it could not
	 * store), so that this work cannot overtake them: in rounds of `FALLBACK_SETTLE_MS`, until they have run or the queue
	 * is closed — or until `deadline`, so that a store that never settles cannot stall the timer for good (audited once
	 * per fallback episode). A round that cannot read the store (audited once per wait) pauses and keeps waiting: giving
	 * up early would let this work overtake the jobs stored ahead. Answers whether the stored jobs ahead were all applied.
	 */
	private async waitForStoredJobs(queue: AsyncTimerSyncQueue, caller: string, deadline: number): Promise<boolean> {
		const failedRounds = { audited: false };
		while (!queue.isClosed) {
			const remaining = deadline - Date.now();
			if (remaining <= 0) {
				await this.auditFallbackDeadline(caller);
				return false;
			}
			if (await this.settleRound(queue, caller, remaining, deadline, failedRounds)) {
				return true;
			}
		}
		return true;
	}

	/*
	 * One round of `waitForStoredJobs`: whether the stored jobs ahead were all applied within `remaining` (at most
	 * `FALLBACK_SETTLE_MS`). A round that cannot read the store fails at once rather than waiting: it is audited (once
	 * per wait), pauses for what it would have waited, and answers false so that the wait goes on.
	 */
	private async settleRound(
		queue: AsyncTimerSyncQueue,
		caller: string,
		remaining: number,
		deadline: number,
		failedRounds: { audited: boolean }
	): Promise<boolean> {
		try {
			return await queue.settle(Math.min(FALLBACK_SETTLE_MS, remaining));
		} catch (error) {
			if (!failedRounds.audited) {
				failedRounds.audited = true;
				await this._auditLogHandler.timerAuditError(
					`[${caller}] Could not wait for the stored timer jobs: ${error?.message ?? error}`
				);
			}
			const pause = Math.min(FALLBACK_SETTLE_MS, Math.max(0, deadline - Date.now()));
			if (pause > 0) {
				await new Promise((resolve) => setTimeout(resolve, pause));
			}
			return false;
		}
	}

	/** Audits, once per fallback episode, that the cut-off passed with stored jobs still pending. */
	private async auditFallbackDeadline(caller: string): Promise<void> {
		if (this._fallbackDeadlineAudited) {
			return;
		}
		this._fallbackDeadlineAudited = true;
		await this._auditLogHandler.timerAuditError(
			`[${caller}] Stored timer jobs still pending after ${FALLBACK_MAX_WAIT_MS} ms; going ahead without them`
		);
	}

	/*
	 * Hands every job for the persistent queue on in submission order. Each job takes its place synchronously, when it
	 * is submitted — before anything is awaited — so a newer job can never reach the store while an older one is still
	 * being stored, refused or run. At its turn a job:
	 *  1. is stored (the normal case): it then runs after everything stored before it;
	 *  2. if the store refuses it (audited), is offered once more — a busy database usually accepts the retry;
	 *  3. if still refused, waits for the jobs stored ahead of it to be applied and runs right here, in memory, so it has
	 *     finished before the next job's turn;
	 *  4. if those stored jobs are still pending at the deadline, is offered to the store once more rather than run ahead
	 *     of them (they would overwrite it when they run), and runs in memory only if that fails too.
	 * The deadline (`FALLBACK_MAX_WAIT_MS`) is shared by all the refused work of one episode — from the first refusal
	 * until no submission is pending any more — so a stuck backlog delays the timer once, not once per job.
	 * A closed queue (quitting) runs the work in memory straight away.
	 */
	private submitInOrder(
		queue: AsyncTimerSyncQueue,
		caller: string,
		work: {
			store: () => Promise<void>;
			runInMemory: () => Promise<void>;
			refused: (error: unknown) => Promise<void>;
		}
	): Promise<void> {
		const tryStore = async (): Promise<boolean> => {
			try {
				await work.store();
				return true;
			} catch {
				return false;
			}
		};
		this._submissionsPending++;
		const run = this._submissions.then(async () => {
			if (queue.isClosed) {
				return work.runInMemory();
			}
			try {
				return await work.store();
			} catch (error) {
				await work.refused(error);
			}
			if (await tryStore()) {
				return;
			}
			this._fallbackDeadline ??= Date.now() + FALLBACK_MAX_WAIT_MS;
			const applied = await this.waitForStoredJobs(queue, caller, this._fallbackDeadline);
			if (!applied && !queue.isClosed && (await tryStore())) {
				return;
			}
			await work.runInMemory();
		});
		this._submissions = run
			.catch(() => undefined)
			.finally(() => {
				if (--this._submissionsPending === 0) {
					// The episode is over: the next refusal waits for the jobs stored by then, from scratch.
					this._fallbackDeadline = null;
					this._fallbackDeadlineAudited = false;
				}
			});
		return run;
	}

	/*
	 * Resolves once the timer jobs queued so far have been applied to the local database (false after `timeoutMs`).
	 * Always true with the in-memory queue, which is not waited for, as before.
	 */
	private async settleTimerJobs(knex, timeoutMs: number): Promise<boolean> {
		const queue = await this.asyncTimerSync(knex);
		return queue ? queue.settle(timeoutMs).catch(() => false) : true;
	}

	/*
	 * When the app quits: applies what the persistent queue holds (bounded) and releases it; the rest runs on the next
	 * start, and the jobs that still come (e.g. the last time-slot link) use the in-memory queue. Work the store refused
	 * and that was still waiting its turn runs in memory once the queue is closed: that is waited for too (bounded), so
	 * that quitting does not drop it with the process.
	 */
	private async closeAsyncTimerSync(): Promise<void> {
		const queue = await this._asyncTimerSync;
		if (!queue || queue.isClosed) {
			return;
		}
		try {
			await queue.settle(QUIT_SETTLE_MS);
		} finally {
			this._drainingLeftovers = false;
			this._asyncTimerSync = Promise.resolve(null);
			await queue.close(QUIT_CLOSE_MS).catch((error) => console.error('Error closing the timer queue', error));
			await this.settlePendingSubmissions(QUIT_CLOSE_MS);
		}
	}

	/* Resolves once the submissions made so far have been stored or run (false after `timeoutMs`). */
	private async settlePendingSubmissions(timeoutMs: number): Promise<boolean> {
		if (this._submissionsPending === 0) {
			return true;
		}
		let timer: ReturnType<typeof setTimeout>;
		const timeout = new Promise<boolean>((resolve) => {
			timer = setTimeout(() => resolve(false), timeoutMs);
		});
		try {
			return await Promise.race([this._submissions.then(() => true), timeout]);
		} finally {
			clearTimeout(timer);
		}
	}

	private async openAsyncTimerSync(knex): Promise<AsyncTimerSyncQueue | null> {
		const options: IAsyncTimerSyncQueueOptions = {
			processor: this._queueProcessor,
			offlineMode: this._offlineMode,
			onJobFailed: (job, error) => this.auditQueueJobFailure(job, error)
		};
		try {
			if (isAsyncTimerDataSyncEnabled(LocalStore.getStore('appSetting'))) {
				return new AsyncTimerSyncQueue(options).open(knex);
			}
			const leftovers = AsyncTimerSyncQueue.openLeftovers(knex, options);
			this._drainingLeftovers = leftovers !== null;
			return leftovers;
		} catch (error) {
			await this._auditLogHandler.timerAuditError(
				`[processWithQueue] Persistent timer queue unavailable, using the in-memory queue: ${error?.message ?? error}`
			);
		}
		return null;
	}

	async processWithQueue(type, data, knex) {
		const asyncTimerSync = await this.asyncTimerSync(knex);

		if (asyncTimerSync) {
			// A job the store refuses still runs, in memory, rather than being lost: behind the stored jobs ahead of it,
			// so it does not overtake them, and ahead of the jobs submitted after it (see `submitInOrder`).
			return this.submitInOrder(asyncTimerSync, 'processWithQueue', {
				store: () => asyncTimerSync.processWithQueue(type, data, knex),
				runInMemory: () => this.ProcessQueueMessage({ data }, knex),
				refused: (error) =>
					this._auditLogHandler.timerAuditError(
						`[processWithQueue] Could not store queue job (type: ${data?.type}), processing it in memory: ${(error as Error)?.message ?? error}`
					)
			});
		}

		return this.processInMemory(type, data, knex);
	}

	/* The in-memory queue: used when the persistent queue is off or closed. */
	private async processInMemory(type, data, knex): Promise<void> {
		const queName = `${type}-${this.appName}`;
		console.log(`processWithQueue Called for ${queName}`);

		if (!this.queue) {
			console.log(`Initializing Queue ${queName}`);

			// Lazy require — deferred from module scope to avoid loading embedded-queue
			// (and its native dependencies) before app.ready. Its nedb store needs util checks Node 23 removed.
			restoreUtilTypeChecks();
			const EmbeddedQueue = require('embedded-queue');

			this.queue = await EmbeddedQueue.Queue.createQueue({
				inMemoryOnly: true
			});

			console.log(`Queue initialized ${queName}`);

			this.queue.process(
				queName,
				async (job) => {
					console.log(`Processing Job for ${queName}`);
					await this.ProcessQueueMessage(job, knex);
				},
				// concurrency is 1
				1
			);

			// handle job complete event
			this.queue.on(EmbeddedQueue.Event.Complete, (job, result) => {
				console.log(`Removing Job from Queue ${queName}`);
				job.remove();
			});
		}

		// create job and add to queue
		await this.queue.createJob({
			type: queName,
			data: data
		});

		console.log(`Job Created for ${queName}`);
	}

	async updateTimerSyncState(
		type: TimerActionTypeEnum,
		data: {
			state: TimerSyncStateEnum;
			duration: number;
			timerId: number;
			timelogId?: string;
		}
	) {
		const lastTimer = await this._timerService.findById({ id: data.timerId });
		if (!lastTimer) {
			await this._auditLogHandler.timerAuditError(
				`[updateTimerSyncState] Cannot update sync state — local timer with id ${data.timerId} not found`
			);
			return;
		}
		const syncStateField = type === 'startTimer' ? 'startSyncState' : 'stopSyncState';
		await this._auditLogHandler.timerAuditInfo(
			`[updateTimerSyncState] Setting ${syncStateField} to '${data.state}' on local timer (id: ${data.timerId})${
				data.duration ? `, syncDuration: ${data.duration}ms` : ''
			} — action: ${type}`
		);
		await this._timerService.update(
			new Timer({
				...lastTimer,
				...(type === 'startTimer' ? { startSyncState: data.state } : { stopSyncState: data.state }),
				...(data.duration ? { syncDuration: data.duration } : {}),
				...(typeof data.timelogId !== 'undefined' ? { timelogId: data.timelogId } : {})
			})
		);
		await this._auditLogHandler.timerAuditInfo(
			`[updateTimerSyncState] Local timer (id: ${data.timerId}) ${syncStateField} updated to '${data.state}'`
		);
	}
}

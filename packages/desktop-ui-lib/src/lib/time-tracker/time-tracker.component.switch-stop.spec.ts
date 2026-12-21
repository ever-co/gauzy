import { BehaviorSubject } from 'rxjs';
import { filter } from 'rxjs/operators';
import { TimerActionTypeEnum, TimerSyncStateEnum } from '@gauzy/contracts';
import { IgnitionState } from './+state/time-tracker.store';
import { TimeTrackerComponent } from './time-tracker.component';

/**
 * A stop after a switch that stopped the running entry and then failed to start the next one. The server status the
 * timer read before the switch still shows that entry running, so a stop must not be sent for it again: the server
 * would refuse it, and the timer would leave the stop to be sent again offline.
 *
 * The component's methods run on its prototype with the fields they use, without rendering the template.
 */
describe('TimeTrackerComponent, a stop after a failed switch', () => {
	const stopped = { id: 'log-1', isRunning: false, duration: 60, startedAt: '2026-12-21T10:00:00.000Z' };
	const timer = { lastTimer: { id: 'timer-1', startedAt: '2026-12-21T10:00:00.000Z' }, isStarted: false };
	let invoke: jest.Mock;
	let toggleApiStop: jest.Mock;
	let component: TimeTrackerComponent;

	const build = (remoteTimer: unknown) => {
		invoke = jest.fn().mockResolvedValue(undefined);
		toggleApiStop = jest.fn().mockResolvedValue({ id: 'log-2', duration: 5 });
		component = Object.create(TimeTrackerComponent.prototype);
		Object.assign(component, {
			_timeTrackerStatus: { remoteTimer },
			_startMode: 'manual',
			token: 'token',
			apiHost: 'http://localhost:3000',
			noteService: { note: '' },
			projectSelectorService: { selectedId: 'project-1' },
			taskSelectorService: { selectedId: 'task-1' },
			clientSelectorService: { selectedId: null },
			_store: { organizationId: 'organization-1', tenantId: 'tenant-1' },
			_isOffline$: new BehaviorSubject(false),
			_remoteSleepLock: false,
			_isSpecialLogout: false,
			quitApp: false,
			electronService: { ipcRenderer: { invoke, send: jest.fn() } },
			_auditLogService: { timerAuditLogInfo: jest.fn(), timerAuditLogError: jest.fn() },
			_loggerService: { error: jest.fn(), info: jest.fn() },
			_errorHandlerService: { handleError: jest.fn() },
			_toastrNotifier: { error: jest.fn() },
			timeTrackerService: { toggleApiStop },
			preventDuplicateApiRequest: (payload: unknown, send: (payload: unknown) => Promise<unknown>) =>
				send(payload),
			getTimerStatus: jest.fn().mockResolvedValue(undefined)
		});
	};
	/** What `_toggle` hands to the local timer once it is done (scheduled after it returns). */
	const synced = async () => {
		await new Promise((resolve) => setTimeout(resolve, 0));
		return invoke.mock.calls.filter(([channel]) => channel === 'UPDATE_SYNCED_TIMER').map(([, body]) => body);
	};

	it('saves the entry the switch stopped and sends no stop, while the status read before shows it running', async () => {
		build({ running: true, lastLog: { id: 'log-1', isRunning: true } });

		await component['_toggle'](timer, true, stopped);

		expect(toggleApiStop).not.toHaveBeenCalled();
		expect(invoke).not.toHaveBeenCalledWith('MARK_AS_STOPPED_OFFLINE');
		// The local stop reads as synced, with the duration the server saved
		expect(invoke).toHaveBeenCalledWith('UPDATE_SYNC_STATE', {
			actionType: TimerActionTypeEnum.STOP_TIMER,
			data: { timerId: 'timer-1', state: TimerSyncStateEnum.SYNCED, duration: 60 }
		});
		expect(await synced()).toEqual([expect.objectContaining({ lastTimer: stopped })]);
	});

	it('stops on the server when the status shows another entry running', async () => {
		build({ running: true, lastLog: { id: 'log-2', isRunning: true } });

		await component['_toggle'](timer, true, stopped);

		expect(toggleApiStop).toHaveBeenCalledTimes(1);
		expect(await synced()).toEqual([expect.objectContaining({ lastTimer: { id: 'log-2', duration: 5 } })]);
	});

	it('marks the local stop synced, sending none, when the status shows the entry stopped', async () => {
		const stopSynced = {
			actionType: TimerActionTypeEnum.STOP_TIMER,
			data: { timerId: 'timer-1', state: TimerSyncStateEnum.SYNCED, duration: 60 }
		};
		build({ running: false, lastLog: { id: 'log-1', isRunning: false, duration: 60 } });

		await component['_toggle'](timer, true, stopped);

		expect(toggleApiStop).not.toHaveBeenCalled();
		expect(invoke).toHaveBeenCalledWith('UPDATE_SYNC_STATE', stopSynced);

		// Another last entry: the stop goes on as before
		build({ running: false, lastLog: { id: 'log-2', isRunning: false, duration: 5 } });

		await component['_toggle'](timer, true, stopped);

		expect(toggleApiStop).not.toHaveBeenCalled();
		expect(invoke).not.toHaveBeenCalledWith(
			'UPDATE_SYNC_STATE',
			expect.objectContaining({ actionType: TimerActionTypeEnum.STOP_TIMER })
		);
	});

	/** A stop of the timer whose `_toggle` is recorded, run while `whileStopping` happens. */
	const stopTimer = async (whileStopping: () => void = () => undefined) => {
		build({ running: true, lastLog: { id: 'log-1', isRunning: true } });
		const toggle = jest.fn().mockResolvedValue(undefined);
		const start$ = new BehaviorSubject(true);
		// As the component's own subscription does: a stopped timer holds no entry of a failed switch
		start$.pipe(filter((running) => !running)).subscribe(() => (component['_stoppedEntry'] = null));
		invoke.mockImplementation(async (channel: string) => {
			if (channel !== 'STOP_TIMER') {
				return undefined;
			}
			whileStopping();
			return timer;
		});
		Object.assign(component, {
			start$,
			_stoppedEntry: stopped,
			_switchStarts: 0,
			_toggle: toggle,
			_startMode: 'remote',
			timeTrackerStore: { ignition: jest.fn() }
		});

		await component.stopTimer(true);
		return toggle;
	};

	it('hands the stop the entry the switch stopped, which stopping the timer clears', async () => {
		const toggle = await stopTimer();

		expect(component['_stoppedEntry']).toBeNull();
		expect(toggle).toHaveBeenCalledWith(timer, true, stopped);
	});

	it('hands it no entry once a retried switch started the next entry while the stop waited', async () => {
		const toggle = await stopTimer(() => component['_switchStarted']());

		expect(toggle).toHaveBeenCalledWith(timer, true, null);
	});

	describe('a switch that ends after a stop landed', () => {
		const sessionLog = {
			current: { id: 'log-2', startedAt: '2026-12-21T10:01:00.000Z' },
			previous: { id: 'log-1', startedAt: '2026-12-21T10:00:00.000Z', stoppedAt: '2026-12-21T10:01:00.000Z' },
			result: undefined,
			params: {}
		};
		let ignition: jest.Mock;

		/** A switch that began in run 1 ends while the timer is in `run`. */
		const succeed = (run: number) => {
			build(null);
			ignition = jest.fn();
			Object.assign(component, {
				_run: run,
				_session: null,
				isProcessingEnabled: true,
				timeTrackerStore: { ignition }
			});
			component['_switchSucceeded'](sessionLog as never, null as never, 1);
		};

		it('releases the lock and reads as restarted when no stop landed', () => {
			succeed(1);

			expect(component.isProcessingEnabled).toBe(false);
			expect(ignition).toHaveBeenCalledWith({ state: IgnitionState.RESTARTED });
		});

		it('leaves the lock and the state of a stop that landed during the switch', () => {
			succeed(2);

			expect(component.isProcessingEnabled).toBe(true);
			expect(ignition).not.toHaveBeenCalled();
		});
	});

	it('counts a switch as started once the next entry starts, before the steps after it', async () => {
		build(null);
		let todayDone: (value?: unknown) => void = () => undefined;
		const toggleApiStart = jest.fn().mockResolvedValue({ id: 'log-2' });
		invoke.mockImplementation(async (channel: string) =>
			channel === 'CURRENT_TIMER' ? { id: 'timer-1', startedAt: '2026-12-21T10:00:00.000Z' } : null
		);
		Object.assign(component, {
			start$: new BehaviorSubject(true),
			_stoppedEntry: stopped,
			_switchStarts: 0,
			timeTrackerService: { toggleApiStop, toggleApiStart },
			teamSelectorService: { selectedId: null },
			getTodayTime: () => new Promise((resolve) => (todayDone = resolve)),
			updateTaskStatus: jest.fn().mockResolvedValue(undefined),
			updateOrganizationTeamEmployee: jest.fn().mockResolvedValue(undefined)
		});

		const switching = component['silentRestart']();
		// The next entry started; today's total is still being read
		await new Promise((resolve) => setTimeout(resolve, 0));

		expect(toggleApiStart).toHaveBeenCalledTimes(1);
		expect(toggleApiStop).not.toHaveBeenCalled();
		expect(component['_switchStarts']).toBe(1);
		expect(component['_stoppedEntry']).toBeNull();

		todayDone();
		await switching;
		expect(component['_switchStarts']).toBe(1);
	});
});

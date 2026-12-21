import { BehaviorSubject, Subject } from 'rxjs';
import { TimeTrackerComponent } from './time-tracker.component';
import { SettingsReads } from './timer-refresh';

/**
 * The timer reads the user with the organization's tracking settings, and falls back to the stored user when the
 * server cannot be reached. A read does not update the stored user, so once a read has applied newer settings (a
 * refresh that turned tracking off), the stored user is older than them and must not bring them back.
 *
 * The component's method runs on its prototype with the fields it uses, without rendering the template.
 */
describe('TimeTrackerComponent.setTimerDetails, settings applied before the timer went offline', () => {
	const user = (isTrackingEnabled: boolean) => ({
		id: 'user-1',
		employee: { isTrackingEnabled, organization: { id: 'organization-1', screenshotFrequency: 10 } }
	});
	const getUserDetail = jest.fn();
	const send = jest.fn();
	let isOffline$: BehaviorSubject<boolean>;
	let component: TimeTrackerComponent;

	beforeEach(() => {
		jest.clearAllMocks();
		jest.spyOn(console, 'log').mockImplementation(() => undefined);
		isOffline$ = new BehaviorSubject(false);
		component = Object.create(TimeTrackerComponent.prototype);
		Object.assign(component, {
			_settingsReads: new SettingsReads(),
			// Signed in while tracking was on
			_store: { organizationId: 'organization-1', user: user(true) },
			timeTrackerService: { getUserDetail },
			electronService: { ipcRenderer: { send } },
			_isOffline$: isOffline$,
			_permissions$: new Subject(),
			_weeklyLimit$: new BehaviorSubject(Infinity),
			userOrganization$: new BehaviorSubject({}),
			isTrackingEnabled: true
		});
	});

	afterEach(() => jest.restoreAllMocks());

	it('keeps tracking off after a refresh turned it off, when a tray start finds the timer offline', async () => {
		getUserDetail.mockResolvedValue(user(false));
		await component.setTimerDetails({ fresh: true, background: true });
		expect(component.isTrackingEnabled).toBe(false);

		// The tray's start reads the settings (not fresh) before it starts the timer
		isOffline$.next(true);
		await component.setTimerDetails();

		expect(component.isTrackingEnabled).toBe(false);
		expect(getUserDetail).toHaveBeenCalledTimes(1);
	});

	it('keeps them too when the server fails that read', async () => {
		getUserDetail.mockResolvedValueOnce(user(false)).mockRejectedValueOnce(new Error('Bad gateway'));
		await component.setTimerDetails({ fresh: true, background: true });

		await component.setTimerDetails();

		expect(component.isTrackingEnabled).toBe(false);
	});

	it('keeps them when a read that started while a fresh one was pending fails after that one applied', async () => {
		let applyFresh: (value: unknown) => void = () => undefined;
		let failOther: (error: Error) => void = () => undefined;
		getUserDetail
			.mockImplementationOnce(() => new Promise((resolve) => (applyFresh = resolve)))
			.mockImplementationOnce(() => new Promise((_, reject) => (failOther = reject)));
		const fresh = component.setTimerDetails({ fresh: true, background: true });
		const other = component.setTimerDetails();

		applyFresh(user(false));
		await fresh;
		failOther(new Error('Bad gateway'));
		await other;

		expect(component.isTrackingEnabled).toBe(false);
	});

	it('still shows or hides the always-on window by the kept settings for a read the user asked for', async () => {
		getUserDetail.mockResolvedValue(user(false));
		await component.setTimerDetails({ fresh: true, background: true });
		isOffline$.next(true);
		send.mockClear();

		await component.setTimerDetails({ background: true });
		expect(send).not.toHaveBeenCalled();

		await component.setTimerDetails();
		expect(send).toHaveBeenCalledWith('hide_ao');
	});

	it('still falls back to the stored user before any read has applied, as when the timer opens offline', async () => {
		component['_store'].user = user(false);
		isOffline$.next(true);

		await component.setTimerDetails();

		expect(component.isTrackingEnabled).toBe(false);
		expect(send).toHaveBeenCalledWith('hide_ao');
	});
});

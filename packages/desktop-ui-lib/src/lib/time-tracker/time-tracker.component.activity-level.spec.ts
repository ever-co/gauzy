import { TestBed } from '@angular/core/testing';
import { FeatureEnum, IFeatureOrganization } from '@gauzy/contracts';
import { BehaviorSubject, Subject } from 'rxjs';
import { Store } from '../services/store.service';
import { TimeTrackerComponent } from './time-tracker.component';
import { SettingsReads } from './timer-refresh';

/**
 * The organization's activity level setting: what the timer window tells the main process when it reads the user, and
 * what it sends for a time slot tracked without counts.
 *
 * The component's methods run on its prototype with the fields they use, without rendering the template.
 */
describe('TimeTrackerComponent, activity levels', () => {
	const feature = (isEnabled: boolean, organizationId?: string) =>
		({
			featureId: 'feature-1',
			feature: { code: FeatureEnum.FEATURE_TIME_TRACKING_CONTROLS },
			isEnabled,
			organizationId
		}) as IFeatureOrganization;
	const user = (measureActivityLevel: boolean, featureOrganizations?: IFeatureOrganization[]) => ({
		id: 'user-1',
		tenant: { id: 'tenant-1', ...(featureOrganizations && { featureOrganizations }) },
		employee: { id: 'employee-1', organization: { id: 'organization-1', measureActivityLevel } }
	});

	const getUserDetail = jest.fn();
	const pushToTimeSlot = jest.fn();
	const send = jest.fn();
	const log = { info: jest.fn(), error: jest.fn() };
	let isOffline$: BehaviorSubject<boolean>;
	let store: Store;
	let component: TimeTrackerComponent;

	beforeEach(() => {
		jest.clearAllMocks();
		jest.spyOn(console, 'log').mockImplementation(() => undefined);
		isOffline$ = new BehaviorSubject(false);
		store = TestBed.inject(Store);
		store.organizationId = 'organization-1';
		store.tenantId = 'tenant-1';
		component = Object.create(TimeTrackerComponent.prototype);
		Object.assign(component, {
			_settingsReads: new SettingsReads(),
			_store: store,
			timeTrackerService: { getUserDetail, pushToTimeSlot },
			electronService: { ipcRenderer: { send } },
			_loggerService: log,
			_auditLogService: { timeSlotLogInfo: jest.fn(), timeSlotLogError: jest.fn(), screenshotLogInfo: jest.fn() },
			_isOffline$: isOffline$,
			_permissions$: new Subject(),
			_weeklyLimit$: new BehaviorSubject(Infinity),
			userOrganization$: new BehaviorSubject({}),
			isTrackingEnabled: true
		});
	});

	afterEach(() => jest.restoreAllMocks());

	const sent = (channel: string) => send.mock.calls.filter(([name]) => name === channel).at(-1)?.[1];

	describe('what the main process is told', () => {
		const told = async (detail: unknown) => {
			getUserDetail.mockResolvedValue(detail);
			await component.setTimerDetails({ fresh: true });
			return sent('update_timer_auth_config');
		};

		it.each([
			['on, and the organization turned the measurement off', true, false, false],
			['on, and the organization measures activity levels', true, true, true],
			['off, whatever the organization has stored', false, false, true]
		])('with the controls %s', async (_label, isEnabled, stored, measureActivityLevel) => {
			expect(await told(user(stored, [feature(isEnabled)]))).toMatchObject({
				timeTrackingControls: isEnabled,
				measureActivityLevel
			});
		});

		it("follows the organization's own feature before the tenant's", async () => {
			expect(await told(user(false, [feature(false), feature(true, 'organization-1')]))).toMatchObject({
				timeTrackingControls: true,
				measureActivityLevel: false
			});
			expect(store.hasFeatureEnabled(FeatureEnum.FEATURE_TIME_TRACKING_CONTROLS)).toBe(true);

			expect(await told(user(false, [feature(true), feature(false, 'organization-1')]))).toMatchObject({
				timeTrackingControls: false,
				measureActivityLevel: true
			});
			expect(store.hasFeatureEnabled(FeatureEnum.FEATURE_TIME_TRACKING_CONTROLS)).toBe(false);
		});

		it('still applies the settings when a stored toggle has lost its feature', async () => {
			const orphan = { featureId: 'feature-2', feature: null, isEnabled: true } as IFeatureOrganization;

			expect(await told(user(false, [orphan, feature(true)]))).toMatchObject({
				allowScreenshotCapture: true,
				timeTrackingControls: true,
				measureActivityLevel: false
			});
		});

		it('says nothing when the features could not be read, so the last answer stays', async () => {
			const config = await told(user(false));

			expect(config).toHaveProperty('allowScreenshotCapture');
			expect(config).not.toHaveProperty('measureActivityLevel');
			expect(config).not.toHaveProperty('timeTrackingControls');
		});

		it('says nothing from the user stored at sign-in, which may be older than the last read', async () => {
			store.user = user(true, [feature(true)]) as never;
			isOffline$.next(true);

			await component.setTimerDetails();

			expect(sent('update_timer_auth_config')).toHaveProperty('allowScreenshotCapture');
			expect(sent('update_timer_auth_config')).not.toHaveProperty('measureActivityLevel');
		});
	});

	describe('a time slot', () => {
		const slot = {
			timerId: 7,
			duration: 600,
			startedAt: '2026-12-01T08:00:00Z',
			activities: [{ title: 'Editor' }]
		};
		const COUNTS = ['keyboard', 'mouse', 'overall'];

		it('tracked without counts is uploaded and kept locally without them', async () => {
			pushToTimeSlot.mockResolvedValue({ id: 'slot-1', timeLogs: [{ id: 'log-1' }] });

			await component.createTimeSlot({ ...slot, activityMeasured: false });

			const uploaded = pushToTimeSlot.mock.calls[0][0];
			expect(uploaded).toMatchObject({ duration: 600, activities: slot.activities });
			for (const count of [...COUNTS, 'activityMeasured']) {
				expect(uploaded).not.toHaveProperty(count);
				expect(sent('create-synced-interval')).not.toHaveProperty(count);
			}
		});

		it('tracked without counts is stored without them when the upload fails', async () => {
			pushToTimeSlot.mockRejectedValue(new Error('Offline'));
			jest.spyOn(component, 'takeScreenCapture').mockResolvedValue([]);
			await component.takeCaptureAndSendActivities({ ...slot, activityMeasured: false });

			const { params } = sent('failed_synced_timeslot');
			expect(params).toMatchObject({ duration: 600, activities: slot.activities });
			for (const count of COUNTS) {
				expect(params).not.toHaveProperty(count);
			}
		});

		it('tracked with counts is uploaded as before', async () => {
			pushToTimeSlot.mockResolvedValue({ id: 'slot-1', timeLogs: [{ id: 'log-1' }] });

			await component.createTimeSlot({ ...slot, keyboard: 120, mouse: 60, system: 180 });
			await component.createTimeSlot(slot);

			expect(pushToTimeSlot.mock.calls[0][0]).toMatchObject({ keyboard: 120, mouse: 60, overall: 180 });
			expect(pushToTimeSlot.mock.calls[1][0]).toMatchObject({ keyboard: 0, mouse: 0, overall: null });
		});
	});
});

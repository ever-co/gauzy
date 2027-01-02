// Must stay first: loads the entity graph before any module pulls an entity (see activity.controller.spec.ts).
import '../../core/entities/internal';

import { FeatureEnum } from '@gauzy/contracts';
import { ActivityMeasurementService, slotAsMeasured, withoutActivityValues } from './activity-measurement';

/**
 * An organization can stop measuring activity levels. The time its employees' clients upload is then stored as not
 * measured, without the keyboard, mouse or overall values an older client still sends.
 */
describe('slotAsMeasured', () => {
	const sent = () => ({
		duration: 600,
		keyboard: 12,
		mouse: 34,
		overall: 56,
		location: 7,
		kbMouseActivity: { keys: 12 },
		locationActivity: { moves: 7 }
	});

	it('stores the slot of an organization that does not measure without keyboard, mouse or overall values', () => {
		expect(slotAsMeasured(sent(), false)).toEqual({
			duration: 600,
			keyboard: 0,
			mouse: 0,
			overall: 0,
			location: 7,
			kbMouseActivity: null,
			locationActivity: { moves: 7 },
			activityMeasured: false
		});
	});

	it('leaves the slot of an organization that measures as it was sent', () => {
		expect(slotAsMeasured(sent(), true)).toEqual(sent());
	});
});

describe('withoutActivityValues', () => {
	it("takes an edit's activity values out and keeps its other changes", () => {
		const changes = { duration: 600, keyboard: 3, mouse: 4, overall: 5, kbMouseActivity: { keys: 3 }, location: 2 };

		expect(withoutActivityValues(changes)).toEqual({ duration: 600, location: 2 });
	});
});

describe('ActivityMeasurementService', () => {
	const service = (organization: unknown, controlsOn: boolean | null) => {
		const organizations = { findOne: jest.fn(async () => organization) };
		const features = controlsOn === null ? undefined : { isFeatureEnabled: jest.fn(async () => controlsOn) };
		const measurement = new ActivityMeasurementService(organizations as never, features as never);
		return { measurement, organizations, features };
	};

	it('tells that an organization which turned measurement off does not measure, with the controls on', async () => {
		const { measurement, organizations, features } = service({ id: 'org-1', measureActivityLevel: false }, true);

		expect(await measurement.measuresActivity('org-1', 'tenant-1')).toBe(false);
		expect(organizations.findOne).toHaveBeenCalledWith({
			where: { id: 'org-1', tenantId: 'tenant-1' },
			select: { id: true, measureActivityLevel: true }
		});
		expect(features.isFeatureEnabled).toHaveBeenCalledWith(FeatureEnum.FEATURE_TIME_TRACKING_CONTROLS);
	});

	it('measures while the controls are off, whatever the switch says', async () => {
		const { measurement } = service({ id: 'org-1', measureActivityLevel: false }, false);

		expect(await measurement.measuresActivity('org-1', 'tenant-1')).toBe(true);
	});

	it('measures with no feature service, as the controls are then off', async () => {
		const { measurement } = service({ id: 'org-1', measureActivityLevel: false }, null);

		expect(await measurement.measuresActivity('org-1', 'tenant-1')).toBe(true);
	});

	it('reads no feature for an organization that measures', async () => {
		const { measurement, features } = service({ id: 'org-1', measureActivityLevel: true }, true);

		expect(await measurement.measuresActivity('org-1', 'tenant-1')).toBe(true);
		expect(features.isFeatureEnabled).not.toHaveBeenCalled();
	});

	it('measures for an organization it cannot find', async () => {
		const { measurement } = service(null, true);

		expect(await measurement.measuresActivity('org-gone', 'tenant-1')).toBe(true);
	});

	it.each([
		[undefined, 'tenant-1'],
		['org-1', undefined]
	])(
		'measures without an organization or a tenant to read (%s, %s), reading nothing',
		async (organizationId, tenantId) => {
			const { measurement, organizations } = service({ id: 'org-1', measureActivityLevel: false }, true);

			expect(await measurement.measuresActivity(organizationId, tenantId)).toBe(true);
			expect(organizations.findOne).not.toHaveBeenCalled();
		}
	);
});

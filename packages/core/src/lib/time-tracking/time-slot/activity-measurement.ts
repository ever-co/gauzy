import { Injectable, Optional } from '@nestjs/common';
import { ID, ITimeSlot } from '@gauzy/contracts';
import { FeatureService } from '../../feature/feature.service';
import { TypeOrmOrganizationRepository } from '../../organization/repository/type-orm-organization.repository';
import { requirementsUnderControls } from '../time-log/organization-tracking-requirements';

/**
 * A slot's activity values: the keyboard and mouse input a client counts, their total, and the raw input events. The
 * movements a mobile app sends (`location`, `locationActivity`) are not keyboard or mouse input, and are kept.
 */
export const ACTIVITY_VALUES = ['keyboard', 'mouse', 'overall', 'kbMouseActivity'] as const;

/**
 * Stores a slot as its organization measures activity: unchanged where it measures activity levels; otherwise marked
 * not measured, with no keyboard, mouse or overall values, whatever a client sent. The slot is changed in place.
 *
 * @param slot The slot to store.
 * @param measures Whether its organization measures activity levels.
 * @returns The slot.
 */
export function slotAsMeasured<T extends Partial<ITimeSlot>>(slot: T, measures: boolean): T {
	if (measures) {
		return slot;
	}
	return Object.assign(slot, { keyboard: 0, mouse: 0, overall: 0, kbMouseActivity: null, activityMeasured: false });
}

/**
 * Takes the activity values out of an edit, in place: an edit adds none to a slot stored without them, nor while its
 * organization does not measure activity levels. The values a slot holds already are kept.
 *
 * @param changes The edit's changes.
 * @returns The changes.
 */
export function withoutActivityValues<T extends Partial<ITimeSlot>>(changes: T): T {
	for (const field of ACTIVITY_VALUES) {
		delete changes[field];
	}
	return changes;
}

/**
 * Tells whether an organization measures activity levels, for the slots its employees' clients send.
 */
@Injectable()
export class ActivityMeasurementService {
	constructor(
		private readonly _organizations: TypeOrmOrganizationRepository,
		@Optional() private readonly _features?: FeatureService
	) {}

	/**
	 * Whether the organization measures activity levels: its "Measure activity levels" switch, which counts only while
	 * the time tracking controls are on. An organization that cannot be read measures, as every one did before.
	 *
	 * @param organizationId The organization.
	 * @param tenantId Its tenant.
	 */
	async measuresActivity(organizationId: ID | undefined, tenantId: ID | undefined): Promise<boolean> {
		if (!organizationId || !tenantId) {
			return true;
		}
		const organization = await this._organizations.findOne({
			where: { id: organizationId, tenantId },
			select: { id: true, measureActivityLevel: true }
		});
		const requirements = await requirementsUnderControls(organization ?? undefined, this._features);
		return requirements?.measureActivityLevel !== false;
	}
}

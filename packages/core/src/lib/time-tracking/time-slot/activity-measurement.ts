import { Injectable, Logger, Optional } from '@nestjs/common';
import { FeatureEnum, IActivity, ID, ITimeSlot } from '@gauzy/contracts';
import { getORMType, MultiORM, MultiORMEnum } from '../../core/utils';
import { FeatureService } from '../../feature/feature.service';
import { MikroOrmOrganizationRepository } from '../../organization/repository/mikro-orm-organization.repository';
import { TypeOrmOrganizationRepository } from '../../organization/repository/type-orm-organization.repository';

/** The organization a time slot belongs to, and its tenant. */
export type ITimeSlotOrganization = Pick<ITimeSlot, 'tenantId' | 'organizationId'>;

/** What a time slot holds of the keyboard and the mouse. */
export type ITimeSlotActivityValues = Pick<ITimeSlot, 'keyboard' | 'mouse' | 'overall' | 'kbMouseActivity'>;

/** A time slot whose activity was not measured: no counts, no raw keyboard and mouse data, and the mark that says so. */
const NOT_MEASURED: Readonly<ITimeSlotActivityValues & Pick<ITimeSlot, 'activityMeasured'>> = Object.freeze({
	keyboard: 0,
	mouse: 0,
	overall: 0,
	kbMouseActivity: null,
	activityMeasured: false
});

/**
 * Whether a count, as sent, is a number above zero, or one written as text. The body of a new slot is not validated:
 * anything else counts nothing, and is not turned into a number, which throws for some objects.
 */
function isAboveZero(count: unknown): boolean {
	return (typeof count === 'number' || typeof count === 'string') && Number(count) > 0;
}

/**
 * How many activity values a slot carries: each count above zero, and the raw keyboard and mouse data.
 *
 * @param slot The slot, as sent.
 */
export function countActivityValues(slot: Partial<ITimeSlotActivityValues>): number {
	const counts = [slot.keyboard, slot.mouse, slot.overall].filter(isAboveZero);
	return counts.length + (slot.kbMouseActivity ? 1 : 0);
}

/**
 * What the agent app records of the keyboard and the mouse: the keys pressed, the clicks and the movements. It sends
 * them beside the apps and pages used, as an activity of their own whose `metaData` holds these fields.
 */
const INPUT_RECORD_FIELDS = [
	'kbPressCount',
	'kbSequence',
	'mouseLeftClickCount',
	'mouseRightClickCount',
	'mouseMovementsCount',
	'mouseEvents'
] as const;

/**
 * Whether an activity is a record of the keyboard and the mouse, not an app or a page used. Told by what it holds, as
 * its title is the client's to choose.
 *
 * @param activity The activity, as sent: its `metaData` is an object, a list of them, or either as JSON text.
 */
export function isInputRecord(activity: Pick<IActivity, 'metaData'> | null | undefined): boolean {
	const records = [parseMetaData(activity?.metaData)].flat() as Array<Record<string, unknown> | null | undefined>;
	return records.some((record) => INPUT_RECORD_FIELDS.some((field) => record?.[field] !== undefined));
}

/** An activity's `metaData` as sent, read from its text when it is one; nothing for a text that is not JSON. */
function parseMetaData(metaData: IActivity['metaData']): unknown {
	if (typeof metaData !== 'string') {
		return metaData;
	}
	try {
		return JSON.parse(metaData);
	} catch {
		return undefined;
	}
}

/**
 * The mark of the slot that several slots are merged into: "not measured" only when every one of them is. With one
 * measured slot among them, the merged slot is measured, and keeps the counts it has.
 *
 * @param slots The slots merged.
 * @returns The mark to store, or nothing when no slot carries one, so that slots written without the switch merge as
 * they always did.
 */
export function mergedActivityMark(slots: ReadonlyArray<Partial<ITimeSlot>>): Pick<ITimeSlot, 'activityMeasured'> {
	const measured = slots.filter((slot) => slot.activityMeasured !== false);
	if (measured.length === slots.length) {
		return {};
	}
	return { activityMeasured: measured.length === 0 ? false : null };
}

/**
 * Keeps keyboard and mouse activity out of the time slots of an organization that does not measure it, whatever the
 * client sends and whatever its version: the time, the screenshots and the apps and pages used are stored as sent.
 */
@Injectable()
export class ActivityMeasurement {
	private readonly logger = new Logger(ActivityMeasurement.name);
	protected ormType: MultiORM = getORMType();

	constructor(
		private readonly typeOrmOrganizationRepository: TypeOrmOrganizationRepository,
		private readonly mikroOrmOrganizationRepository: MikroOrmOrganizationRepository,
		// Tells whether the time tracking controls are on; built without it, every organization measures activity.
		@Optional() private readonly features?: FeatureService
	) {}

	/**
	 * Empties the activity of slots about to be written, and marks them as not measured, when their organization does
	 * not measure activity levels. The activities a slot brings along are stored with it, so the records of the keyboard
	 * and the mouse are left out of them. The slots are changed in place; they are left alone in every other organization.
	 *
	 * @param slots The slots of one write, all of one organization.
	 * @param organization The organization they belong to, not the one the request works in.
	 */
	public async discardUnmeasured(
		slots: Array<Partial<ITimeSlot>>,
		{ tenantId, organizationId }: ITimeSlotOrganization
	): Promise<void> {
		if (slots.length === 0 || (await this.isMeasuredIn(tenantId, organizationId))) {
			return;
		}
		let discarded = 0;
		for (const slot of slots) {
			discarded += countActivityValues(slot);
			Object.assign(slot, NOT_MEASURED);
			if (Array.isArray(slot.activities)) {
				const kept = slot.activities.filter((activity) => !isInputRecord(activity));
				discarded += slot.activities.length - kept.length;
				slot.activities = kept;
			}
		}
		this.logDiscarded(discarded, organizationId);
	}

	/**
	 * The activities of one write without the records of the keyboard and the mouse, when their organization does not
	 * measure activity levels; all of them in every other organization. The apps and pages used are always kept. The
	 * organization is read only when there is such a record.
	 *
	 * @param activities The activities, as sent, all of one organization.
	 * @param organization The organization they are filed under, not the one the request works in.
	 */
	public async withoutInputRecords<T extends Pick<IActivity, 'metaData'>>(
		activities: T[],
		{ tenantId, organizationId }: ITimeSlotOrganization
	): Promise<T[]> {
		const kept = activities.filter((activity) => !isInputRecord(activity));
		const discarded = activities.length - kept.length;
		if (discarded === 0 || (await this.isMeasuredIn(tenantId, organizationId))) {
			return activities;
		}
		this.logDiscarded(discarded, organizationId);
		return kept;
	}

	/** Says how many values were discarded for an organization, never the values or whose they are. */
	private logDiscarded(discarded: number, organizationId: ID | undefined): void {
		if (discarded > 0) {
			this.logger.log(
				`Discarded ${discarded} keyboard and mouse activity value(s) sent for organization ${organizationId}, which does not measure activity levels`
			);
		}
	}

	/**
	 * Whether an organization measures activity levels. The switch counts only while the time tracking controls are on,
	 * and the feature is read only when the switch is off (as `requirementsUnderControls` reads the other switches).
	 */
	private async isMeasuredIn(tenantId: ID | undefined, organizationId: ID | undefined): Promise<boolean> {
		// Without either there is no organization to ask, and an empty condition would match any organization's row
		if (!tenantId || !organizationId) {
			return true;
		}
		if ((await this.readSwitch(tenantId, organizationId)) !== false) {
			return true;
		}
		const controlsOn = await this.features?.isFeatureEnabledIn(FeatureEnum.FEATURE_TIME_TRACKING_CONTROLS, {
			tenantId,
			organizationId
		});
		return controlsOn !== true;
	}

	/** The organization's stored switch, or nothing when the tenant has no such organization. */
	private async readSwitch(tenantId: ID, organizationId: ID): Promise<boolean | undefined> {
		switch (this.ormType) {
			case MultiORMEnum.MikroORM: {
				// Read apart from the identity map, which would keep the partly loaded organization for the request
				const organization = await this.mikroOrmOrganizationRepository.findOne(
					{ id: organizationId, tenantId },
					{ fields: ['id', 'measureActivityLevel'], disableIdentityMap: true }
				);
				return organization?.measureActivityLevel;
			}
			case MultiORMEnum.TypeORM:
			default: {
				const organization = await this.typeOrmOrganizationRepository.findOne({
					where: { id: organizationId, tenantId },
					select: { id: true, measureActivityLevel: true },
					loadEagerRelations: false
				});
				return organization?.measureActivityLevel;
			}
		}
	}
}

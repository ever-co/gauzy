import { Injectable, Logger, Optional } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
	ActionTypeEnum,
	ActorTypeEnum,
	BaseEntityEnum,
	FeatureEnum,
	ID,
	IOrganization,
	IOutboxWriteInput
} from '@gauzy/contracts';
import { activityLogUpdatedFieldsAndValues } from '../activity-log/activity-log.helper';
import { ActivityLogService } from '../activity-log/activity-log.service';
import { RequestContext } from '../core/context';
import { runOutsideOrganizationBoundary } from '../core/crud/organization-boundary';
import { EventOutboxService } from '../event-outbox/event-outbox.service';
import { FeatureService } from '../feature/feature.service';
import { appendInTransactionOfItsOwn } from '../time-tracking/time-tracking-events';

/** The tracking settings of an organization changed: a running timer reads them again. */
export const ORGANIZATION_TRACKING_SETTINGS_CHANGED = 'organization.tracking_settings.changed';

/** The aggregate the `organization.*` outbox rows are written under. */
export const ORGANIZATION_AGGREGATE_TYPE = 'ORGANIZATION';

/**
 * The time tracking controls: each change of one is kept in the organization's activity log, with the value before
 * and the value after.
 */
export const TIME_TRACKING_CONTROLS = ['timeFollowsTaskProject', 'allowWebTimer', 'measureActivityLevel'] as const;

/**
 * The settings the desktop timer reads from the organization. Keyboard and mouse tracking and the displays captured
 * are not among them: it reads those from the employee.
 */
export const TRACKING_SETTINGS = [
	...TIME_TRACKING_CONTROLS,
	'requireReason',
	'requireDescription',
	'requireProject',
	'requireTask',
	'requireClient',
	'requireTeam',
	'allowTrackInactivity',
	'inactivityTimeLimit',
	'activityProofDuration',
	'isRemoveIdleTime',
	'allowScreenshotCapture',
	'screenshotFrequency',
	'randomScreenshot',
	'trackOnSleep',
	'enforced'
] as const;

export type TrackingSetting = (typeof TRACKING_SETTINGS)[number];

/** An organization's tracking settings, all of them or the ones a save writes. */
export type ITrackingSettings = Partial<Pick<IOrganization, TrackingSetting>>;

/** The organization a change is recorded for. */
export type ITrackingSettingsOwner = Pick<IOrganization, 'id' | 'name' | 'tenantId'>;

/** The tracking settings a save changed, each with its value before and after. Empty when it changed none. */
export interface ITrackingSettingsChange {
	readonly before: ITrackingSettings;
	readonly after: ITrackingSettings;
}

/**
 * Whether a setting keeps its value. A switch never set reads as off, and a number compares as a number: a numeric
 * column comes back from PostgreSQL as a string.
 *
 * @param before The value stored.
 * @param after The value written.
 */
function isSameValue(before: unknown, after: unknown): boolean {
	if (typeof before === 'boolean' || typeof after === 'boolean') {
		return Boolean(before) === Boolean(after);
	}
	if (before === null || before === undefined || after === null) {
		return (before ?? null) === after;
	}
	return Number(before) === Number(after);
}

/**
 * The tracking settings a save changes. Computed before the save, while the stored values are still the old ones.
 *
 * @param stored The organization as stored.
 * @param written What the save writes: a setting it does not carry is not changed.
 */
export function trackingSettingsChange(stored: ITrackingSettings, written: ITrackingSettings): ITrackingSettingsChange {
	const changed = TRACKING_SETTINGS.filter(
		(setting) => written[setting] !== undefined && !isSameValue(stored[setting], written[setting])
	);
	const valuesOf = (settings: ITrackingSettings): ITrackingSettings =>
		Object.fromEntries(changed.map((setting) => [setting, settings[setting] ?? null]));

	return { before: valuesOf(stored), after: valuesOf(written) };
}

/**
 * What a save writes, without the tracking settings it sends back as they are stored. The settings page sends every
 * setting with each save, so one that raced a save changing a setting would otherwise put the old value back, with no
 * record of it. A setting that was never stored is still written.
 *
 * @param stored The organization as stored.
 * @param written What the save was asked to write.
 */
export function withoutUnchangedTrackingSettings<T extends ITrackingSettings>(
	stored: ITrackingSettings,
	written: T
): T {
	const kept = { ...written };
	for (const setting of TRACKING_SETTINGS) {
		if ((stored[setting] ?? null) !== null && isSameValue(stored[setting], written[setting])) {
			delete kept[setting];
		}
	}
	return kept;
}

/**
 * The outbox row of one save that changed tracking settings. It carries the names of the settings and never their
 * values: whoever receives it reads the organization again.
 *
 * @param organization The organization, and its tenant.
 * @param changedFields The names of the settings changed.
 */
export function trackingSettingsChangedInput(
	{ id: organizationId, tenantId }: { id?: ID; tenantId?: ID },
	changedFields: readonly string[]
): IOutboxWriteInput {
	return {
		name: ORGANIZATION_TRACKING_SETTINGS_CHANGED,
		aggregateType: ORGANIZATION_AGGREGATE_TYPE,
		aggregateId: organizationId,
		data: { tenantId, organizationId, changedFields: [...changedFields] },
		tenantId,
		organizationId
	};
}

/**
 * Records a saved change of an organization's tracking settings: one activity log entry for the time tracking
 * controls it changed, and one `organization.tracking_settings.changed` event for all the tracking settings it
 * changed.
 *
 * The event is appended only while the time tracking controls are on for the organization. The activity log entry is
 * the record of a change that was made, so it is written whenever one of the controls changed.
 *
 * Both are written after the save and neither can undo it: one that fails is logged, and does not stop the other.
 *
 * The log entry names the user account in `data.changedByUserId` as well: MikroORM does not store `createdByUserId`,
 * and an administrator may have no employee record.
 */
@Injectable()
export class TrackingSettingsChangeRecorder {
	private readonly logger = new Logger(TrackingSettingsChangeRecorder.name);

	constructor(
		private readonly activityLogService: ActivityLogService,
		private readonly featureService: FeatureService,
		private readonly outbox: EventOutboxService,
		@Optional() private readonly dataSource?: DataSource
	) {}

	/**
	 * Records a change that is already saved. Never throws, and reads and writes nothing when nothing changed.
	 *
	 * @param organization The organization that was saved.
	 * @param change The tracking settings the save changed (see {@link trackingSettingsChange}).
	 */
	async record(organization: ITrackingSettingsOwner, change: ITrackingSettingsChange): Promise<void> {
		await this.logControlsChange(organization, change);
		await this.appendSettingsChanged(organization, Object.keys(change.after));
	}

	/**
	 * Adds the time tracking controls a save changed to the organization's activity log, in one entry. Written outside
	 * the caller's organization boundary: the save it records was allowed, also in an organization other than the one
	 * the caller is signed in to.
	 */
	private async logControlsChange(organization: ITrackingSettingsOwner, change: ITrackingSettingsChange) {
		const controlsOf = (settings: ITrackingSettings): ITrackingSettings =>
			Object.fromEntries(
				TIME_TRACKING_CONTROLS.filter((control) => control in settings).map((control) => [
					control,
					settings[control]
				])
			);
		const { updatedFields, previousValues, updatedValues } = activityLogUpdatedFieldsAndValues(
			controlsOf(change.before),
			controlsOf(change.after)
		);
		if (updatedFields.length === 0) {
			return;
		}

		const { id: organizationId, name, tenantId } = organization;
		try {
			await runOutsideOrganizationBoundary(() =>
				this.activityLogService.create({
					entity: BaseEntityEnum.Organization,
					entityId: organizationId,
					action: ActionTypeEnum.Updated,
					actorType: ActorTypeEnum.User,
					description: `${name}: time tracking controls changed (${updatedFields.join(', ')})`,
					updatedFields,
					previousValues,
					updatedValues,
					data: { changedByUserId: RequestContext.currentUserId() },
					organizationId,
					tenantId
				})
			);
		} catch (error) {
			this.logger.error(
				`Could not add the change of ${updatedFields.join(', ')} to the activity log of organization ${organizationId}: ${
					(error as Error)?.message
				}`
			);
		}
	}

	/** Appends the event of the tracking settings a save changed, while the time tracking controls are on. */
	private async appendSettingsChanged(organization: ITrackingSettingsOwner, changedFields: readonly string[]) {
		if (changedFields.length === 0) {
			return;
		}

		const { id: organizationId, tenantId } = organization;
		try {
			const controlsOn = await this.featureService.isFeatureEnabledIn(
				FeatureEnum.FEATURE_TIME_TRACKING_CONTROLS,
				{ tenantId, organizationId }
			);
			if (!controlsOn) {
				return;
			}
			await appendInTransactionOfItsOwn(this.outbox, this.dataSource, [
				trackingSettingsChangedInput(organization, changedFields)
			]);
		} catch (error) {
			this.logger.error(
				`The ${ORGANIZATION_TRACKING_SETTINGS_CHANGED} event of organization ${organizationId} was not written: ${
					(error as Error)?.message
				}`
			);
		}
	}
}

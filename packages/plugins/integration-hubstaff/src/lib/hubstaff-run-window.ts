import { BadRequestException } from '@nestjs/common';
import { HubstaffSyncMode, IHubstaffSyncState } from '@gauzy/contracts';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** The longest range one run imports, in days: about three months. */
export const HUBSTAFF_RUN_MAX_DAYS = 92;

/** What a run reads: its days, and whether it reads the tasks of every project. */
export interface IHubstaffRunWindow {
	/** The first day of the time read, `YYYY-MM-DD`. */
	start: string;
	/** The last day of the time read, `YYYY-MM-DD`. */
	end: string;
	/**
	 * A full run reads the tasks of every project. A run of changes reads those of the projects new in Hubstaff and of
	 * the projects someone worked on in its days.
	 */
	full: boolean;
}

/** What a person asked of a run, its range checked. */
export interface IHubstaffRunAsked {
	/** The Hubstaff organization read: a connection's progress belongs to one. */
	hubstaffOrganizationId?: string;
	start?: string;
	end?: string;
	full?: boolean;
}

/** The state a run's window is planned from. */
export type HubstaffRunWindowState = Pick<
	IHubstaffSyncState,
	'syncMode' | 'updateMarginHours' | 'fullRunEveryDays' | 'timeWatermark' | 'lastFullRunAt' | 'hubstaffOrganizationId'
>;

/** How far a connection's runs read one Hubstaff organization: instants, none when nothing was read. */
export interface IHubstaffRunProgress {
	watermark?: number;
	lastFull?: number;
}

/** What a run that succeeded leaves on its connection. */
export interface IHubstaffRunEnd {
	/** The end of the time it read. */
	watermark: Date;
	/** Its start, for a full run that read up to that day. */
	fullRunAt?: Date;
	/** The Hubstaff organization it read: the progress is that organization's. */
	hubstaffOrganizationId: string;
	/** The run: only the connection's latest run replaces another Hubstaff organization's progress. */
	runId?: string;
}

/**
 * A connection's progress for one Hubstaff organization. A connection may read more than one; its progress is that
 * of the organization its last run that succeeded read, and another organization has none yet.
 */
export function progressOf(
	state: Pick<IHubstaffSyncState, 'timeWatermark' | 'lastFullRunAt' | 'hubstaffOrganizationId'>,
	hubstaffOrganizationId?: string
): IHubstaffRunProgress {
	if (
		state.hubstaffOrganizationId &&
		hubstaffOrganizationId &&
		state.hubstaffOrganizationId !== hubstaffOrganizationId
	) {
		return {};
	}
	return { watermark: instantOf(state.timeWatermark), lastFull: instantOf(state.lastFullRunAt) };
}

/** The UTC day of an instant, `YYYY-MM-DD`. */
export function utcDayOf(at: number): string {
	return new Date(at).toISOString().slice(0, 10);
}

/** The instant a day starts, UTC. */
export function startOfDay(day: string): number {
	return Date.parse(`${day}T00:00:00Z`);
}

/**
 * The days a run reads, and whether it is full:
 *
 * - in "everything in the range", the days asked, every project's tasks;
 * - in "changes since the last run", a run is full when asked to be, when the connection never finished a run, or when
 *   its last full run is older than the full-run interval. It reads the days asked, if any; otherwise from the end of
 *   the last run that succeeded (for a full run, from its last full run) less the margin, up to today, at most
 *   {@link HUBSTAFF_RUN_MAX_DAYS} days back. When the end of the last run is older than that, the run catches up
 *   instead: it reads the {@link HUBSTAFF_RUN_MAX_DAYS} days from there, and the next run goes on where it stopped, so
 *   no day is left unread and the progress moves on with each run.
 *
 * @throws BadRequestException when the run needs days and none were asked: in "everything in the range", and for the
 * first run of a connection in "changes since the last run".
 */
export function planRunWindow(
	state: HubstaffRunWindowState,
	asked: IHubstaffRunAsked,
	now: number
): IHubstaffRunWindow {
	const range = asked.start && asked.end ? { start: asked.start, end: asked.end } : undefined;
	if (state.syncMode !== HubstaffSyncMode.CHANGES) {
		if (!range) {
			throw new BadRequestException('start and end are needed: this connection imports the range it is given');
		}
		return { ...range, full: true };
	}

	const { watermark, lastFull } = progressOf(state, asked.hubstaffOrganizationId);
	const full =
		asked.full === true ||
		watermark === undefined ||
		lastFull === undefined ||
		now - lastFull >= state.fullRunEveryDays * DAY_MS;
	if (range) {
		return { ...range, full };
	}

	const since = full ? (lastFull ?? watermark) : watermark;
	if (since === undefined) {
		throw new BadRequestException('start and end are needed: this connection has not finished a run yet');
	}
	const end = utcDayOf(now);
	const earliest = startOfDay(end) - (HUBSTAFF_RUN_MAX_DAYS - 1) * DAY_MS;
	const margin = state.updateMarginHours * HOUR_MS;
	if (watermark !== undefined && watermark - margin < earliest) {
		// Days since the last run's end that one run may not read: a run of them, from that end, then the next
		const from = startOfDay(utcDayOf(watermark - margin));
		return {
			start: utcDayOf(from),
			end: utcDayOf(Math.min(from + (HUBSTAFF_RUN_MAX_DAYS - 1) * DAY_MS, now)),
			full
		};
	}
	const start = utcDayOf(Math.max(Math.min(since - margin, now), earliest));
	return { start, end, full };
}

/**
 * What a run that succeeded leaves on its connection: the end of the time it read (the moment it started, when it
 * read up to that day), and, for a full run that read up to that day, the moment of its last full run.
 *
 * A run leaves nothing when its days would carry the progress over days nobody read: days that start after the
 * moment it started, or after the progress it would continue (a run of changes would not read the days between).
 * The progress of another Hubstaff organization is not continued but replaced.
 *
 * @param state The connection's state when the run ends.
 */
export function runEndOf(
	window: IHubstaffRunWindow,
	startedAt: number,
	hubstaffOrganizationId: string,
	state: Pick<IHubstaffSyncState, 'timeWatermark' | 'lastFullRunAt' | 'hubstaffOrganizationId'>
): IHubstaffRunEnd | undefined {
	const from = startOfDay(window.start);
	const { watermark } = progressOf(state, hubstaffOrganizationId);
	if (from > startedAt || (watermark !== undefined && from > watermark)) {
		return undefined;
	}
	const endOfWindow = startOfDay(window.end) + DAY_MS;
	const readToStart = endOfWindow > startedAt;
	return {
		watermark: new Date(Math.min(endOfWindow, startedAt)),
		...(window.full && readToStart ? { fullRunAt: new Date(startedAt) } : {}),
		hubstaffOrganizationId
	};
}

/**
 * Since when a run of changes counts a project as new, and reads its tasks: the first day it reads, or the end of the
 * progress it continues if that is earlier. A project first imported by a run that then failed is new to the next one.
 */
export function newProjectsSince(window: Pick<IHubstaffRunWindow, 'start'>, progress: IHubstaffRunProgress): Date {
	return new Date(Math.min(startOfDay(window.start), progress.watermark ?? Infinity));
}

function instantOf(value: Date | string | null | undefined): number | undefined {
	if (value === null || value === undefined) {
		return undefined;
	}
	const at = new Date(value).getTime();
	return Number.isNaN(at) ? undefined : at;
}

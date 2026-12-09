import {
	GoalLevelEnum,
	ID,
	IEmployee,
	IGoal,
	IGoalTimeFrame,
	IKeyResult,
	KeyResultTypeEnum,
	KeyResultUpdateStatusEnum
} from '@gauzy/contracts';
import { GoalService, GoalSettingsService } from '@gauzy/ui-core/core';
import { IRecordViewScope } from '@gauzy/ui-core/shared';
import { clampPercent, elapsedPercent, isComplete, keyResultRow, objectiveRow, summarizeGoals } from '../../goals/goal-rows';
import { enumKey, formatValue } from '../goal-settings-format';
import { goalsOfTimeFrame, ITimeFrameWithGoals } from '../goal-settings-record-view';

/** How many of the other time frames the page lists. */
export const OTHER_TIME_FRAMES_SHOWN = 5;

/** What the page reads of the objectives: who owns them, and their key results with the units of their KPIs. */
const GOAL_RELATIONS = [
	'keyResults',
	'keyResults.owner',
	'keyResults.owner.user',
	'keyResults.kpi',
	'ownerEmployee',
	'ownerEmployee.user',
	'ownerTeam'
];

/** The key of a reported status, under `KEY_RESULT_PAGE.UPDATE.STATUS`. */
export type ReportedStatus = keyof typeof KeyResultUpdateStatusEnum;

/** A key result of an objective, as the page's table lists it. */
export interface ITimeFrameKeyResultRow {
	id: ID;
	name: string;
	owner: string;
	/** i18n key of its type. */
	typeKey: string | null;
	/** Where it stands and where it is headed, `null` when it is either done or not. */
	current: string | null;
	target: string | null;
	status: ReportedStatus;
	progress: number;
	/** The progress a steady pace would have reached by now. */
	expected: number | null;
}

/** How far along an objective is, by its progress before it is rounded. */
export type GoalState = 'COMPLETED' | 'IN_PROGRESS' | 'NOT_STARTED';

/** An objective due in the time frame, as the page's table lists it. */
export interface ITimeFrameGoalRow {
	id: ID;
	name: string;
	owner: string;
	/** i18n key of its level. */
	levelKey: string | null;
	/** Key results that are complete. */
	done: number;
	status: ReportedStatus;
	state: GoalState;
	progress: number;
	expected: number | null;
	keyResults: ITimeFrameKeyResultRow[];
}

/** How far along the time frame is, against how much of it has passed. */
export interface ITimeFramePace {
	/** The average progress of its objectives, `null` without any. */
	progress: number | null;
	/** How much of it has passed. */
	elapsed: number | null;
	/** Where a steady pace would be by now, `null` once everything is complete or without objectives. */
	expected: number | null;
	/** Percentage points ahead of that pace, negative when behind it. */
	lead: number | null;
}

/** A count and the i18n key of what it counts. */
export interface ITimeFrameCount {
	labelKey: string;
	count: number;
}

/** A status' count of key results. */
export interface IStatusCount {
	status: ReportedStatus;
	count: number;
}

/** Another time frame of the organization. */
export interface IOtherTimeFrame {
	id: ID;
	name: string;
	startDate: Date;
	endDate: Date;
	/** How many objectives are due in it, `null` when they could not be read. */
	goals: number | null;
	progress: number | null;
	expected: number | null;
}

/** The organization's time frames, by start date, each with its objectives (`null` when they could not be read). */
export async function loadTimeFrames(
	goalSettingsService: Pick<GoalSettingsService, 'getAllTimeFrames'>,
	goalService: Pick<GoalService, 'getAllGoals'>,
	{ organizationId, tenantId }: IRecordViewScope
): Promise<ITimeFrameWithGoals[]> {
	const [{ items }, goals] = await Promise.all([
		goalSettingsService.getAllTimeFrames({ organization: { id: organizationId }, tenantId } as any),
		// Without its objectives a time frame is still worth showing.
		goalService
			.getAllGoals(GOAL_RELATIONS, { organizationId, tenantId })
			.then((response) => response.items)
			.catch((): null => null)
	]);
	return (items ?? [])
		.map((timeFrame) => ({ ...timeFrame, goals: goalsOfTimeFrame(timeFrame, goals) }))
		.sort((a, b) => timeOf(a.startDate) - timeOf(b.startDate));
}

function timeOf(date: Date): number {
	return date ? new Date(date).getTime() : 0;
}

function employeeName(employee?: IEmployee): string {
	return employee?.user?.name || employee?.fullName || '';
}

/** A reported status; one never reported reads as none. */
function reportedStatus(status: string | null | undefined): ReportedStatus {
	const statuses = Object.keys(KeyResultUpdateStatusEnum) as ReportedStatus[];
	return statuses.find((key) => KeyResultUpdateStatusEnum[key] === status) ?? 'NONE';
}

/** A key result with how far along it is; nothing is expected of it by now without its time frame. */
export function buildKeyResultRow(
	keyResult: IKeyResult,
	timeFrame: IGoalTimeFrame | undefined,
	locale: string
): ITimeFrameKeyResultRow {
	const { value, status, expected } = keyResultRow(keyResult, timeFrame);
	return {
		id: keyResult.id,
		name: keyResult.name,
		owner: employeeName(keyResult.owner),
		typeKey: enumKey(keyResult.type, KeyResultTypeEnum, 'KEY_RESULT_PAGE.TYPE'),
		current: value ? formatValue(value.current, null, locale) : null,
		target: value ? formatValue(value.target, value.unit, locale) : null,
		status: reportedStatus(status),
		progress: clampPercent(keyResult.progress),
		expected
	};
}

function goalState(progress: number): GoalState {
	if (isComplete(progress)) {
		return 'COMPLETED';
	}
	return Number(progress) > 0 ? 'IN_PROGRESS' : 'NOT_STARTED';
}

/** The objectives due in the time frame, each with its key results. */
export function buildGoalRows(
	timeFrame: ITimeFrameWithGoals,
	organizationName: string,
	locale: string
): ITimeFrameGoalRow[] {
	return (timeFrame.goals ?? []).map((goal: IGoal) => {
		const { status, keyResults, expected } = objectiveRow(goal, timeFrame);
		return {
			id: goal.id,
			name: goal.name,
			owner: employeeName(goal.ownerEmployee) || goal.ownerTeam?.name || organizationName,
			levelKey: enumKey(goal.level, GoalLevelEnum, 'GOALS_PAGE.LEVELS'),
			done: keyResults.done,
			status: reportedStatus(status),
			state: goalState(goal.progress),
			progress: clampPercent(goal.progress),
			expected,
			keyResults: (goal.keyResults ?? []).map((keyResult) => buildKeyResultRow(keyResult, timeFrame, locale))
		};
	});
}

/** How far along the time frame is, against how much of it has passed. */
export function paceOf(timeFrame: ITimeFrameWithGoals, now = new Date()): ITimeFramePace {
	const { progress } = summarizeGoals(timeFrame.goals);
	const elapsed = elapsedPercent(timeFrame.startDate, timeFrame.endDate, now);
	const expected = progress === null || progress === 100 ? null : elapsed;
	return { progress, elapsed, expected, lead: expected === null ? null : progress - expected };
}

/** The objectives by how far along they are: complete, under way, not started. */
export function countGoalStates(rows: Pick<ITimeFrameGoalRow, 'state'>[]): ITimeFrameCount[] {
	const states: GoalState[] = ['COMPLETED', 'IN_PROGRESS', 'NOT_STARTED'];
	return states.map((state) => ({
		labelKey: `GOALS_PAGE.TIME_FRAME_VIEW.${state}`,
		count: rows.filter((row) => row.state === state).length
	}));
}

/** The key results by the status they were last reported with. */
export function countStatuses(keyResults: Pick<ITimeFrameKeyResultRow, 'status'>[]): IStatusCount[] {
	return (Object.keys(KeyResultUpdateStatusEnum) as ReportedStatus[]).map((status) => ({
		status,
		count: keyResults.filter((keyResult) => keyResult.status === status).length
	}));
}

/** The other time frames, the latest first. */
export function otherTimeFrames(id: ID, timeFrames: ITimeFrameWithGoals[]): IOtherTimeFrame[] {
	return timeFrames
		.filter((timeFrame) => timeFrame.id !== id)
		.sort((a, b) => timeOf(b.startDate) - timeOf(a.startDate))
		.map((timeFrame) => {
			const { progress, expected } = paceOf(timeFrame);
			return {
				id: timeFrame.id,
				name: timeFrame.name,
				startDate: timeFrame.startDate,
				endDate: timeFrame.endDate,
				goals: timeFrame.goals?.length ?? null,
				progress,
				expected
			};
		});
}

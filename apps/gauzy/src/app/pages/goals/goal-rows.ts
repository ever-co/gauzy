import { endOfDay } from 'date-fns';
import {
	ID,
	IGoal,
	IGoalTimeFrame,
	IKeyResult,
	IKPI,
	KeyResultDeadlineEnum,
	KeyResultTypeEnum,
	KeyResultUpdateStatusEnum,
	KpiOperatorEnum
} from '@gauzy/contracts';

/** What the goals list works out of an objective or of a key result. */
export interface IGoalRow {
	/** The reported status, or null while there is none. An objective has the worst one of its key results. */
	status: string | null;
	/** Where a key result measured by a value stands, and where it is headed. */
	value: { current: number; target: number; unit?: string } | null;
	/** How many key results of an objective are complete, or the type of a key result that has no value. */
	keyResults: { done: number; total: number } | null;
	type: string | null;
	deadline: Date | null;
	overdue: boolean;
	/** When progress was last reported. */
	updatedAt: Date | null;
	/** The progress a steady pace would have reached by now, or null when there is none to state. */
	expected: number | null;
}

/** The goal progress of a set of objectives, as the time frames and the initiatives show it. */
export interface IGoalsSummary {
	/** How many there are, or null when they could not be read. */
	count: number | null;
	progress: number | null;
}

/** The statuses from the one that asks for the most attention. */
const STATUSES: string[] = [
	KeyResultUpdateStatusEnum.OFF_TRACK,
	KeyResultUpdateStatusEnum.NEEDS_ATTENTION,
	KeyResultUpdateStatusEnum.ON_TRACK
];

/** The key results that go from one value to another; the others are either done or not. */
const MEASURED_TYPES: string[] = [KeyResultTypeEnum.NUMERICAL, KeyResultTypeEnum.CURRENCY];

/** A percentage as it is drawn: whole, and never outside of 0-100. */
export function clampPercent(value: number): number {
	return Math.min(100, Math.max(0, Math.round(Number(value) || 0)));
}

/** The colour of a progress. */
export function progressStatus(percent: number): 'warning' | 'info' | 'success' {
	return percent < 50 ? 'warning' : percent < 75 ? 'info' : 'success';
}

function toDate(value: Date | string | null | undefined): Date | null {
	const date = value ? new Date(value) : null;
	return date && !Number.isNaN(date.getTime()) ? date : null;
}

/** Whether a progress is complete: one that only rounds to 100 is not. */
export function isComplete(progress: number): boolean {
	return (Number(progress) || 0) >= 100;
}

/**
 * The share of a period that has passed: 0 before it starts, 100 from its end on.
 *
 * @returns The percentage, or null without a period.
 */
export function elapsedPercent(
	start: Date | string | null | undefined,
	end: Date | string | null | undefined,
	now = new Date()
): number | null {
	const from = toDate(start);
	const to = toDate(end);
	if (!from || !to) {
		return null;
	}
	const until = endOfDay(to).getTime();
	return until <= from.getTime()
		? null
		: clampPercent(((now.getTime() - from.getTime()) / (until - from.getTime())) * 100);
}

/** How far a KPI is from its target, in the direction its operator states: 100 only once it is met. */
export function kpiProgress({ currentValue, targetValue, operator }: Partial<IKPI>): number {
	const current = Number(currentValue) || 0;
	const target = Number(targetValue) || 0;
	const lesser = operator === KpiOperatorEnum.LESSER_THAN_EQUAL_TO;
	if (lesser ? current <= target : current >= target) {
		return 100;
	}
	// A share of nothing, or of a negative value, says nothing.
	const share = target > 0 ? (lesser ? target / current : current / target) : 0;
	return Math.min(99, clampPercent(share * 100));
}

/**
 * How many objectives there are, and their average progress: 100 only once each of them is complete.
 *
 * @param goals The objectives, or null when they could not be read.
 */
export function summarizeGoals(goals: Pick<IGoal, 'progress'>[] | null): IGoalsSummary {
	if (!goals) {
		return { count: null, progress: null };
	}
	if (goals.length === 0) {
		return { count: 0, progress: null };
	}
	const total = goals.reduce((sum, { progress }) => sum + clampPercent(progress), 0);
	const complete = goals.every(({ progress }) => isComplete(progress));
	return { count: goals.length, progress: complete ? 100 : Math.min(99, Math.round(total / goals.length)) };
}

function worstStatus(keyResults: IKeyResult[]): string | null {
	return STATUSES.find((status) => keyResults.some((keyResult) => keyResult.status === status)) ?? null;
}

function lastReport(keyResults: IKeyResult[]): Date | null {
	const times = keyResults
		.flatMap(({ updates }) => updates ?? [])
		.map(({ createdAt }) => toDate(createdAt)?.getTime())
		.filter((time) => time !== undefined);
	return times.length ? new Date(Math.max(...times)) : null;
}

function isOverdue(deadline: Date | null, progress: number, now: Date): boolean {
	return !!deadline && !isComplete(progress) && endOfDay(deadline).getTime() < now.getTime();
}

function expectedOf(timeFrame: IGoalTimeFrame | undefined, end: Date | null, progress: number, now: Date) {
	return isComplete(progress) ? null : elapsedPercent(timeFrame?.startDate, end, now);
}

/** An objective as the list shows it. */
export function objectiveRow(goal: IGoal, timeFrame: IGoalTimeFrame | undefined, now = new Date()): IGoalRow {
	const keyResults = goal.keyResults ?? [];
	const deadline = toDate(timeFrame?.endDate);

	return {
		status: worstStatus(keyResults),
		value: null,
		keyResults: {
			done: keyResults.filter(({ progress }) => isComplete(progress)).length,
			total: keyResults.length
		},
		type: null,
		deadline,
		overdue: isOverdue(deadline, goal.progress, now),
		updatedAt: lastReport(keyResults),
		expected: expectedOf(timeFrame, deadline, goal.progress, now)
	};
}

/** A key result as the list shows it. */
export function keyResultRow(
	keyResult: IKeyResult,
	timeFrame: IGoalTimeFrame | undefined,
	now = new Date()
): IGoalRow {
	const measured = MEASURED_TYPES.includes(keyResult.type);
	const hasValue = measured || keyResult.type === KeyResultTypeEnum.KPI;
	const ownDeadline =
		keyResult.deadline === KeyResultDeadlineEnum.NO_CUSTOM_DEADLINE ? null : toDate(keyResult.hardDeadline);
	const deadline = ownDeadline ?? toDate(timeFrame?.endDate);

	return {
		status: STATUSES.includes(keyResult.status) ? keyResult.status : null,
		value: hasValue
			? {
					current: keyResult.update ?? keyResult.initialValue ?? 0,
					target: keyResult.targetValue ?? 0,
					unit: (keyResult.type === KeyResultTypeEnum.KPI ? keyResult.kpi?.unit : keyResult.unit) || undefined
			  }
			: null,
		keyResults: null,
		type: hasValue ? null : keyResult.type,
		deadline,
		overdue: isOverdue(deadline, keyResult.progress, now),
		updatedAt: lastReport([keyResult]),
		// One that is either done or not has no halfway to be at.
		expected: measured ? expectedOf(timeFrame, deadline, keyResult.progress, now) : null
	};
}

/**
 * The rows of the list, by the id of their objective or key result.
 *
 * Takes off the key results the KPI, read for the rows only: the page's dialogs write a key result back as they
 * were given it, and a KPI there would win over the `kpiId` they changed.
 */
export function buildGoalRows(goals: IGoal[], timeFrames: IGoalTimeFrame[], now = new Date()): Map<ID, IGoalRow> {
	const rows = new Map<ID, IGoalRow>();
	for (const goal of goals) {
		const timeFrame = timeFrames.find(({ name }) => name === goal.deadline);
		rows.set(goal.id, objectiveRow(goal, timeFrame, now));
		for (const keyResult of goal.keyResults ?? []) {
			rows.set(keyResult.id, keyResultRow(keyResult, timeFrame, now));
			delete keyResult.kpi;
		}
	}
	return rows;
}

/** Brings what depends on the time up to date: what is overdue, and the progress expected by now. */
export function refreshGoalRows(
	rows: Map<ID, IGoalRow>,
	goals: IGoal[],
	timeFrames: IGoalTimeFrame[],
	now = new Date()
): void {
	const refresh = (id: ID, { overdue, expected }: IGoalRow) => {
		const row = rows.get(id);
		if (row) {
			Object.assign(row, { overdue, expected });
		}
	};
	for (const goal of goals) {
		const timeFrame = timeFrames.find(({ name }) => name === goal.deadline);
		refresh(goal.id, objectiveRow(goal, timeFrame, now));
		for (const keyResult of goal.keyResults ?? []) {
			refresh(keyResult.id, keyResultRow(keyResult, timeFrame, now));
		}
	}
}

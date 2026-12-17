import { ITask } from '@gauzy/contracts';
import { SprintColumn } from './current-sprint';
import { NO_PROJECT, projectKeyOf } from './sprint-board-projects';
import { dateOfDayNumber, dayNumberOf, dayOfStoredDate } from './timeline';

/**
 * [GARD] Tasks → Harmonogram (Gantt): the tasks of the sprints (or projects) picked as bars on a calendar, in rows
 * grouped by project or by person, the organization's sprints as shaded bands behind them and today as a line.
 * Pure: the page draws what this answers. Days are whole day numbers (see `timeline.ts`), so two dates subtract to a
 * number of days whatever the daylight-saving changes in between.
 *
 * A task's bar runs from its start date to its due date. A date it lacks comes from its sprint (a task of the sprint
 * runs, at the latest, for the sprint's days), and a task with neither date is drawn over its sprint's days; only a
 * task with no date and no dated sprint is listed apart, under „Brak dat”.
 */

/** How wide one day is drawn, per zoom. */
export type GanttZoom = 'day' | 'week' | 'month';

export const GANTT_DAY_WIDTH: Record<GanttZoom, number> = { day: 44, week: 22, month: 7 };

/** Days shown before the earliest bar and after the latest one (or today). */
export const GANTT_PADDING_DAYS: Record<GanttZoom, number> = { day: 2, week: 4, month: 10 };

/** The longest calendar drawn: a task dated years away does not stretch the page past this. */
export const GANTT_MAX_DAYS = 2 * 366;

/** How the rows are grouped. */
export type GanttGroupBy = 'project' | 'person';

/** The group of the tasks with no one on them (by person). */
export const GANTT_NOBODY = 'nobody';

/** The group of the tasks with no date and no dated sprint: listed apart, after the others. */
export const GANTT_UNDATED = 'undated';

/** The most sprints read at once (each sprint's tasks are read page after page). */
export const GANTT_SPRINTS_MAX = 6;

/** The most tasks read for projects without a sprint filter (pages of 100). */
export const GANTT_TASKS_MAX = 1000;

/** A day range as the page and the API name it: a stored date, or a date-only value. */
type StoredDate = Date | string | null | undefined;

/** Where a bar's days come from, so the page can tell an own date from one taken from the sprint. */
export interface GanttSpan {
	/** Day numbers, both included. */
	start: number;
	end: number;
	/** The start (or the end) is the sprint's, not the task's own. */
	startFromSprint: boolean;
	endFromSprint: boolean;
	/** The task's due date came before its start: drawn as one day at the start. */
	invalid: boolean;
	/** The task's own dates as day numbers (null when it has none). */
	taskStart: number | null;
	taskDue: number | null;
}

/**
 * The days a task's bar covers: its own dates, a missing one taken from its sprint (when that keeps the bar the right
 * way round), else the one date it has; null when it has no date and no dated sprint.
 */
export function ganttSpanOf(
	task: { startDate?: StoredDate; dueDate?: StoredDate },
	sprint: { startDate?: StoredDate; endDate?: StoredDate } | null | undefined
): GanttSpan | null {
	const taskStart = dayOfStoredDate(task.startDate);
	const taskDue = dayOfStoredDate(task.dueDate);
	const sprintStart = sprint ? dayOfStoredDate(sprint.startDate) : null;
	const sprintEnd = sprint ? dayOfStoredDate(sprint.endDate) : null;
	const own = { taskStart, taskDue, invalid: false };
	if (taskStart === null && taskDue === null) {
		if (sprintStart === null || sprintEnd === null || sprintEnd < sprintStart) return null;
		return { ...own, start: sprintStart, end: sprintEnd, startFromSprint: true, endFromSprint: true };
	}
	if (taskStart === null) {
		const fromSprint = sprintStart !== null && sprintStart <= (taskDue as number);
		return {
			...own,
			start: fromSprint ? (sprintStart as number) : (taskDue as number),
			end: taskDue as number,
			startFromSprint: fromSprint,
			endFromSprint: false
		};
	}
	if (taskDue === null) {
		const fromSprint = sprintEnd !== null && sprintEnd >= taskStart;
		return {
			...own,
			start: taskStart,
			end: fromSprint ? (sprintEnd as number) : taskStart,
			startFromSprint: false,
			endFromSprint: fromSprint
		};
	}
	if (taskDue < taskStart) {
		return { ...own, start: taskStart, end: taskStart, startFromSprint: false, endFromSprint: false, invalid: true };
	}
	return { ...own, start: taskStart, end: taskDue, startFromSprint: false, endFromSprint: false };
}

/** A group a task is filed under: its key and its name (empty for the page to name: no project, nobody). */
export interface GanttGroupRef {
	key: string;
	name: string;
}

/**
 * The groups of a task: by project its one project (or `NO_PROJECT`); by person each person on it (a shared task in
 * each of their rows), or `GANTT_NOBODY`.
 */
export function ganttGroupsOf(
	task: Pick<ITask, 'projectId' | 'project' | 'members'>,
	groupBy: GanttGroupBy
): GanttGroupRef[] {
	if (groupBy === 'project') {
		const key = projectKeyOf(task);
		return [{ key, name: key === NO_PROJECT ? '' : (task.project?.name ?? '') }];
	}
	const people = (task.members ?? []).filter((member) => !!member?.id);
	if (!people.length) return [{ key: GANTT_NOBODY, name: '' }];
	return people.map((member) => {
		const user = member.user;
		const name =
			[user?.firstName, user?.lastName].filter(Boolean).join(' ').trim() ||
			(member as { fullName?: string }).fullName ||
			user?.email ||
			String(member.id);
		return { key: String(member.id), name };
	});
}

/** A task as the layout takes it. */
export interface GanttTaskInput {
	id: string;
	title: string;
	startDate?: StoredDate;
	dueDate?: StoredDate;
	isDone: boolean;
	/** The task's sprint's dates, for the dates it lacks. */
	sprint?: { startDate?: StoredDate; endDate?: StoredDate } | null;
	groups: GanttGroupRef[];
}

/** A sprint as the layout shades it. */
export interface GanttSprintInput {
	id: string;
	name: string;
	startDate?: StoredDate;
	endDate?: StoredDate;
	/** A sprint picked: the calendar covers its days even where none of its tasks is dated. */
	focus?: boolean;
}

/** A task's bar, in days from the first day drawn (clamped to the days drawn). */
export interface GanttBar {
	taskId: string;
	startDay: number;
	endDay: number;
	span: GanttSpan;
	/** Due before today and not done (by the task's own due date). */
	isOverdue: boolean;
	/** The bar starts before the first day drawn, or ends after the last one (the calendar was capped). */
	isClippedStart: boolean;
	isClippedEnd: boolean;
	/** The bar lies wholly before or after the days drawn: only a marker at that edge. */
	outside: 'before' | 'after' | null;
}

/** A sprint's band behind the bars, in days from the first day drawn (clamped). */
export interface GanttBand {
	sprintId: string;
	name: string;
	startDay: number;
	endDay: number;
	/** The sprint's own days (unclamped), for its label. */
	start: number;
	end: number;
	focus: boolean;
}

export type GanttRow =
	| {
			kind: 'group';
			key: string;
			name: string;
			count: number;
			collapsed: boolean;
			/** The days of the group's bars, from the earliest start to the latest end (null for „Brak dat”). */
			startDay: number | null;
			endDay: number | null;
	  }
	| { kind: 'task'; groupKey: string; taskId: string; bar: GanttBar | null };

export interface GanttLayout {
	/** The first day drawn (local midnight), and how many days are drawn. */
	firstDay: Date;
	dayCount: number;
	/** Today's offset, or null when today is outside the days drawn. */
	todayDay: number | null;
	rows: GanttRow[];
	bands: GanttBand[];
	/** The tasks drawn (each once, however many groups it is in). */
	datedCount: number;
	/** The tasks drawn with at least one date taken from their sprint. */
	sprintDatedCount: number;
	/** The tasks with no date and no dated sprint. */
	undatedIds: string[];
}

const sortGroups = (a: GanttGroupRef, b: GanttGroupRef): number => {
	const special = (group: GanttGroupRef) => Number(group.key === NO_PROJECT || group.key === GANTT_NOBODY);
	return special(a) - special(b) || a.name.localeCompare(b.name, 'pl') || a.key.localeCompare(b.key);
};

/**
 * The calendar of the tasks: from the earliest bar (or the picked sprints, or today) to the latest, padded, at most
 * {@link GANTT_MAX_DAYS} days (past that, the calendar stays around today and the bars outside it are clipped); the
 * rows group by group (by name, the tasks with no project or no one last), each group's tasks by their start, then the
 * tasks with no date at all. A collapsed group keeps its row, without its tasks.
 */
export function ganttLayoutOf(
	tasks: readonly GanttTaskInput[],
	options: {
		today: Date;
		zoom: GanttZoom;
		sprints?: readonly GanttSprintInput[];
		collapsed?: ReadonlySet<string>;
	}
): GanttLayout {
	const today = dayNumberOf(options.today);
	const collapsed = options.collapsed ?? new Set<string>();
	const spans = new Map<string, GanttSpan>();
	const undated: GanttTaskInput[] = [];
	let sprintDatedCount = 0;
	for (const task of tasks) {
		const span = ganttSpanOf(task, task.sprint);
		if (!span) {
			undated.push(task);
			continue;
		}
		spans.set(task.id, span);
		if (span.startFromSprint || span.endFromSprint) sprintDatedCount++;
	}

	const sprintDays = (options.sprints ?? [])
		.map((sprint) => ({ sprint, start: dayOfStoredDate(sprint.startDate), end: dayOfStoredDate(sprint.endDate) }))
		.filter((it): it is { sprint: GanttSprintInput; start: number; end: number } =>
			it.start !== null && it.end !== null && it.end >= it.start
		);

	let first = today;
	let last = today;
	for (const span of spans.values()) {
		first = Math.min(first, span.start);
		last = Math.max(last, span.end);
	}
	for (const { sprint, start, end } of sprintDays) {
		if (!sprint.focus) continue;
		first = Math.min(first, start);
		last = Math.max(last, end);
	}
	const padding = GANTT_PADDING_DAYS[options.zoom];
	first -= padding;
	last += padding;
	if (last - first + 1 > GANTT_MAX_DAYS) {
		// Today in view: as much before it as fits in a third of the calendar, the rest after it.
		const before = Math.min(today - first, Math.floor(GANTT_MAX_DAYS / 3));
		first = today - before;
		last = first + GANTT_MAX_DAYS - 1;
	}
	const clamp = (day: number) => Math.min(Math.max(day, first), last) - first;

	const barOf = (task: GanttTaskInput, span: GanttSpan): GanttBar => {
		let outside: GanttBar['outside'] = null;
		if (span.end < first) outside = 'before';
		else if (span.start > last) outside = 'after';
		return {
			taskId: task.id,
			startDay: clamp(span.start),
			endDay: clamp(span.end),
			span,
			isOverdue: !task.isDone && span.taskDue !== null && span.taskDue < today,
			isClippedStart: !outside && span.start < first,
			isClippedEnd: !outside && span.end > last,
			outside
		};
	};

	// The groups, each with its dated tasks in order of their bars.
	const groups = new Map<string, { ref: GanttGroupRef; tasks: GanttTaskInput[] }>();
	for (const task of tasks) {
		if (!spans.has(task.id)) continue;
		for (const ref of task.groups) {
			const group = groups.get(ref.key);
			if (group) {
				if (!group.ref.name && ref.name) group.ref = { ...group.ref, name: ref.name };
				if (!group.tasks.includes(task)) group.tasks.push(task);
			} else {
				groups.set(ref.key, { ref: { ...ref }, tasks: [task] });
			}
		}
	}
	const rows: GanttRow[] = [];
	for (const { ref, tasks: own } of [...groups.values()].sort((a, b) => sortGroups(a.ref, b.ref))) {
		const sorted = [...own].sort((a, b) => {
			const x = spans.get(a.id)!;
			const y = spans.get(b.id)!;
			return x.start - y.start || x.end - y.end || a.title.localeCompare(b.title, 'pl');
		});
		const start = Math.min(...sorted.map((task) => spans.get(task.id)!.start));
		const end = Math.max(...sorted.map((task) => spans.get(task.id)!.end));
		const isCollapsed = collapsed.has(ref.key);
		rows.push({
			kind: 'group',
			key: ref.key,
			name: ref.name,
			count: sorted.length,
			collapsed: isCollapsed,
			startDay: clamp(start),
			endDay: clamp(end)
		});
		if (isCollapsed) continue;
		for (const task of sorted) {
			rows.push({ kind: 'task', groupKey: ref.key, taskId: task.id, bar: barOf(task, spans.get(task.id)!) });
		}
	}
	if (undated.length) {
		const isCollapsed = collapsed.has(GANTT_UNDATED);
		rows.push({
			kind: 'group',
			key: GANTT_UNDATED,
			name: '',
			count: undated.length,
			collapsed: isCollapsed,
			startDay: null,
			endDay: null
		});
		if (!isCollapsed) {
			for (const task of [...undated].sort((a, b) => a.title.localeCompare(b.title, 'pl'))) {
				rows.push({ kind: 'task', groupKey: GANTT_UNDATED, taskId: task.id, bar: null });
			}
		}
	}

	const bands: GanttBand[] = sprintDays
		.filter(({ start, end }) => end >= first && start <= last)
		.map(({ sprint, start, end }) => ({
			sprintId: sprint.id,
			name: sprint.name,
			startDay: clamp(start),
			endDay: clamp(end),
			start,
			end,
			focus: !!sprint.focus
		}));

	return {
		firstDay: dateOfDayNumber(first),
		dayCount: last - first + 1,
		todayDay: today >= first && today <= last ? today - first : null,
		rows,
		bands,
		datedCount: spans.size,
		sprintDatedCount,
		undatedIds: undated.map((task) => task.id)
	};
}

/** The ISO week of a date (weeks start on Monday; week 1 holds the year's first Thursday). */
export function isoWeekOf(date: Date): number {
	const day = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
	const weekday = day.getUTCDay() || 7;
	day.setUTCDate(day.getUTCDate() + 4 - weekday);
	const yearStart = Date.UTC(day.getUTCFullYear(), 0, 1);
	return Math.ceil(((day.getTime() - yearStart) / 86_400_000 + 1) / 7);
}

/** A stretch of the header: from a day, for some days (a day, a week, a month). */
export interface GanttScaleCell {
	day: number;
	days: number;
	/** The first day of the stretch. */
	date: Date;
	isWeekend: boolean;
}

/** The two lines of the header: above, the larger stretches; below, the smaller ones. */
export interface GanttScale {
	top: GanttScaleCell[];
	bottom: GanttScaleCell[];
	/** What each line counts: the page labels the cells by it. */
	topUnit: 'week' | 'month';
	bottomUnit: 'day' | 'week';
}

/**
 * The header of the calendar: by days, weeks above and days below; by weeks, months above and weeks below; by months,
 * months above and weeks below (unlabelled where too narrow, as the page decides).
 */
export function ganttScaleOf(firstDay: Date, dayCount: number, zoom: GanttZoom): GanttScale {
	const first = dayNumberOf(firstDay);
	const topUnit = zoom === 'day' ? 'week' : 'month';
	const bottomUnit = zoom === 'day' ? 'day' : 'week';
	const startsStretch = (date: Date, unit: 'day' | 'week' | 'month') =>
		unit === 'day' ? true : unit === 'week' ? date.getDay() === 1 : date.getDate() === 1;
	const cellsOf = (unit: 'day' | 'week' | 'month'): GanttScaleCell[] => {
		const cells: GanttScaleCell[] = [];
		for (let day = 0; day < dayCount; day++) {
			const date = dateOfDayNumber(first + day);
			if (day === 0 || startsStretch(date, unit)) {
				cells.push({ day, days: 1, date, isWeekend: date.getDay() === 0 || date.getDay() === 6 });
			} else {
				cells[cells.length - 1].days++;
			}
		}
		return cells;
	};
	return { top: cellsOf(topUnit), bottom: cellsOf(bottomUnit), topUnit, bottomUnit };
}

/** What a drag on a bar changes: the whole bar, or one of its ends. */
export type GanttDragMode = 'move' | 'start' | 'end';

/** A bar's new days after a drag: both dates, as the bar shows them (a date from the sprint becomes the task's own). */
export interface GanttReschedule {
	taskId: string;
	startDay: number;
	dueDay: number;
}

/**
 * The days of a bar dragged by `days`: `move` shifts both ends, `start` moves the start (never past the end), `end`
 * the end (never before the start). Null when nothing changes.
 */
export function ganttRescheduleOf(
	taskId: string,
	span: Pick<GanttSpan, 'start' | 'end'>,
	mode: GanttDragMode,
	days: number
): GanttReschedule | null {
	const shift = Math.round(days);
	if (!shift) return null;
	let { start, end } = span;
	if (mode === 'move') {
		start += shift;
		end += shift;
	} else if (mode === 'start') {
		start = Math.min(start + shift, end);
	} else {
		end = Math.max(end + shift, start);
	}
	if (start === span.start && end === span.end) return null;
	return { taskId, startDay: start, dueDay: end };
}

/** A day number as the platform's date-only value: midnight UTC of that day. */
export function dateOnlyOfDay(day: number): Date {
	return new Date(day * 86_400_000);
}

/** The Nebular status a bar is coloured with, by the board column its task stands in. */
export const GANTT_COLUMN_TONE: Record<SprintColumn, 'basic' | 'info' | 'primary' | 'warning' | 'success'> = {
	unassigned: 'basic',
	assigned: 'info',
	'in-progress': 'primary',
	'ai-review': 'warning',
	completed: 'success'
};

/** A row of SVAR Gantt: a group (a summary row, folded or not) or a task under it. */
export interface GanttTreeTask {
	/** Unique per row: a shared task shows under each of its people (`<group>|<task>`). */
	id: string;
	text: string;
	type: 'task' | 'summary';
	parent?: string;
	open?: boolean;
	/** Local midnights; the end is the day after the last one (SVAR's end is exclusive). */
	start?: Date;
	end?: Date;
	/** A task with no date and no dated sprint: in the list, without a bar. */
	unscheduled?: boolean;
	/** The platform's task (none for a group). */
	taskId?: string;
	groupKey: string;
	/** The colour of the bar (the task's column on the Sprint board). */
	tone?: string;
	overdue?: boolean;
	/** One of the bar's dates is the sprint's, not the task's own. */
	fromSprint?: boolean;
	invalid?: boolean;
	/** What the page says of the row when pointed at (its dates, status, where they come from). */
	tooltip?: string;
}

/** The id of a group's summary row. */
export const groupRowId = (key: string) => `g:${key}`;

/**
 * The rows of SVAR Gantt from the layout: each group as a summary row over its days, open unless collapsed, its tasks
 * under it (a bar each, from the first day to the day after the last); the tasks with no date under „Brak dat”, with
 * no bar. Words and colours come from the page (`labelOf`, `toneOf`).
 */
export function ganttTreeOf(
	layout: GanttLayout,
	labelOf: (group: Extract<GanttRow, { kind: 'group' }>) => string,
	taskOf: (taskId: string) => { title: string; tone: string } | null
): GanttTreeTask[] {
	const first = dayNumberOf(layout.firstDay);
	const out: GanttTreeTask[] = [];
	for (const row of layout.rows) {
		if (row.kind === 'group') {
			const undated = row.startDay === null || row.endDay === null;
			out.push({
				id: groupRowId(row.key),
				text: `${labelOf(row)} (${row.count})`,
				type: 'summary',
				open: !row.collapsed,
				groupKey: row.key,
				...(undated
					? { unscheduled: true }
					: {
							start: dateOfDayNumber(first + (row.startDay as number)),
							end: dateOfDayNumber(first + (row.endDay as number) + 1)
						})
			});
			continue;
		}
		const task = taskOf(row.taskId);
		if (!task) continue;
		const base = {
			id: `${row.groupKey}|${row.taskId}`,
			text: task.title,
			type: 'task' as const,
			parent: groupRowId(row.groupKey),
			taskId: row.taskId,
			groupKey: row.groupKey,
			tone: task.tone
		};
		if (!row.bar) {
			out.push({ ...base, unscheduled: true });
			continue;
		}
		const span = row.bar.span;
		out.push({
			...base,
			start: dateOfDayNumber(span.start),
			end: dateOfDayNumber(span.end + 1),
			overdue: row.bar.isOverdue,
			fromSprint: span.startFromSprint || span.endFromSprint,
			invalid: span.invalid
		});
	}
	return out;
}

/** The days a bar covers after SVAR moved or stretched it (its end is exclusive): the first and the last day. */
export function daysOfBar(start: Date, end: Date): { startDay: number; dueDay: number } {
	const startDay = dayNumberOf(start);
	// An end at midnight is the day before; one in the day (an hour-precise drag) is that day.
	const atMidnight = end.getHours() === 0 && end.getMinutes() === 0;
	const dueDay = Math.max(startDay, dayNumberOf(end) - (atMidnight ? 1 : 0));
	return { startDay, dueDay };
}

/**
 * The sprint whose days fall in the week starting at `weekStart` (Monday), for the header's sprint row: the one with
 * most of the week's days. When sprints overlap, a sprint the reader picked (`preferredIds`) wins over one not picked,
 * so the header names the sprint shown below, not a longer one around it.
 */
export function sprintOfWeek<T extends { id?: unknown; startDate?: StoredDate; endDate?: StoredDate }>(
	sprints: readonly T[],
	weekStart: Date,
	preferredIds: readonly string[] = []
): T | null {
	const from = dayNumberOf(weekStart);
	const to = from + 6;
	const preferred = new Set(preferredIds.map(String));
	let best: T | null = null;
	let bestRank = 0;
	for (const sprint of sprints) {
		const start = dayOfStoredDate(sprint.startDate);
		const end = dayOfStoredDate(sprint.endDate);
		if (start === null || end === null) continue;
		const overlap = Math.min(end, to) - Math.max(start, from) + 1;
		if (overlap <= 0) continue;
		// A picked sprint ranks above any other (a week has at most 7 days of overlap).
		const rank = overlap + (sprint.id != null && preferred.has(String(sprint.id)) ? 8 : 0);
		if (rank > bestRank) {
			best = sprint;
			bestRank = rank;
		}
	}
	return best;
}

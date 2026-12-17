/**
 * [GARD] Ewidencja czasu (time ledger): the figures of the page, from the time logs and time slots the Gauzy API
 * answers. Everything here is pure (no Angular, no HTTP), so the sums, the alerts and who sees money are tested alone.
 *
 * Days are the reader's local days (`YYYY-MM-DD`); durations are minutes. Money is computed only when the reader may
 * see it ({@link LedgerAccess.money}): without it no figure built here carries an amount or a currency.
 */

/** The periods of the header: Dzisiaj, Tydzień, Miesiąc, Sprint, Zakres. */
export type LedgerPeriodKind = 'day' | 'week' | 'month' | 'sprint' | 'custom';
export const LEDGER_PERIODS: readonly LedgerPeriodKind[] = ['day', 'week', 'month', 'sprint', 'custom'];

/** A working day longer than this is overtime (8 h). */
export const LEDGER_DAY_NORM_MIN = 8 * 60;
/** A day (or a running timer) longer than this is an alert (10 h). */
export const LEDGER_LONG_DAY_MIN = 10 * 60;
/** A week's average activity below this is an alert (%). */
export const LEDGER_LOW_ACTIVITY = 35;
/** How many past working days are checked for missing entries (today included). */
export const LEDGER_MISSING_DAYS = 3;

/** The sources of a time log Gauzy knows (`TimeLogSourceEnum`). */
export type LedgerSource = 'DESKTOP' | 'BROWSER' | 'MOBILE' | 'BROWSER_EXTENSION' | 'TEAMS' | string;

// ---------------------------------------------------------------- dates

const pad = (n: number) => String(n).padStart(2, '0');

/** The local day of a date, `YYYY-MM-DD`. */
export function dayKey(date: Date): string {
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** The local midnight of a day key. */
export function fromDayKey(key: string): Date {
	const [y, m, d] = key.split('-').map(Number);
	return new Date(y, (m || 1) - 1, d || 1);
}

export function addDays(date: Date, days: number): Date {
	const next = new Date(date.getFullYear(), date.getMonth(), date.getDate());
	next.setDate(next.getDate() + days);
	return next;
}

/** The Monday of the date's week (local). */
export function weekStart(date: Date): Date {
	return addDays(date, -((date.getDay() + 6) % 7));
}

export function isWeekend(key: string): boolean {
	const day = fromDayKey(key).getDay();
	return day === 0 || day === 6;
}

/** A period of whole local days, both ends included. */
export interface LedgerRange {
	from: string;
	to: string;
	days: string[];
}

export interface SprintDates {
	startDate?: Date | string | null;
	endDate?: Date | string | null;
}

/**
 * The days of a period: the anchor's day, its week (Monday–Sunday) or month, the sprint's days, or the custom range
 * (its ends swapped when given backwards).
 */
export function periodRange(
	kind: LedgerPeriodKind,
	anchor: Date,
	options: { sprint?: SprintDates | null; custom?: { from: string; to: string } | null } = {}
): LedgerRange {
	let from: Date;
	let to: Date;
	if (kind === 'week') {
		from = weekStart(anchor);
		to = addDays(from, 6);
	} else if (kind === 'month') {
		from = new Date(anchor.getFullYear(), anchor.getMonth(), 1);
		to = new Date(anchor.getFullYear(), anchor.getMonth() + 1, 0);
	} else if (kind === 'sprint' && options.sprint?.startDate && options.sprint?.endDate) {
		from = fromDayKey(dayKey(new Date(options.sprint.startDate)));
		to = fromDayKey(dayKey(new Date(options.sprint.endDate)));
	} else if (kind === 'custom' && options.custom?.from && options.custom?.to) {
		from = fromDayKey(options.custom.from);
		to = fromDayKey(options.custom.to);
		if (to < from) [from, to] = [to, from];
	} else {
		from = fromDayKey(dayKey(anchor));
		to = from;
	}
	const days: string[] = [];
	// At most a year of columns, whatever is asked.
	for (let day = from; day <= to && days.length < 366; day = addDays(day, 1)) days.push(dayKey(day));
	return { from: dayKey(from), to: days[days.length - 1] ?? dayKey(from), days };
}

/** The anchor one period earlier (-1) or later (+1): a day, a week or a month. */
export function shiftAnchor(kind: LedgerPeriodKind, anchor: Date, direction: 1 | -1): Date {
	if (kind === 'week') return addDays(anchor, 7 * direction);
	if (kind === 'month') return new Date(anchor.getFullYear(), anchor.getMonth() + direction, 1);
	return addDays(anchor, direction);
}

/** The custom range moved by its own length. */
export function shiftCustom(range: { from: string; to: string }, direction: 1 | -1): { from: string; to: string } {
	const days = periodRange('custom', new Date(), { custom: range }).days.length;
	return {
		from: dayKey(addDays(fromDayKey(range.from), days * direction)),
		to: dayKey(addDays(fromDayKey(range.to), days * direction))
	};
}

/** The period as the API reads it: from the first day's local midnight to the midnight after the last day. */
export function apiRange(range: { from: string; to: string }): { startDate: string; endDate: string } {
	return {
		startDate: fromDayKey(range.from).toISOString(),
		endDate: addDays(fromDayKey(range.to), 1).toISOString()
	};
}

// ---------------------------------------------------------------- entries

/** The fields of a Gauzy time log the ledger reads (`ITimeLog`, loosely typed: the API answers JSON). */
export interface LedgerTimeLog {
	id?: string;
	employeeId?: string;
	employee?: { id?: string; user?: { firstName?: string | null; lastName?: string | null; name?: string | null } | null } | null;
	projectId?: string | null;
	project?: { id?: string; name?: string | null; color?: string | null } | null;
	taskId?: string | null;
	task?: { id?: string; title?: string | null; prefix?: string | null; number?: number | null } | null;
	startedAt?: string | Date | null;
	stoppedAt?: string | Date | null;
	duration?: number | null;
	logType?: string | null;
	source?: string | null;
	isRunning?: boolean | null;
	isBillable?: boolean | null;
	description?: string | null;
	billRateValue?: number | string | null;
	billRateCurrency?: string | null;
	timeSlots?: { overall?: number | null; duration?: number | null }[] | null;
}

/** One time entry of the ledger. */
export interface LedgerEntry {
	id: string;
	employeeId: string;
	projectId: string | null;
	projectName: string | null;
	projectColor: string | null;
	taskId: string | null;
	taskTitle: string | null;
	start: Date;
	end: Date;
	day: string;
	minutes: number;
	manual: boolean;
	running: boolean;
	billable: boolean;
	source: LedgerSource | null;
	/** Keyboard and mouse activity, 0–100; null for an entry without activity (manual, or no slots). */
	activity: number | null;
	/** The billing rate the log stores (per hour), when it stores one. */
	rate: number | null;
	currency: string | null;
	description: string | null;
}

const toNumber = (value: unknown): number | null => {
	const n = typeof value === 'string' ? parseFloat(value) : typeof value === 'number' ? value : NaN;
	return Number.isFinite(n) ? n : null;
};

/**
 * A time log as an entry: a running one lasts until `now`, a break is no work (null), and its activity is the share of
 * its slots' time with keyboard or mouse activity.
 */
export function entryOfLog(log: LedgerTimeLog, now: Date = new Date()): LedgerEntry | null {
	if (!log?.startedAt || log.logType === 'BREAK') return null;
	const start = new Date(log.startedAt);
	if (isNaN(start.getTime())) return null;
	const running = !!log.isRunning;
	let end = running ? now : log.stoppedAt ? new Date(log.stoppedAt) : null;
	let seconds = running ? (now.getTime() - start.getTime()) / 1000 : toNumber(log.duration);
	if (!running && (seconds === null || seconds <= 0) && end) seconds = (end.getTime() - start.getTime()) / 1000;
	seconds = Math.max(0, seconds ?? 0);
	if (!end || isNaN(end.getTime())) end = new Date(start.getTime() + seconds * 1000);
	const slots = (log.timeSlots ?? []).filter((slot) => (toNumber(slot?.duration) ?? 0) > 0);
	const slotTime = slots.reduce((sum, slot) => sum + (toNumber(slot.duration) ?? 0), 0);
	const active = slots.reduce((sum, slot) => sum + Math.max(0, toNumber(slot.overall) ?? 0), 0);
	const manual = log.logType === 'MANUAL';
	const employeeId = String(log.employeeId ?? log.employee?.id ?? '');
	if (!employeeId) return null;
	return {
		id: String(log.id ?? `${employeeId}-${start.getTime()}`),
		employeeId,
		projectId: log.projectId ?? log.project?.id ?? null,
		projectName: log.project?.name ?? null,
		projectColor: log.project?.color ?? null,
		taskId: log.taskId ?? log.task?.id ?? null,
		taskTitle: log.task?.title ?? null,
		start,
		end,
		day: dayKey(start),
		minutes: seconds / 60,
		manual,
		running,
		billable: !!log.isBillable,
		source: log.source ?? null,
		activity: !manual && slotTime > 0 ? Math.min(100, Math.round((active / slotTime) * 100)) : null,
		rate: toNumber(log.billRateValue),
		currency: log.billRateCurrency ?? null,
		description: log.description ?? null
	};
}

export function entriesOfLogs(logs: readonly LedgerTimeLog[] | null | undefined, now: Date = new Date()): LedgerEntry[] {
	return (logs ?? [])
		.map((log) => entryOfLog(log, now))
		.filter((entry): entry is LedgerEntry => !!entry)
		.sort((a, b) => a.start.getTime() - b.start.getTime());
}

/** The entries of some days, some people and (optionally) one project. */
export function filterEntries(
	entries: readonly LedgerEntry[],
	filter: { days?: readonly string[]; employeeIds?: readonly string[] | null; projectId?: string | null }
): LedgerEntry[] {
	const days = filter.days ? new Set(filter.days) : null;
	const people = filter.employeeIds ? new Set(filter.employeeIds) : null;
	return entries.filter(
		(entry) =>
			(!days || days.has(entry.day)) &&
			(!people || people.has(entry.employeeId)) &&
			(!filter.projectId || entry.projectId === filter.projectId)
	);
}

// ---------------------------------------------------------------- people and access

export interface LedgerPerson {
	id: string;
	name: string;
	/** The person's billing rate (per hour), read only for a reader who may see money. */
	rate?: number | null;
	currency?: string | null;
	imageUrl?: string | null;
}

/** What the reader may see, from Gauzy's permissions. */
export interface LedgerAccess {
	/** Everyone's hours (and the person filter); otherwise only the reader's own. */
	team: boolean;
	/** Amounts: costs, rates, contract values, margins. */
	money: boolean;
	/** Approving and denying timesheets. */
	approve: boolean;
}

/**
 * The reader's access, from their permissions:
 * - team: `CHANGE_SELECTED_EMPLOYEE` — the permission the API itself needs to answer other people's time logs;
 * - money: team and `ORG_EMPLOYEES_EDIT` — the editors of the people's rates (the API reads pay rates only to them);
 * - approve: team and `CAN_APPROVE_TIMESHEET`.
 */
export function ledgerAccess(has: (permission: string) => boolean): LedgerAccess {
	const team = has('CHANGE_SELECTED_EMPLOYEE');
	return {
		team,
		money: team && has('ORG_EMPLOYEES_EDIT'),
		approve: team && has('CAN_APPROVE_TIMESHEET')
	};
}

/** The rate an entry is priced at: the one the log stores, else the person's. */
export function rateOf(entry: LedgerEntry, person?: LedgerPerson | null): number | null {
	if (entry.rate !== null && entry.rate > 0) return entry.rate;
	return person?.rate && person.rate > 0 ? person.rate : null;
}

/** An entry's labour cost: hours × rate (0 without a rate). */
export function costOf(entry: LedgerEntry, person?: LedgerPerson | null): number {
	const rate = rateOf(entry, person);
	return rate ? (entry.minutes / 60) * rate : 0;
}

// ---------------------------------------------------------------- formatting

/** Minutes as `H:MM`. */
export function formatMinutes(minutes: number): string {
	const m = Math.max(0, Math.round(minutes));
	return `${Math.floor(m / 60)}:${pad(m % 60)}`;
}

/** An amount as the office writes it: `12 345 zł`, `−1 200 zł` (or the currency's code for another currency). */
export function formatMoney(value: number, currency?: string | null): string {
	const rounded = Math.abs(Math.round(value));
	const digits = String(rounded).replace(/\B(?=(\d{3})+(?!\d))/g, '\u00a0');
	const unit = !currency || currency.toUpperCase() === 'PLN' ? 'zł' : currency.toUpperCase();
	return `${value < -0.5 ? '−' : ''}${digits}\u00a0${unit}`;
}

// ---------------------------------------------------------------- grids

export interface PersonDayRow {
	person: LedgerPerson;
	cells: number[];
	total: number;
	/** Only with money. */
	cost?: number;
}

export interface PersonDayGrid {
	days: string[];
	rows: PersonDayRow[];
	dayTotals: number[];
	total: number;
	cost?: number;
}

/**
 * Karta czasu: people × days, minutes in each cell, with each person's and each day's total. Every person given has a
 * row (zeros show who logged nothing); a person who logged time but is not given gets a row too, named by the id.
 */
export function personDayGrid(
	entries: readonly LedgerEntry[],
	people: readonly LedgerPerson[],
	days: readonly string[],
	money = false
): PersonDayGrid {
	const index = new Map(days.map((day, i) => [day, i]));
	const byId = new Map<string, PersonDayRow>();
	for (const person of people) {
		// Without money the rows carry no rate, even when the people given have one.
		const shown = money ? person : { id: person.id, name: person.name, imageUrl: person.imageUrl ?? null };
		byId.set(person.id, { person: shown, cells: days.map(() => 0), total: 0 });
	}
	for (const entry of entries) {
		const i = index.get(entry.day);
		if (i === undefined) continue;
		let row = byId.get(entry.employeeId);
		if (!row) {
			row = { person: { id: entry.employeeId, name: entry.employeeId }, cells: days.map(() => 0), total: 0 };
			byId.set(entry.employeeId, row);
		}
		row.cells[i] += entry.minutes;
		row.total += entry.minutes;
		if (money) row.cost = (row.cost ?? 0) + costOf(entry, row.person);
	}
	const rows = [...byId.values()].sort((a, b) => a.person.name.localeCompare(b.person.name, 'pl'));
	const dayTotals = days.map((_, i) => rows.reduce((sum, row) => sum + row.cells[i], 0));
	const grid: PersonDayGrid = {
		days: [...days],
		rows,
		dayTotals,
		total: rows.reduce((sum, row) => sum + row.total, 0)
	};
	if (money) {
		for (const row of rows) row.cost = row.cost ?? 0;
		grid.cost = rows.reduce((sum, row) => sum + (row.cost ?? 0), 0);
	} else {
		for (const row of rows) delete row.cost;
	}
	return grid;
}

export interface TaskDayRow {
	projectId: string | null;
	projectName: string | null;
	taskId: string | null;
	taskTitle: string | null;
	cells: number[];
	total: number;
	cost?: number;
}

/** Karta czasu of one person: project and task × days. */
export function taskDayGrid(
	entries: readonly LedgerEntry[],
	days: readonly string[],
	person?: LedgerPerson | null,
	money = false
): { days: string[]; rows: TaskDayRow[]; dayTotals: number[]; total: number; cost?: number } {
	const index = new Map(days.map((day, i) => [day, i]));
	const rows = new Map<string, TaskDayRow>();
	for (const entry of entries) {
		const i = index.get(entry.day);
		if (i === undefined) continue;
		const key = `${entry.projectId ?? ''}|${entry.taskId ?? ''}`;
		let row = rows.get(key);
		if (!row) {
			row = {
				projectId: entry.projectId,
				projectName: entry.projectName,
				taskId: entry.taskId,
				taskTitle: entry.taskTitle,
				cells: days.map(() => 0),
				total: 0
			};
			rows.set(key, row);
		}
		row.cells[i] += entry.minutes;
		row.total += entry.minutes;
		if (money) row.cost = (row.cost ?? 0) + costOf(entry, person);
	}
	const list = [...rows.values()].sort(
		(a, b) => (a.projectName ?? '\uffff').localeCompare(b.projectName ?? '\uffff', 'pl') || b.total - a.total
	);
	const result: { days: string[]; rows: TaskDayRow[]; dayTotals: number[]; total: number; cost?: number } = {
		days: [...days],
		rows: list,
		dayTotals: days.map((_, i) => list.reduce((sum, row) => sum + row.cells[i], 0)),
		total: list.reduce((sum, row) => sum + row.total, 0)
	};
	if (money) result.cost = list.reduce((sum, row) => sum + (row.cost ?? 0), 0);
	return result;
}

// ---------------------------------------------------------------- KPIs

export interface LedgerKpis {
	minutes: number;
	people: number;
	days: number;
	/** Average activity of the tracked time (%); null with no tracked time that has activity. */
	activity: number | null;
	overtime: number;
	/** Share of the time spent on a task (%). */
	taskedPercent: number;
	untasked: number;
	manual: number;
	manualCount: number;
	billable: number;
	/** Only with money. */
	cost?: number;
}

/** The tiles above the tabs. */
export function ledgerKpis(
	entries: readonly LedgerEntry[],
	people: readonly LedgerPerson[] = [],
	money = false
): LedgerKpis {
	const perDay = new Map<string, number>();
	let activeWeight = 0;
	let activeSum = 0;
	let tasked = 0;
	let manual = 0;
	let manualCount = 0;
	let billable = 0;
	let minutes = 0;
	for (const entry of entries) {
		minutes += entry.minutes;
		const key = `${entry.employeeId}|${entry.day}`;
		perDay.set(key, (perDay.get(key) ?? 0) + entry.minutes);
		if (entry.activity !== null) {
			activeWeight += entry.minutes;
			activeSum += entry.activity * entry.minutes;
		}
		if (entry.taskId) tasked += entry.minutes;
		if (entry.manual) {
			manual += entry.minutes;
			manualCount++;
		}
		if (entry.billable) billable += entry.minutes;
	}
	const overtime = [...perDay.values()].reduce((sum, m) => sum + Math.max(0, m - LEDGER_DAY_NORM_MIN), 0);
	const kpis: LedgerKpis = {
		minutes,
		people: new Set(entries.map((entry) => entry.employeeId)).size,
		days: new Set(entries.map((entry) => entry.day)).size,
		activity: activeWeight > 0 ? Math.round(activeSum / activeWeight) : null,
		overtime,
		taskedPercent: minutes > 0 ? Math.round((tasked / minutes) * 100) : 0,
		untasked: minutes - tasked,
		manual,
		manualCount,
		billable
	};
	if (money) {
		const byId = new Map(people.map((person) => [person.id, person]));
		kpis.cost = entries.reduce((sum, entry) => sum + costOf(entry, byId.get(entry.employeeId)), 0);
	}
	return kpis;
}

// ---------------------------------------------------------------- reports

export interface HoursBar {
	id: string;
	name: string;
	minutes: number;
	/** Each project's share of a person's bar. */
	segments?: { id: string; name: string; minutes: number }[];
	cost?: number;
	rate?: number | null;
}

/** Hours by project, most first (time without a project under the id ''). */
export function hoursByProject(entries: readonly LedgerEntry[], money = false, people: readonly LedgerPerson[] = []): HoursBar[] {
	const byId = new Map(people.map((person) => [person.id, person]));
	const bars = new Map<string, HoursBar>();
	for (const entry of entries) {
		const id = entry.projectId ?? '';
		const bar = bars.get(id) ?? { id, name: entry.projectName ?? '', minutes: 0 };
		bar.minutes += entry.minutes;
		if (money) bar.cost = (bar.cost ?? 0) + costOf(entry, byId.get(entry.employeeId));
		bars.set(id, bar);
	}
	return [...bars.values()].sort((a, b) => b.minutes - a.minutes);
}

/** Hours by person, most first, each bar split by project; with money, the person's cost and rate. */
export function hoursByPerson(entries: readonly LedgerEntry[], people: readonly LedgerPerson[], money = false): HoursBar[] {
	const byId = new Map(people.map((person) => [person.id, person]));
	const bars = new Map<string, HoursBar>();
	for (const entry of entries) {
		const person = byId.get(entry.employeeId);
		const bar = bars.get(entry.employeeId) ?? {
			id: entry.employeeId,
			name: person?.name ?? entry.employeeId,
			minutes: 0,
			segments: []
		};
		bar.minutes += entry.minutes;
		const projectId = entry.projectId ?? '';
		const segment = bar.segments!.find((s) => s.id === projectId);
		if (segment) segment.minutes += entry.minutes;
		else bar.segments!.push({ id: projectId, name: entry.projectName ?? '', minutes: entry.minutes });
		if (money) {
			bar.cost = (bar.cost ?? 0) + costOf(entry, person);
			bar.rate = person?.rate ?? entry.rate ?? null;
		}
		bars.set(entry.employeeId, bar);
	}
	return [...bars.values()].sort((a, b) => b.minutes - a.minutes);
}

export interface LedgerSprintLike extends SprintDates {
	id: string;
	name?: string | null;
}

/** Hours (and with money, cost) of each sprint, by the sprint's dates. */
export function bySprint(
	entries: readonly LedgerEntry[],
	sprints: readonly LedgerSprintLike[],
	people: readonly LedgerPerson[] = [],
	money = false
): HoursBar[] {
	const byId = new Map(people.map((person) => [person.id, person]));
	return sprints.map((sprint) => {
		const days = periodRange('sprint', new Date(), { sprint }).days;
		const of = filterEntries(entries, { days });
		const bar: HoursBar = {
			id: sprint.id,
			name: sprint.name ?? '',
			minutes: of.reduce((sum, entry) => sum + entry.minutes, 0)
		};
		if (money) bar.cost = of.reduce((sum, entry) => sum + costOf(entry, byId.get(entry.employeeId)), 0);
		return bar;
	});
}

/** A project's budget from Gauzy's project budget report (`IProjectBudgetLimitReport`). */
export interface LedgerBudgetReport {
	project?: { id?: string; name?: string | null } | null;
	budgetType?: string | null;
	budget?: number | null;
	spent?: number | null;
	spentPercentage?: number | null;
}

export interface BudgetRow {
	id: string;
	name: string;
	budget: number;
	spent: number;
	percent: number;
	/** cost budgets: budget − spent (negative: over the contract). */
	margin?: number;
}

/**
 * The budgets of the projects: hour budgets for everyone who sees the team; cost budgets (the contract's value against
 * the labour cost so far) only with money, else left out.
 */
export function projectBudgets(
	reports: readonly LedgerBudgetReport[] | null | undefined,
	money: boolean
): { hours: BudgetRow[]; contracts: BudgetRow[] } {
	const hours: BudgetRow[] = [];
	const contracts: BudgetRow[] = [];
	for (const report of reports ?? []) {
		const budget = toNumber(report.budget) ?? 0;
		if (!report.project?.id || budget <= 0) continue;
		const spent = toNumber(report.spent) ?? 0;
		const row: BudgetRow = {
			id: String(report.project.id),
			name: report.project.name ?? '',
			budget,
			spent,
			percent: Math.round((spent / budget) * 100)
		};
		if (report.budgetType === 'hours') hours.push(row);
		else if (money) contracts.push({ ...row, margin: budget - spent });
	}
	const byShare = (a: BudgetRow, b: BudgetRow) => b.percent - a.percent;
	return { hours: hours.sort(byShare), contracts: contracts.sort(byShare) };
}

// ---------------------------------------------------------------- day timeline

/** A time slot of Gauzy (10 minutes of a person's tracked time). */
export interface LedgerTimeSlot {
	startedAt?: string | Date | null;
	duration?: number | null;
	overall?: number | null;
}

export interface DayTimeline {
	/** Minutes from the day's midnight where the axis starts and ends (whole hours, at least 7:00–18:00). */
	axisStart: number;
	axisEnd: number;
	blocks: { entry: LedgerEntry; from: number; to: number }[];
	gaps: { from: number; to: number }[];
	activity: { from: number; to: number; percent: number }[];
	total: number;
	breaks: number;
	manual: number;
	activityAverage: number | null;
	first: number | null;
	last: number | null;
}

const minuteOfDay = (date: Date) => date.getHours() * 60 + date.getMinutes() + date.getSeconds() / 60;

/** Oś dnia: one person's entries of one day as blocks on an hour axis, the gaps between them, and the slots' activity. */
export function dayTimeline(entries: readonly LedgerEntry[], slots: readonly LedgerTimeSlot[] = []): DayTimeline {
	const sorted = [...entries].sort((a, b) => a.start.getTime() - b.start.getTime());
	const blocks = sorted.map((entry) => {
		const from = minuteOfDay(entry.start);
		const sameDay = dayKey(entry.end) === entry.day;
		return { entry, from, to: sameDay ? Math.max(from, minuteOfDay(entry.end)) : 24 * 60 };
	});
	const gaps: { from: number; to: number }[] = [];
	for (let i = 1; i < blocks.length; i++) {
		const end = Math.max(...blocks.slice(0, i).map((b) => b.to));
		if (blocks[i].from - end >= 10) gaps.push({ from: end, to: blocks[i].from });
	}
	const activity = slots
		.filter((slot) => slot.startedAt && (toNumber(slot.duration) ?? 0) > 0)
		.map((slot) => {
			const from = minuteOfDay(new Date(slot.startedAt!));
			const duration = toNumber(slot.duration)!;
			return {
				from,
				to: from + duration / 60,
				percent: Math.min(100, Math.round(((toNumber(slot.overall) ?? 0) / duration) * 100))
			};
		})
		.sort((a, b) => a.from - b.from);
	const first = blocks.length ? Math.min(...blocks.map((b) => b.from)) : null;
	const last = blocks.length ? Math.max(...blocks.map((b) => b.to)) : null;
	const slotTime = activity.reduce((sum, a) => sum + (a.to - a.from), 0);
	return {
		axisStart: Math.min(7 * 60, first === null ? 7 * 60 : Math.floor(first / 60) * 60),
		axisEnd: Math.max(18 * 60, last === null ? 18 * 60 : Math.ceil(last / 60) * 60),
		blocks,
		gaps,
		activity,
		total: sorted.reduce((sum, entry) => sum + entry.minutes, 0),
		breaks: gaps.reduce((sum, gap) => sum + gap.to - gap.from, 0),
		manual: sorted.filter((entry) => entry.manual).reduce((sum, entry) => sum + entry.minutes, 0),
		activityAverage:
			slotTime > 0
				? Math.round(activity.reduce((sum, a) => sum + a.percent * (a.to - a.from), 0) / slotTime)
				: null,
		first,
		last
	};
}

/** Minutes of the day as `HH:MM`. */
export function clockOf(minutes: number): string {
	const m = Math.max(0, Math.floor(minutes));
	return `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
}

// ---------------------------------------------------------------- alerts

export type LedgerAlertKind = 'missing' | 'long' | 'low-activity';

export interface LedgerAlert {
	kind: LedgerAlertKind;
	severity: 'high' | 'medium';
	employeeId: string;
	name: string;
	/** missing: the days without entries; long: the day; low-activity: none. */
	days: string[];
	minutes?: number;
	percent?: number;
}

/**
 * The alerts of the side panel, from the recent entries (the last two weeks):
 * - missing: a person who logs time (any entry in the entries given) has no entry on one of the last working days;
 * - long: a person's day (this week) above 10 h, or a timer running for more than 10 h;
 * - low-activity: a person's average activity this week below 35 %.
 */
export function ledgerAlerts(
	entries: readonly LedgerEntry[],
	people: readonly LedgerPerson[],
	now: Date = new Date()
): LedgerAlert[] {
	const alerts: LedgerAlert[] = [];
	const names = new Map(people.map((person) => [person.id, person.name]));
	const today = dayKey(now);
	const workdays: string[] = [];
	for (let day = fromDayKey(today); workdays.length < LEDGER_MISSING_DAYS; day = addDays(day, -1)) {
		if (!isWeekend(dayKey(day))) workdays.unshift(dayKey(day));
	}
	const thisWeek = dayKey(weekStart(now));
	const ids = [...new Set(entries.map((entry) => entry.employeeId))];
	for (const id of ids) {
		const own = entries.filter((entry) => entry.employeeId === id);
		const name = names.get(id) ?? id;
		const missing = workdays.filter((day) => !own.some((entry) => entry.day === day));
		// Today counts only once the working day is under way (after 10:00): a morning is no missing day.
		const missingShown = missing.filter((day) => day !== today || now.getHours() >= 10);
		if (missingShown.length) {
			alerts.push({ kind: 'missing', severity: 'high', employeeId: id, name, days: missingShown });
		}
		const perDay = new Map<string, number>();
		for (const entry of own) if (entry.day >= thisWeek) perDay.set(entry.day, (perDay.get(entry.day) ?? 0) + entry.minutes);
		for (const [day, minutes] of [...perDay.entries()].sort()) {
			if (minutes > LEDGER_LONG_DAY_MIN) {
				alerts.push({ kind: 'long', severity: 'high', employeeId: id, name, days: [day], minutes });
			}
		}
		const running = own.find((entry) => entry.running && entry.minutes > LEDGER_LONG_DAY_MIN);
		if (running && !alerts.some((a) => a.kind === 'long' && a.employeeId === id && a.days[0] === running.day)) {
			alerts.push({ kind: 'long', severity: 'high', employeeId: id, name, days: [running.day], minutes: running.minutes });
		}
		let weight = 0;
		let sum = 0;
		for (const entry of own) {
			if (entry.day >= thisWeek && entry.activity !== null) {
				weight += entry.minutes;
				sum += entry.activity * entry.minutes;
			}
		}
		// At least an hour of tracked time, so a few minutes do not raise it.
		if (weight >= 60 && sum / weight < LEDGER_LOW_ACTIVITY) {
			alerts.push({
				kind: 'low-activity',
				severity: 'medium',
				employeeId: id,
				name,
				days: [],
				percent: Math.round(sum / weight)
			});
		}
	}
	const order = { long: 0, missing: 1, 'low-activity': 2 } as const;
	return alerts.sort((a, b) => order[a.kind] - order[b.kind] || a.name.localeCompare(b.name, 'pl'));
}

/** Who works now: the running entries, longest first. */
export function workingNow(entries: readonly LedgerEntry[]): LedgerEntry[] {
	return entries.filter((entry) => entry.running).sort((a, b) => a.start.getTime() - b.start.getTime());
}

// ---------------------------------------------------------------- export

/**
 * Karta czasu as CSV (semicolon, decimal comma: Excel PL). The rate and cost columns are written only with money.
 */
export function ledgerCsv(grid: PersonDayGrid, money: boolean): string {
	const hours = (m: number) => (m / 60).toFixed(2).replace('.', ',');
	const head = ['Osoba', ...grid.days, 'Suma h', ...(money ? ['Stawka', 'Koszt'] : [])];
	const rows = grid.rows.map((row) => [
		row.person.name.replace(/;/g, ','),
		...row.cells.map(hours),
		hours(row.total),
		...(money ? [String(row.person.rate ?? ''), String(Math.round(row.cost ?? 0))] : [])
	]);
	return [head, ...rows].map((cells) => cells.join(';')).join('\n');
}

/**
 * [GARD] Projekty (portfolio): the figures of the Projekty page, from what the Gauzy API already keeps — the projects
 * (members, tags, budget, dates, client), their tasks and the time logged on them. Everything here is pure (no
 * Angular, no HTTP), so the type of a project, the sums, the filters and who sees money are tested alone.
 *
 * Nothing is invented: a figure Gauzy does not keep (the stages of a planning procedure and their dates) is not
 * computed here at all. Money (a contract's value, the labour cost, the margin) is computed only with
 * `money` = {@link LedgerAccess.money}; without it no project built here carries an amount.
 */
import { addDays, costOf, dayKey, fromDayKey, LedgerEntry, LedgerPerson } from './time-ledger';

// ---------------------------------------------------------------- type of a project

/** What kind of work a project is, read from its name: a general plan (POG), a local plan (MPZP), a study, or internal. */
export type ProjectKind = 'POG' | 'MPZP' | 'STUDIUM' | 'internal';
export const PROJECT_KINDS: readonly ProjectKind[] = ['POG', 'MPZP', 'STUDIUM', 'internal'];

/**
 * The kind of a project from its name, as the office names them (`188_PILCHOWICE_POG`, `193_DOBIEGNIEW_MPZP RADĘCIN`,
 * `170_PUCK_SUIKZP ZM. 3`): the abbreviation as a word of its own (between `_`, spaces, dots or dashes). A local plan
 * wins over a general one when a name has both (`POG` is the gmina's plan the MPZP follows); anything else is internal.
 */
export function projectKind(name: string | null | undefined): ProjectKind {
	const words = String(name ?? '')
		.toUpperCase()
		.split(/[^A-Z0-9ĄĆĘŁŃÓŚŹŻ]+/)
		.filter(Boolean);
	if (words.includes('MPZP')) return 'MPZP';
	if (words.includes('POG')) return 'POG';
	if (words.some((word) => word === 'SUIKZP' || word === 'STUDIUM')) return 'STUDIUM';
	return 'internal';
}

// ---------------------------------------------------------------- inputs (the API's JSON, loosely typed)

export interface PortfolioPersonInput {
	firstName?: string | null;
	lastName?: string | null;
	name?: string | null;
	email?: string | null;
	imageUrl?: string | null;
}

export interface PortfolioMemberInput {
	employeeId?: string | null;
	isManager?: boolean | null;
	employee?: { id?: string | null; fullName?: string | null; user?: PortfolioPersonInput | null } | null;
}

export interface PortfolioProjectInput {
	id?: string | null;
	name?: string | null;
	status?: string | null;
	isArchived?: boolean | null;
	isActive?: boolean | null;
	startDate?: string | Date | null;
	endDate?: string | Date | null;
	budget?: number | string | null;
	budgetType?: string | null;
	currency?: string | null;
	color?: string | null;
	imageUrl?: string | null;
	organizationContact?: { id?: string | null; name?: string | null } | null;
	members?: PortfolioMemberInput[] | null;
	tags?: { id?: string | null; name?: string | null; color?: string | null }[] | null;
}

/** A task's status record (`ITaskStatus`): its flags say which bucket it is in. */
export interface PortfolioStatusInput {
	id?: string | null;
	value?: string | null;
	name?: string | null;
	isTodo?: boolean | null;
	isInProgress?: boolean | null;
	isDone?: boolean | null;
}

export interface PortfolioTaskInput {
	id?: string | null;
	projectId?: string | null;
	status?: string | null;
	taskStatusId?: string | null;
	taskStatus?: PortfolioStatusInput | null;
	organizationSprintId?: string | null;
	isArchived?: boolean | null;
}

// ---------------------------------------------------------------- tasks by status

/** The four counts of a project's tasks, as the office reads its board. */
export type TaskBucket = 'todo' | 'progress' | 'review' | 'done';
export const TASK_BUCKETS: readonly TaskBucket[] = ['todo', 'progress', 'review', 'done'];

const DONE_VALUES = new Set(['done', 'completed', 'closed', 'cancelled', 'resolved']);
const REVIEW_VALUES = new Set(['ready-for-review', 'in-review', 'do-sprawdzenia-ai', 'review']);
const PROGRESS_VALUES = new Set(['in-progress', 'blocked', 'custom', 'active-progress']);

/**
 * The bucket of a task: by its status value first (the office's own `do-sprawdzenia-ai` is a review), then by the
 * flags of the organization's status record (done, in progress), else to do.
 */
export function taskBucket(task: PortfolioTaskInput, statuses: readonly PortfolioStatusInput[] = []): TaskBucket {
	const record =
		task.taskStatus ??
		(task.taskStatusId ? statuses.find((status) => status.id === task.taskStatusId) : null) ??
		statuses.find((status) => String(status.value ?? '').toLowerCase() === String(task.status ?? '').toLowerCase()) ??
		null;
	const value = String(record?.value ?? task.status ?? '')
		.trim()
		.toLowerCase();
	if (DONE_VALUES.has(value) || record?.isDone) return 'done';
	if (REVIEW_VALUES.has(value)) return 'review';
	if (PROGRESS_VALUES.has(value) || record?.isInProgress) return 'progress';
	return 'todo';
}

// ---------------------------------------------------------------- the portfolio

/** A project's state: Gauzy's project status, or archived. */
export type PortfolioState = 'open' | 'in-progress' | 'completed' | 'cancelled' | 'custom' | 'archived';
export const PORTFOLIO_STATES: readonly PortfolioState[] = [
	'open',
	'in-progress',
	'custom',
	'completed',
	'cancelled',
	'archived'
];

export interface PortfolioPerson {
	id: string;
	name: string;
	imageUrl: string | null;
	manager: boolean;
}

export interface PortfolioMoney {
	/** The contract's value: the project's cost budget, when it has one. */
	value: number | null;
	/** The labour cost of the hours logged (hours × the log's or the person's rate). */
	cost: number;
	/** value − cost, with a value. */
	margin: number | null;
	/** The share of the value the cost has used (%), with a value. */
	used: number | null;
	currency: string | null;
}

export interface PortfolioProject {
	id: string;
	name: string;
	kind: ProjectKind;
	client: { id: string; name: string } | null;
	state: PortfolioState;
	/** Completed, cancelled or archived: hidden unless „Pokaż zakończone”. */
	closed: boolean;
	start: string | null;
	end: string | null;
	/** Days from today to the end date (negative: past it); null without an end date or when closed. */
	daysLeft: number | null;
	/** Open and past its end date. */
	overdue: boolean;
	color: string | null;
	imageUrl: string | null;
	/** Managers first, then the other members, by name. */
	team: PortfolioPerson[];
	managers: PortfolioPerson[];
	tags: { id: string; name: string; color: string | null }[];
	tasks: Record<TaskBucket, number>;
	/** Not done. */
	open: number;
	/** Not done and in a sprint running today. */
	inSprint: number;
	/** All the time logged on the project (in the period read). */
	minutes: number;
	/** The time logged this calendar month. */
	monthMinutes: number;
	/** Each person's time on the project, most first (members without time are listed with 0). */
	hours: { id: string; name: string; minutes: number; manager: boolean }[];
	/** An hour budget (planned hours), when the project has one: visible to everyone who sees the project. */
	hourBudget: number | null;
	/** Only with money. */
	money?: PortfolioMoney;
}

const toNumber = (value: unknown): number | null => {
	const n = typeof value === 'string' ? parseFloat(value) : typeof value === 'number' ? value : NaN;
	return Number.isFinite(n) ? n : null;
};

const dayOf = (value: string | Date | null | undefined): string | null => {
	if (!value) return null;
	const date = new Date(value);
	return isNaN(date.getTime()) ? null : dayKey(date);
};

/** A person's name as the lists show it. */
export function memberName(member: PortfolioMemberInput): string {
	const user = member.employee?.user;
	return String(
		member.employee?.fullName ||
			user?.name ||
			[user?.firstName, user?.lastName].filter(Boolean).join(' ') ||
			user?.email ||
			''
	).trim();
}

/** The state of a project: archived wins over Gauzy's status; an unknown status is open. */
export function projectState(project: PortfolioProjectInput): PortfolioState {
	if (project.isArchived) return 'archived';
	const status = String(project.status ?? 'open').toLowerCase() as PortfolioState;
	return PORTFOLIO_STATES.includes(status) ? status : 'open';
}

export function isClosedState(state: PortfolioState): boolean {
	return state === 'completed' || state === 'cancelled' || state === 'archived';
}

export interface PortfolioInput {
	projects: readonly PortfolioProjectInput[];
	tasks?: readonly PortfolioTaskInput[];
	statuses?: readonly PortfolioStatusInput[];
	/** The time entries read (every person the reader may see). */
	entries?: readonly LedgerEntry[];
	/** The organization's people (names; with money, their rates). */
	people?: readonly LedgerPerson[];
	/** The sprints running today. */
	sprintIds?: readonly string[];
	now?: Date;
	money?: boolean;
	/** The organization's currency, for the amounts. */
	currency?: string | null;
}

/** The portfolio: one {@link PortfolioProject} per project, by name. */
export function buildPortfolio(input: PortfolioInput): PortfolioProject[] {
	const now = input.now ?? new Date();
	const today = dayKey(now);
	const monthStart = dayKey(new Date(now.getFullYear(), now.getMonth(), 1));
	const money = !!input.money;
	const sprints = new Set((input.sprintIds ?? []).map(String));
	const people = new Map((input.people ?? []).map((person) => [person.id, person]));

	const tasksOf = new Map<string, PortfolioTaskInput[]>();
	for (const task of input.tasks ?? []) {
		if (!task.projectId || task.isArchived) continue;
		const list = tasksOf.get(task.projectId) ?? [];
		list.push(task);
		tasksOf.set(task.projectId, list);
	}
	const entriesOf = new Map<string, LedgerEntry[]>();
	for (const entry of input.entries ?? []) {
		if (!entry.projectId) continue;
		const list = entriesOf.get(entry.projectId) ?? [];
		list.push(entry);
		entriesOf.set(entry.projectId, list);
	}

	return (input.projects ?? [])
		.filter((project) => !!project?.id)
		.map((project): PortfolioProject => {
			const id = String(project.id);
			const state = projectState(project);
			const closed = isClosedState(state);
			const start = dayOf(project.startDate);
			const end = dayOf(project.endDate);
			const daysLeft =
				end && !closed
					? Math.round((fromDayKey(end).getTime() - fromDayKey(today).getTime()) / 86_400_000)
					: null;

			const seen = new Set<string>();
			const team: PortfolioPerson[] = [];
			for (const member of project.members ?? []) {
				const memberId = String(member.employeeId ?? member.employee?.id ?? '');
				if (!memberId || seen.has(memberId)) continue;
				seen.add(memberId);
				team.push({
					id: memberId,
					name: memberName(member) || people.get(memberId)?.name || memberId,
					imageUrl: member.employee?.user?.imageUrl ?? people.get(memberId)?.imageUrl ?? null,
					manager: !!member.isManager
				});
			}
			team.sort((a, b) => Number(b.manager) - Number(a.manager) || a.name.localeCompare(b.name, 'pl'));

			const tasks: Record<TaskBucket, number> = { todo: 0, progress: 0, review: 0, done: 0 };
			let inSprint = 0;
			for (const task of tasksOf.get(id) ?? []) {
				const bucket = taskBucket(task, input.statuses ?? []);
				tasks[bucket]++;
				if (bucket !== 'done' && task.organizationSprintId && sprints.has(String(task.organizationSprintId))) inSprint++;
			}

			const entries = entriesOf.get(id) ?? [];
			const perPerson = new Map<string, number>();
			let minutes = 0;
			let monthMinutes = 0;
			for (const entry of entries) {
				minutes += entry.minutes;
				if (entry.day >= monthStart && entry.day <= today) monthMinutes += entry.minutes;
				perPerson.set(entry.employeeId, (perPerson.get(entry.employeeId) ?? 0) + entry.minutes);
			}
			const hours = [
				...team.map((person) => ({
					id: person.id,
					name: person.name,
					minutes: perPerson.get(person.id) ?? 0,
					manager: person.manager
				})),
				...[...perPerson.entries()]
					.filter(([personId]) => !seen.has(personId))
					.map(([personId, m]) => ({
						id: personId,
						name: people.get(personId)?.name ?? personId,
						minutes: m,
						manager: false
					}))
			].sort((a, b) => b.minutes - a.minutes || a.name.localeCompare(b.name, 'pl'));

			const budget = toNumber(project.budget);
			const budgetType = String(project.budgetType ?? '').toLowerCase();
			const result: PortfolioProject = {
				id,
				name: String(project.name ?? ''),
				kind: projectKind(project.name),
				client: project.organizationContact?.id
					? { id: String(project.organizationContact.id), name: String(project.organizationContact.name ?? '') }
					: null,
				state,
				closed,
				start,
				end,
				daysLeft,
				overdue: daysLeft !== null && daysLeft < 0,
				color: project.color ?? null,
				imageUrl: project.imageUrl ?? null,
				team,
				managers: team.filter((person) => person.manager),
				tags: (project.tags ?? [])
					.filter((tag) => !!tag?.id)
					.map((tag) => ({ id: String(tag.id), name: String(tag.name ?? ''), color: tag.color ?? null })),
				tasks,
				open: tasks.todo + tasks.progress + tasks.review,
				inSprint,
				minutes,
				monthMinutes,
				hours,
				hourBudget: budgetType === 'hours' && budget && budget > 0 ? budget : null
			};
			if (money) {
				const value = budgetType === 'cost' && budget && budget > 0 ? budget : null;
				const cost = entries.reduce((sum, entry) => sum + costOf(entry, people.get(entry.employeeId)), 0);
				result.money = {
					value,
					cost,
					margin: value === null ? null : value - cost,
					used: value === null ? null : Math.round((cost / value) * 100),
					currency: project.currency ?? input.currency ?? null
				};
			}
			return result;
		})
		.sort((a, b) => a.name.localeCompare(b.name, 'pl'));
}

// ---------------------------------------------------------------- filters

export interface PortfolioFilter {
	term?: string | null;
	kind?: ProjectKind | null;
	clientId?: string | null;
	/** A person on the project (a manager or a member). */
	personId?: string | null;
	state?: PortfolioState | null;
	/** Completed, cancelled and archived projects too. */
	showClosed?: boolean;
}

/** The projects the header's filters leave: words in the name, client, people or tags; kind; client; person; state. */
export function filterPortfolio(list: readonly PortfolioProject[], filter: PortfolioFilter): PortfolioProject[] {
	const term = String(filter.term ?? '')
		.trim()
		.toLowerCase();
	return list.filter((project) => {
		// A state picked by hand shows those projects, closed or not.
		if (!filter.showClosed && project.closed && !filter.state) return false;
		if (filter.kind && project.kind !== filter.kind) return false;
		if (filter.clientId && project.client?.id !== filter.clientId) return false;
		if (filter.personId && !project.team.some((person) => person.id === filter.personId)) return false;
		if (filter.state && project.state !== filter.state) return false;
		if (term) {
			const text = [
				project.name,
				project.client?.name,
				...project.team.map((person) => person.name),
				...project.tags.map((tag) => tag.name)
			]
				.join(' ')
				.toLowerCase();
			if (!text.includes(term)) return false;
		}
		return true;
	});
}

/** What the filters offer: the clients and the people of the projects, by name. */
export function portfolioOptions(list: readonly PortfolioProject[]): {
	clients: { id: string; name: string }[];
	people: { id: string; name: string; manager: boolean }[];
} {
	const clients = new Map<string, string>();
	const people = new Map<string, { id: string; name: string; manager: boolean }>();
	for (const project of list) {
		if (project.client) clients.set(project.client.id, project.client.name);
		for (const person of project.team) {
			const known = people.get(person.id);
			people.set(person.id, { id: person.id, name: person.name, manager: !!known?.manager || person.manager });
		}
	}
	return {
		clients: [...clients.entries()]
			.map(([id, name]) => ({ id, name }))
			.sort((a, b) => a.name.localeCompare(b.name, 'pl')),
		people: [...people.values()].sort((a, b) => a.name.localeCompare(b.name, 'pl'))
	};
}

// ---------------------------------------------------------------- KPIs

export interface PortfolioKpis {
	active: number;
	/** Active projects for a client (a gmina) and internal ones. */
	client: number;
	internal: number;
	monthMinutes: number;
	open: number;
	inSprint: number;
	/** Active projects past their end date. */
	overdue: number;
	/** Only with money: the contracts' value of the active projects, their cost so far and how many have a value. */
	value?: number;
	cost?: number;
	valued?: number;
}

/** The strip above the projects, over the projects shown (closed ones count only in hours and tasks if shown). */
export function portfolioKpis(list: readonly PortfolioProject[], money = false): PortfolioKpis {
	const active = list.filter((project) => !project.closed);
	const kpis: PortfolioKpis = {
		active: active.length,
		client: active.filter((project) => project.kind !== 'internal' || !!project.client).length,
		internal: active.filter((project) => project.kind === 'internal' && !project.client).length,
		monthMinutes: list.reduce((sum, project) => sum + project.monthMinutes, 0),
		open: list.reduce((sum, project) => sum + project.open, 0),
		inSprint: list.reduce((sum, project) => sum + project.inSprint, 0),
		overdue: active.filter((project) => project.overdue).length
	};
	if (money) {
		const valued = active.filter((project) => project.money?.value);
		kpis.value = valued.reduce((sum, project) => sum + (project.money?.value ?? 0), 0);
		kpis.cost = valued.reduce((sum, project) => sum + (project.money?.cost ?? 0), 0);
		kpis.valued = valued.length;
	}
	return kpis;
}

// ---------------------------------------------------------------- sorting (Lista)

export type PortfolioSortKey = 'name' | 'kind' | 'client' | 'manager' | 'end' | 'hours' | 'open' | 'state' | 'value';

const STATE_ORDER: Record<PortfolioState, number> = {
	'in-progress': 0,
	open: 1,
	custom: 2,
	completed: 3,
	cancelled: 4,
	archived: 5
};

/**
 * The list sorted by a column, ascending (1) or descending (-1). Projects without the value sorted by (no end date, no
 * contract value) go last either way; ties keep the order by name. `value` sorts by 0 without money.
 */
export function sortPortfolio(
	list: readonly PortfolioProject[],
	key: PortfolioSortKey,
	direction: 1 | -1 = 1
): PortfolioProject[] {
	const keyOf = (project: PortfolioProject): string | number | null => {
		switch (key) {
			case 'kind':
				return PROJECT_KINDS.indexOf(project.kind);
			case 'client':
				return project.client?.name || null;
			case 'manager':
				return project.managers[0]?.name ?? null;
			case 'end':
				return project.end;
			case 'hours':
				return project.minutes;
			case 'open':
				return project.open;
			case 'state':
				return STATE_ORDER[project.state];
			case 'value':
				return project.money?.value ?? null;
			default:
				return project.name;
		}
	};
	return [...list].sort((a, b) => {
		const x = keyOf(a);
		const y = keyOf(b);
		if (x === null || y === null) {
			if (x === null && y === null) return a.name.localeCompare(b.name, 'pl');
			return x === null ? 1 : -1;
		}
		const order = typeof x === 'string' ? x.localeCompare(String(y), 'pl') : x - (y as number);
		return order * direction || a.name.localeCompare(b.name, 'pl');
	});
}

/** Karty: open projects first, the nearest end date first, then those without one, by name. */
export function cardOrder(list: readonly PortfolioProject[]): PortfolioProject[] {
	return [...list].sort(
		(a, b) =>
			Number(a.closed) - Number(b.closed) ||
			(a.end === null ? 1 : 0) - (b.end === null ? 1 : 0) ||
			(a.end ?? '').localeCompare(b.end ?? '') ||
			a.name.localeCompare(b.name, 'pl')
	);
}

// ---------------------------------------------------------------- Oś czasu

export interface PortfolioTimeline {
	from: string;
	to: string;
	/** Month starts on the axis (every month, or every third one over a long span), as a share of the axis (%). */
	ticks: { at: number; month: number; year: number }[];
	today: number | null;
	rows: { project: PortfolioProject; left: number; width: number; openEnd: boolean; openStart: boolean }[];
	/** Projects without any date: listed under the axis, not drawn. */
	undated: PortfolioProject[];
}

/**
 * Oś czasu: each project with a date as a bar from its start to its end date, on an axis of whole months from the
 * earliest start to the latest end (today always in view). A project with only one date is drawn from it to today
 * (or from today to it), its open side marked.
 */
export function portfolioTimeline(list: readonly PortfolioProject[], now: Date = new Date()): PortfolioTimeline | null {
	const today = dayKey(now);
	const dated = list.filter((project) => project.start || project.end);
	const undated = list.filter((project) => !project.start && !project.end);
	if (!dated.length) return null;
	const spans = dated.map((project) => {
		let start = project.start ?? (project.end! < today ? project.end! : today);
		let end = project.end ?? (project.start! > today ? project.start! : today);
		if (end < start) [start, end] = [end, start];
		return { project, start, end, openStart: !project.start, openEnd: !project.end };
	});
	const min = [today, ...spans.map((s) => s.start)].sort()[0];
	const max = [today, ...spans.map((s) => s.end)].sort().reverse()[0];
	const first = fromDayKey(min);
	const last = fromDayKey(max);
	const axisFrom = new Date(first.getFullYear(), first.getMonth(), 1);
	const axisTo = new Date(last.getFullYear(), last.getMonth() + 1, 1);
	const span = Math.max(1, axisTo.getTime() - axisFrom.getTime());
	const at = (key: string) => ((fromDayKey(key).getTime() - axisFrom.getTime()) / span) * 100;
	const months = (axisTo.getFullYear() - axisFrom.getFullYear()) * 12 + axisTo.getMonth() - axisFrom.getMonth();
	const step = months > 18 ? 3 : 1;
	const ticks: PortfolioTimeline['ticks'] = [];
	for (let i = 0; i < months; i++) {
		const month = new Date(axisFrom.getFullYear(), axisFrom.getMonth() + i, 1);
		if (step === 1 || month.getMonth() % step === 0) {
			ticks.push({ at: at(dayKey(month)), month: month.getMonth(), year: month.getFullYear() });
		}
	}
	return {
		from: dayKey(axisFrom),
		to: dayKey(addDays(axisTo, -1)),
		ticks,
		today: at(today),
		rows: cardOrder(spans.map((s) => s.project)).map((project) => {
			const s = spans.find((item) => item.project === project)!;
			const left = at(s.start);
			// The end day is drawn whole.
			const right = at(dayKey(addDays(fromDayKey(s.end), 1)));
			return { project, left, width: Math.max(0.4, right - left), openStart: s.openStart, openEnd: s.openEnd };
		}),
		undated
	};
}

// ---------------------------------------------------------------- the period of hours

/**
 * From which day the time logs are read for the projects' hours: `defaultMonths` back (the projects without a start
 * date), or the earliest start date of a project when it is earlier — but never more than `maxMonths` back.
 */
export function hoursFrom(
	projects: readonly { startDate?: string | Date | null }[],
	now: Date = new Date(),
	defaultMonths = 12,
	maxMonths = 36
): string {
	const floor = dayKey(new Date(now.getFullYear(), now.getMonth() - maxMonths, 1));
	const base = dayKey(new Date(now.getFullYear(), now.getMonth() - defaultMonths, 1));
	const starts = projects.map((project) => dayOf(project.startDate)).filter((day): day is string => !!day);
	const earliest = [base, ...starts].sort()[0];
	return earliest < floor ? floor : earliest;
}

import { ITask } from '@gauzy/contracts';
import { SPRINT_COLUMNS, SprintColumn } from './current-sprint';

/**
 * [GARD] The two pages of the one sprint board: Tasks → Sprint (the sprint's tasks of everyone, `sprint`) and
 * Tasks → Moje zadania (one person's tasks, by default the reader's in the current sprint, `mine`).
 */
export type TaskBoardMode = 'sprint' | 'mine';

/** The sprint filter's entry for no sprint filter: every task of the person picked. */
export const ALL_SPRINTS = 'all';

/** The person filter's entry for everyone (no person filter). */
export const EVERYONE = 'all';

/** The most tasks of one person the board reads with no sprint filter (pages of 100). */
export const PERSON_TASKS_MAX = 1000;

/** The board's columns in each mode: on Moje zadania the tasks are someone's, so there is no "Nie przypisane". */
export function boardColumns(mode: TaskBoardMode): readonly SprintColumn[] {
	return mode === 'mine' ? SPRINT_COLUMNS.filter((column) => column !== 'unassigned') : SPRINT_COLUMNS;
}

/** The column a task stands in on the board of the mode: an open task of nobody stands with the open tasks on Moje zadania. */
export function boardColumnOf(column: SprintColumn, mode: TaskBoardMode): SprintColumn {
	return mode === 'mine' && column === 'unassigned' ? 'assigned' : column;
}

/** Where the board reads its tasks from: the sprint's (filtered on the page), one person's in every sprint, or none. */
export type TaskSource =
	| { kind: 'sprint'; sprintId: string }
	| { kind: 'person'; employeeId: string }
	| { kind: 'none'; reason: 'no-sprint' | 'pick-person' };

/**
 * The tasks to read for the filters: a sprint's tasks when a sprint is picked (the person and the project filter them
 * on the page); with no sprint filter, the person's tasks of every sprint; with no sprint filter and everyone, none
 * (the whole organization's history is thousands of tasks: the page asks to pick a person).
 */
export function taskSource(sprintId: string | null, allSprints: boolean, employeeId: string | null): TaskSource {
	if (!allSprints) return sprintId ? { kind: 'sprint', sprintId } : { kind: 'none', reason: 'no-sprint' };
	return employeeId ? { kind: 'person', employeeId } : { kind: 'none', reason: 'pick-person' };
}

/** The tasks of the person picked (one of the task's people); every task when no one is picked. */
export function tasksOfPerson<T extends Pick<ITask, 'members'>>(tasks: readonly T[], employeeId: string | null): T[] {
	if (!employeeId) return [...tasks];
	return tasks.filter((task) => (task.members ?? []).some((member) => String(member.id) === employeeId));
}

/** A person the person filter offers. */
export interface PersonOption {
	id: string;
	name: string;
	/** How many of the tasks read are theirs (null when the tasks read are not everyone's, so the count says nothing). */
	count: number | null;
	/** The signed-in person: listed first, as „Ja”. */
	me: boolean;
}

/** A known person: an employee of the organization as a list names them. */
export interface KnownPerson {
	id: string;
	label: string;
}

/**
 * The people of the person filter: the signed-in person first, then everyone else by name — the organization's people
 * the reader may list, and anyone on a task read (so a sprint's people are there even when the list cannot be read).
 */
export function personOptions(
	known: readonly KnownPerson[],
	tasks: readonly Pick<ITask, 'members'>[],
	meId: string | null,
	counted: boolean
): PersonOption[] {
	const names = new Map<string, string>();
	for (const person of known) if (person.id && !names.has(String(person.id))) names.set(String(person.id), person.label);
	const counts = new Map<string, number>();
	for (const task of tasks)
		for (const member of task.members ?? []) {
			const id = String(member.id);
			counts.set(id, (counts.get(id) ?? 0) + 1);
			if (!names.has(id)) {
				const user = member.user;
				const name = [user?.firstName, user?.lastName].filter(Boolean).join(' ').trim() || user?.email || id;
				names.set(id, name);
			}
		}
	if (meId && !names.has(meId)) names.set(meId, '');
	return [...names.entries()]
		.map(([id, name]) => ({ id, name, count: counted ? (counts.get(id) ?? 0) : null, me: id === meId }))
		.sort((a, b) => Number(b.me) - Number(a.me) || a.name.localeCompare(b.name, 'pl'));
}

/** The filters a board opens with. */
export interface BoardFilters {
	/** The person picked, or null for everyone. */
	employeeId: string | null;
	/** Whether no sprint filter is set (Moje zadania only). */
	allSprints: boolean;
	/** The sprint asked for by the address, if any (else the current sprint). */
	sprintId: string | null;
	projectIds: string[];
}

/** The filters as the address gives them: `?person=me|all|<id>&sprint=all|<id>&project=<id>`. */
export interface BoardQuery {
	person?: string | null;
	sprint?: string | null;
	project?: string | string[] | null;
}

/**
 * The filters a board opens with: on Moje zadania the reader (when they are an employee) in the current sprint, on
 * Sprint everyone; the address can name another person (`me`, `all` or an employee), a sprint (`all` on Moje zadania
 * only) and projects.
 */
export function initialFilters(mode: TaskBoardMode, query: BoardQuery, meId: string | null): BoardFilters {
	const person = query.person?.trim() || null;
	const employeeId =
		person === EVERYONE ? null : person === 'me' ? meId : (person ?? (mode === 'mine' ? meId : null));
	const sprint = query.sprint?.trim() || null;
	const allSprints = mode === 'mine' && sprint === ALL_SPRINTS;
	const projects = Array.isArray(query.project) ? query.project : query.project ? [query.project] : [];
	return {
		employeeId: employeeId || null,
		allSprints,
		sprintId: sprint && sprint !== ALL_SPRINTS ? sprint : null,
		projectIds: projects.map(String).filter(Boolean)
	};
}

import { ITask } from '@gauzy/contracts';

/** [GARD] The filter's entry for the tasks that have no project. */
export const NO_PROJECT = 'no-project';

/** A project with tasks in the sprint shown, as the board's project filter lists it. */
export interface SprintBoardProject {
	/** The project's id, or `NO_PROJECT` for the tasks without one. */
	id: string;
	/** The project's name; empty for `NO_PROJECT`, which the page names in the reader's language. */
	name: string;
	/** How many of the sprint's tasks are in it. */
	count: number;
}

/** The project a task is filed under in the filter: its own project, or `NO_PROJECT`. */
export function projectKeyOf(task: Pick<ITask, 'projectId' | 'project'>): string {
	const id = task.projectId ?? task.project?.id ?? null;
	return id ? String(id) : NO_PROJECT;
}

/**
 * [GARD] The projects of a sprint's tasks, by name, each with how many of the tasks it has; the tasks without a
 * project last. A sprint belongs to the organization, so its tasks come from any project, each keeping its own.
 */
export function projectsOfTasks(tasks: readonly ITask[]): SprintBoardProject[] {
	const projects = new Map<string, SprintBoardProject>();
	for (const task of tasks) {
		const id = projectKeyOf(task);
		const known = projects.get(id);
		if (known) {
			known.count++;
			if (!known.name && task.project?.name) known.name = task.project.name;
		} else {
			projects.set(id, { id, name: id === NO_PROJECT ? '' : (task.project?.name ?? ''), count: 1 });
		}
	}
	return [...projects.values()].sort(
		(a, b) =>
			Number(a.id === NO_PROJECT) - Number(b.id === NO_PROJECT) || a.name.localeCompare(b.name, 'pl')
	);
}

/**
 * The projects picked in the filter that the sprint shown has tasks in. A project picked on another sprint and absent
 * from this one filters nothing here, so a sprint is never shown empty because of a pick the list no longer offers.
 */
export function pickedProjects(picked: readonly string[], projects: readonly SprintBoardProject[]): string[] {
	const present = new Set(projects.map((project) => project.id));
	return picked.filter((id) => present.has(id));
}

/** [GARD] The tasks of the projects picked (one or several); every task when none is picked: the default. */
export function tasksOfProjects<T extends Pick<ITask, 'projectId' | 'project'>>(tasks: readonly T[], picked: readonly string[]): T[] {
	if (!picked.length) return [...tasks];
	const wanted = new Set(picked);
	return tasks.filter((task) => wanted.has(projectKeyOf(task)));
}

import { ID, ITaskViewFilterGroup, ITaskViewGroupCount } from '@gauzy/contracts';
import { isFilterGroup } from './filter-tree';

/** A sprint as the views read it: its name, its project, its dates and whether it was marked completed. */
export interface SprintOption {
	id: ID;
	label: string;
	projectId?: ID | null;
	startDate?: string | Date | null;
	endDate?: string | Date | null;
	completed?: boolean;
}

const timeOf = (value: string | Date | null | undefined): number | null => {
	if (!value) return null;
	const at = new Date(value).getTime();
	return Number.isNaN(at) ? null : at;
};

/**
 * The projects a filter keeps the tasks to, or `null` when it keeps every project: the "project is any of" conditions
 * the whole filter must meet (the top group's when it joins with "and", or its only condition). A project condition
 * in an "or", or under a nested group, does not narrow the view as a whole, so it narrows nothing here.
 */
export function projectsOfFilter(tree: ITaskViewFilterGroup | null | undefined): ID[] | null {
	if (!tree || !tree.conditions?.length) return null;
	if (tree.op === 'or' && tree.conditions.length > 1) return null;
	let projects: ID[] | null = null;
	for (const node of tree.conditions) {
		if (isFilterGroup(node) || node.field !== 'project' || node.operator !== 'in' || !node.values?.length) continue;
		const values = node.values.map(String) as ID[];
		projects = projects ? projects.filter((id) => values.includes(id)) : values;
	}
	return projects;
}

/** Whether the filter names sprints anywhere: then the person asked for those sprints, and no other is added. */
export function filtersSprint(tree: ITaskViewFilterGroup | null | undefined): boolean {
	const visit = (group: ITaskViewFilterGroup): boolean =>
		(group.conditions ?? []).some((node) => (isFilterGroup(node) ? visit(node) : node.field === 'sprint'));
	return !!tree && visit(tree);
}

/**
 * The sprints a view grouped by sprint shows even with none of its tasks in them: the running and upcoming sprints
 * of the projects the filter keeps (of every project when it keeps them all). A filter on a person (or a status...)
 * so hides no sprint the team works in; an ended sprint shows only with tasks in it, so the past does not fill the
 * view. Their dates decide, as on the sprint board (a sprint's status is set by hand); one marked completed is left
 * out, and one without an end date has not ended. None when the filter names sprints itself.
 *
 * @param sprints The organization's sprints.
 * @param tree The filter the tasks were counted with.
 * @param now The moment to judge by, in milliseconds.
 */
export function standingSprints(
	sprints: readonly SprintOption[],
	tree: ITaskViewFilterGroup | null | undefined,
	now = Date.now()
): SprintOption[] {
	if (filtersSprint(tree)) return [];
	const projects = projectsOfFilter(tree);
	return sprints.filter((sprint) => {
		if (sprint.completed) return false;
		if (projects && !(sprint.projectId && projects.includes(sprint.projectId))) return false;
		const end = timeOf(sprint.endDate);
		return end === null || end >= now;
	});
}

/**
 * The platform's counts with the standing sprints it did not count added as empty groups, in the platform's order
 * (by name, the tasks without a sprint last), so each shows as a group of the list or a column of the board.
 */
export function withStandingSprints(
	counts: readonly ITaskViewGroupCount[],
	standing: readonly SprintOption[]
): ITaskViewGroupCount[] {
	const counted = new Set(counts.map((count) => String(count.key ?? '')));
	const added = standing
		.filter((sprint) => !counted.has(String(sprint.id)))
		.map((sprint) => ({ key: sprint.id, label: sprint.label, count: 0 }));
	if (!added.length) return [...counts];
	const none = (count: ITaskViewGroupCount) => !count.key;
	return [...counts, ...added].sort((a, b) =>
		none(a) ? 1 : none(b) ? -1 : (a.label ?? '').localeCompare(b.label ?? '')
	);
}

import { ID, ITaskViewFilterGroup, ITaskViewGroupCount } from '@gauzy/contracts';
import { isFilterGroup } from './filter-tree';

/** A sprint as the views read it: its name, its dates and whether it was marked completed. */
export interface SprintOption {
	id: ID;
	label: string;
	startDate?: string | Date | null;
	endDate?: string | Date | null;
	completed?: boolean;
}

const timeOf = (value: string | Date | null | undefined): number | null => {
	if (!value) return null;
	const at = new Date(value).getTime();
	return Number.isNaN(at) ? null : at;
};

/** Whether the filter names sprints anywhere: then the person asked for those sprints, and no other is added. */
export function filtersSprint(tree: ITaskViewFilterGroup | null | undefined): boolean {
	const visit = (group: ITaskViewFilterGroup): boolean =>
		(group.conditions ?? []).some((node) => (isFilterGroup(node) ? visit(node) : node.field === 'sprint'));
	return !!tree && visit(tree);
}

/**
 * The sprints a view grouped by sprint shows even with none of its tasks in them: the organization's running and
 * upcoming sprints. [GARD] A sprint belongs to the organization and holds tasks of any project, so a filter on a
 * project hides no sprint, as a filter on a person (or a status...) hides none the team works in. An ended sprint
 * shows only with tasks in it, so the past does not fill the view. Their dates decide, as on the sprint board (a
 * sprint's status is set by hand); one marked completed is left out, and one without an end date has not ended. None
 * when the filter names sprints itself.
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
	return sprints.filter((sprint) => {
		if (sprint.completed) return false;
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

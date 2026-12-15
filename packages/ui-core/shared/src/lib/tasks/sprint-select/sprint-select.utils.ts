import { ID, IOrganizationSprint, OrganizationSprintStatusEnum } from '@gauzy/contracts';

/** A sprint as the task forms list it. */
export type ListedSprint = Pick<IOrganizationSprint, 'id' | 'name' | 'status' | 'startDate' | 'endDate'>;

const timeOf = (value: Date | string | null | undefined): number | null => {
	if (!value) return null;
	const at = new Date(value).getTime();
	return Number.isNaN(at) ? null : at;
};

/**
 * The sprints a task can be put in: the running and the upcoming ones, earliest first.
 *
 * Their dates decide it, as on the sprint board, since a sprint's status is set by hand and is often empty: a sprint
 * that has ended is left out, and so is one marked completed. A sprint without an end date has not ended.
 *
 * @param sprints The organization's sprints.
 * @param now The moment to judge by, in milliseconds.
 * @returns The sprints to offer, the one that began first at the top.
 */
export function openSprints<T extends ListedSprint>(sprints: readonly T[], now = Date.now()): T[] {
	return sprints
		.filter((sprint) => sprint.status !== OrganizationSprintStatusEnum.COMPLETED)
		.filter((sprint) => {
			const end = timeOf(sprint.endDate);
			return end === null || end >= now;
		})
		.sort((a, b) => (timeOf(a.startDate) ?? 0) - (timeOf(b.startDate) ?? 0));
}

/**
 * [GARD] The current sprint: the open one whose days include `now`. A new task goes into it unless the person picks
 * another or none. Null between two sprints (a weekend) and when the organization has no sprint. One sprint runs at a
 * time; of older data with several, the shortest, then the latest begun, as the sprint board opens.
 *
 * @param sprints The organization's sprints.
 * @param now The moment to judge by, in milliseconds.
 */
export function runningSprint<T extends ListedSprint>(sprints: readonly T[], now = Date.now()): T | null {
	const running = openSprints(sprints, now)
		.filter((sprint) => {
			const start = timeOf(sprint.startDate);
			const end = timeOf(sprint.endDate);
			return start !== null && end !== null && start <= now && now <= end;
		})
		.sort((a, b) => {
			const length = (sprint: T) => timeOf(sprint.endDate)! - timeOf(sprint.startDate)!;
			return length(a) - length(b) || timeOf(b.startDate)! - timeOf(a.startDate)!;
		});
	return running[0] ?? null;
}

/**
 * [GARD] Whether a task form states the task's sprint when it saves. A new task always does (the sprint picked, or
 * none). A task being edited does only when the sprint was changed: a form opened on a task read without its sprint
 * must not take the task out of it.
 *
 * @param editing Whether the form edits a task that exists.
 * @param original The sprint the task had when the form opened.
 * @param value The sprint the form holds now.
 */
export function statesSprint(editing: boolean, original: ID | null | undefined, value: ID | null | undefined): boolean {
	return !editing || (original ?? null) !== (value ?? null);
}

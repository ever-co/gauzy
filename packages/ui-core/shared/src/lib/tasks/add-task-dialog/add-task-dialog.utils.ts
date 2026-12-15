import { ID, IOrganizationProject, IOrganizationSprint, OrganizationSprintStatusEnum } from '@gauzy/contracts';

/**
 * Whether `project` may stay selected once the dialog's project list is narrowed to the client
 * `organizationContactId`.
 *
 * No client means no narrowing, so every project stays (the dialog's default). With a client, the
 * project must belong to it: a project of another client, or of no client, is no longer listed.
 *
 * @param project The selected project, if any.
 * @param organizationContactId The client the project list is narrowed to, if any.
 * @returns `true` when the project can stay selected, `false` when it should be cleared.
 */
export function isProjectOfClient(
	project: Pick<IOrganizationProject, 'organizationContactId' | 'organizationContact'> | null | undefined,
	organizationContactId: ID | null | undefined
): boolean {
	if (!organizationContactId || !project) {
		return true;
	}
	return (project.organizationContactId ?? project.organizationContact?.id) === organizationContactId;
}

/** A sprint as the Add task dialog lists it. */
export type ListedSprint = Pick<IOrganizationSprint, 'id' | 'name' | 'status' | 'startDate' | 'endDate'>;

const timeOf = (value: Date | string | null | undefined): number | null => {
	if (!value) return null;
	const at = new Date(value).getTime();
	return Number.isNaN(at) ? null : at;
};

/**
 * The sprints a new task can be put in: the running and the upcoming ones, earliest first.
 *
 * Their dates decide it, as on the sprint board, since a sprint's status is set by hand and is often empty: a sprint
 * that has ended is left out, and so is one marked completed. A sprint without an end date has not ended.
 *
 * @param sprints The project's sprints.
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
 * The lists that open over the dialog: ng-select's panel (sprint, project, parent task, status...), nb-select's
 * options (modules) and the due date's calendar. Each closes itself on Escape, and only exists while open.
 */
const OPEN_LIST_SELECTOR = '.ng-dropdown-panel, nb-option-list, nb-datepicker-container';

/**
 * Whether a list is open over the dialog, so that Escape is the list's to close and not the dialog's.
 *
 * @param root Where the lists are attached: the document, as they open on the page's body.
 */
export function isListOpen(root: ParentNode): boolean {
	return !!root.querySelector(OPEN_LIST_SELECTOR);
}

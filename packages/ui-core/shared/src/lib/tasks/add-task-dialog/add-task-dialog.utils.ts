import { ID, IOrganizationProject } from '@gauzy/contracts';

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

// [GARD] The sprints a task form offers are the organization's: see `../sprint-select/sprint-select.utils`.
export { openSprints } from '../sprint-select/sprint-select.utils';
export type { ListedSprint } from '../sprint-select/sprint-select.utils';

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

// The redesigned Goals page (PR #12215) is a flat table: every objective is a `.goal-row`, and its key
// results (`.key-result-row`) and its "Add new key result" link (`.add-row`) follow it as SIBLINGS, shown
// only while the objective is expanded. There is no selection any more: each row carries its own actions
// (`button.row-action`), a click on an objective row opens its details in the column beside the list
// (`ga-goal-details` embedded, actions in `.panel-actions`), and a click on a key-result row opens the key
// result details dialog. Every list selector is scoped to `.goals-list` so it never matches that column.
const goalRowByName = (name: string) => `.goals-list .goal-row:has(.name-text:has-text("${name}"))`;
// Key-result and add rows are siblings of their objective's row, so a name-based `:has()` cannot tell
// whose they are once two objectives are expanded. goals.component.html stamps each with
// `data-parent-goal-id` (the objective row's own id is `data-goal-id`); Goals.po reads the id off OUR
// objective's row and scopes by it.
const keyResultRowByGoalId = (goalId: string) => `.goals-list .key-result-row[data-parent-goal-id="${goalId}"]`;

export const GoalsPage = {
	// "Add new Objective": the solid success button in the page header's action slot. Since the redesign it
	// is a plain header button (no ngx-gauzy-button-action around it) and still the only success button there.
	addButtonCss: '.gauzy-button-container button[status="success"]',
	// "Add new Objective" opens an nb-popover (#createObjectivePopover) whose nb-list holds the
	// "Create new" / "Create from preset" items. Scope to nb-popover so .nth(0) hits that list and
	// NOT the Quick-Settings sidebar list, which also matches `nb-list[role="list"] nb-list-item`
	// and (being off-screen) caused an "Element is outside of the viewport" click failure.
	optionDropdownCss: 'nb-popover nb-list[role="list"] nb-list-item',
	// "Add new Key Result" is the "+" row action on the objective's row. It exists whether or not the
	// objective is expanded (the `.add-row` link under the key results does not), so it is the hook.
	// Scoped to `.goal-row`: key-result rows have no "+" action, and the details column is outside the list.
	addKeyResultButtonCss: '.goals-list .goal-row button.row-action:has(nb-icon[icon="plus-outline"])',
	nameInputCss: '[formcontrolname="name"]',
	ownerDropdownCss: '[formcontrolname="ownerId"]',
	dropdownOptionCss: '.option-list nb-option',
	leadDropdownCss: '#objective-lead',
	// The objective form's "deadline" (time frame) is a REQUIRED nb-select (deadline:
	// ['', Validators.required]); without picking one the Save button stays disabled and no goal is
	// created. The seed always provides active future time frames (Annual-<year> + quarters), so the
	// select renders options under `.option-list nb-option`.
	// NOTE: `#objective-deadline` is TWO different controls in edit-objective.component.html — an
	// nb-select when the organization has time frames, and a plain "Add Time Frame" button when it has
	// none (the id is reused). Goals.po handles both.
	deadlineDropdownCss: '#objective-deadline',
	// EditTimeFrameComponent, opened by that button (and reused by the Goals settings page).
	timeFrameDialogCss: 'ga-edit-time-frame',
	timeFrameNameInputCss: 'ga-edit-time-frame #time-frame-title',
	timeFrameStartDateCss: 'ga-edit-time-frame #start-date',
	timeFrameEndDateCss: 'ga-edit-time-frame #end-date',
	timeFrameSaveButtonCss: 'ga-edit-time-frame nb-card-footer > button[status="success"]',
	// A key-result row: rendered only while its objective is expanded; a click on it opens the key
	// result details dialog (what the old toolbar "View" did for a selected key result).
	keyResultRowCss: '.goals-list .key-result-row',
	timeframeOptionCss: 'div.col-md-4 > nb-list[role="list"] nb-list-item',
	// Save on the objective / key-result / weight dialogs (unchanged by the redesign). NOT the delete
	// confirmation: that one has Cancel (basic) and Delete (danger) — see deleteConfirmButtonCss.
	confirmButtonCss: 'nb-card-footer > button[status="success"]',
	// The objective row's Edit action. Scoped to `.goal-row`: key-result rows carry an edit-outline action
	// too (it edits the key result), and so does the details column (outside `.goals-list`).
	editButtonCss: '.goals-list .goal-row button.row-action:has(nb-icon[icon="edit-outline"])',
	// "View" is now the objective row itself: a click on it (anywhere but its buttons) opens the details
	// column. The name cell is the part that is always shown at every list width.
	viewButtonCss: '.goals-list .goal-row .name-text',
	// The objective row's Delete action (deleteGoal -> the delete confirmation). The steps delete from the
	// details column instead (deleteButtonCss), as the old flow deleted from the details dialog.
	objectiveDeleteButtonCss: '.goals-list .goal-row button.row-action:has(nb-icon[icon="trash-2-outline"])',
	// Delete in the details column's header actions (Edit / Delete / Close); its icon is the only danger one.
	deleteButtonCss: 'ga-goal-details .panel-actions button:has(nb-icon[status="danger"])',
	// The delete confirmation (ga-goal-delete-confirm, replacing the shared alert): Delete is the
	// `status="danger"` button and answers 'yes'; Cancel is `status="basic"`. Its card, not its host, for
	// the visibility wait (see the dialog targets below).
	deleteConfirmDialogCss: 'ga-goal-delete-confirm nb-card',
	deleteConfirmButtonCss: 'ga-goal-delete-confirm nb-card-footer button[status="danger"]',
	toastrMessageCss: 'nb-toast.ng-trigger',
	keyResultInputCss: '#key-result-title',
	initialValueCss: '#initial-value',
	targetValueCss: '#target-value',
	toggleButtonCss: 'div.toggle',
	keyResultOwnerCss: '#key-result-owner',
	keyResultLeadCss: '#key-result-lead',
	tableRowCss: '.goals-list .goal-row',
	// The objective row's chevron: shows / hides its key results WITHOUT opening the details column
	// (it stops propagation). Its state is mirrored in the row's `aria-expanded`.
	rowToggleCss: '.row-toggle',
	// "Add New" (a progress update) in the key result details dialog's Updates section head. It is
	// `[hidden]="!isUpdatable"`, i.e. only while the objective's time frame has started and not ended.
	addDeadlineButtonCss: 'ga-keyresult-details .updates .section-head button',
	updatedValueCss: '#updated-value',
	// A key-result row's Weight (%) action (openKeyResultParameters).
	weightTypeButtonCss: '.goals-list .key-result-row button.row-action:has(i.fa-percentage)',
	weightParameterDropdownCss: '#key-result-weight',
	saveDeadlineButtonCss: 'div.d-flex > button[status="success"]',
	// The key-result UPDATE dialog (ga-keyresult-update) opens ON TOP of the key-result DETAILS dialog
	// (ga-keyresult-details), so both are mounted at once and the bare footer / `div.d-flex` selectors
	// above are ambiguous. Scope each control to its own dialog component.
	keyResultUpdateDialogCss: 'ga-keyresult-update',
	keyResultUpdateConfirmCss: 'ga-keyresult-update nb-card-footer > button[status="success"]',
	keyResultDetailsDialogCss: 'ga-keyresult-details',
	keyResultDetailsSaveCss: 'ga-keyresult-details div.d-flex > button[status="success"]',
	// "Did the click open it?" targets for the row actions. The cards, not the component hosts: a host is
	// an inline element around a block card, so the card is the reliable thing to wait on as visible.
	objectiveDialogCss: 'ga-objective-mutation nb-card',
	keyResultDialogCss: 'ga-edit-keyresults nb-card',
	keyResultParametersDialogCss: 'ga-key-result-parameters nb-card',
	keyResultDetailsCardCss: 'ga-keyresult-details nb-card',
	goalDetailsPanelCss: '.goals-detail ga-goal-details .panel',
	progressBarCss: '.goals-list nb-progress-bar',
	verifyGoalCss: '.goals-list .goal-row .name-text',
	// POLLUTION RESILIENCE: the shared seed/serial run can carry objectives from earlier specs, so a
	// blind nth(0) row may be the WRONG objective. These build selectors scoped to the row whose name
	// cell contains OUR unique (faker) goal name, or to rows stamped with that row's id, so every
	// expand / open / action is order-independent. Playwright's :has-text() does a (case-insensitive,
	// substring) text match.
	objectiveHeaderByName: goalRowByName,
	keyResultRowByGoalId,
	addRowByGoalId: (goalId: string) => `.goals-list .add-row[data-parent-goal-id="${goalId}"]`,
	addKeyResultButtonByName: (name: string) =>
		`${goalRowByName(name)} button.row-action:has(nb-icon[icon="plus-outline"])`,
	editButtonByName: (name: string) => `${goalRowByName(name)} button.row-action:has(nb-icon[icon="edit-outline"])`,
	weightTypeButtonByGoalId: (goalId: string) =>
		`${keyResultRowByGoalId(goalId)} button.row-action:has(i.fa-percentage)`,
	// The details column shows the objective's name as its title: proves the column is OUR objective's.
	goalDetailsTitleByName: (name: string) => `.goals-detail ga-goal-details .panel-title:has-text("${name}")`
};

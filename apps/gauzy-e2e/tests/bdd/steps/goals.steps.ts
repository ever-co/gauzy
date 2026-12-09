import { When } from '../../support/bdd';
import { faker } from '@faker-js/faker';
import { getPage } from '../../support/page-context';
import * as loginPage from '../../support/pages/Login.po';
import { LoginPageData } from '../../../src/support/Base/pagedata/LoginPageData';
import * as goalsPage from '../../support/pages/Goals.po';
import { GoalsPageData } from '../../../src/support/Base/pagedata/GoalsPageData';
import * as dashboardPage from '../../support/pages/Dashboard.po';
import { CustomCommands } from '../../support/commands';

// Converted 1:1 from the plain GoalsTest.spec.ts: the single test() -> one Scenario, each test.step()
// -> one When step whose body is the verbatim .po call sequence (verification folded in), so runtime
// behaviour is identical to the already-CI-tested spec. The `Given I am logged in as the default user`
// Background step is defined once in common.steps.ts. `goalName` is shared across steps, so it lives at
// module scope and is initialised at the start of the first step (one scenario per feature = no bleed).

// POLLUTION RESILIENCE: the suite shares ONE stateful DB and runs serially, so the static
// GoalsPageData.name can collide with objectives left by an earlier spec/run. A faker suffix makes
// THIS run's objective unique, and every downstream select-row / verify-exists / verify-deleted is
// scoped to it (order-independent).
let goalName = ' ';

When('I add a new goal', async () => {
	goalName = `${GoalsPageData.name} ${faker.string.uuid()}`;

	await getPage().goto('/#/pages/goals');
	// A hash-only goto() is a Playwright no-op when origin+path are unchanged, so the
	// SPA router can stay on the previous screen. Force the hash route explicitly.
	await getPage().evaluate(() => {
		if (!location.hash.includes('/pages/goals')) {
			location.hash = '#/pages/goals';
		}
	});
	await goalsPage.addButtonVisible();
	await goalsPage.clickAddButton(0);
	await goalsPage.selectOptionFromDropdown(0);
	await goalsPage.nameInputVisible();
	await goalsPage.enterNameInputData(goalName);
	await goalsPage.ownerDropdownVisible();
	await goalsPage.clickOwnerDropdown();
	await goalsPage.selectOwnerFromDropdown(GoalsPageData.owner);
	await goalsPage.leadDropdownVisible();
	await goalsPage.clickLeadDropdown();
	await goalsPage.selectLeadFromDropdown(0);
	// Deadline (time frame) is a REQUIRED field on the objective form — Save stays disabled until
	// it is set, so without this the goal is never created and verifyGoalExists fails.
	await goalsPage.deadlineDropdownVisible();
	await goalsPage.clickDeadlineDropdown();
	await goalsPage.selectDeadlineFromDropdown(0);
	await goalsPage.confirmButtonVisible();
	await goalsPage.clickConfirmButton();
	await goalsPage.waitMessageToHide();
	await goalsPage.verifyGoalExists(goalName);
});

// The Goals page was redesigned (PR #12215) from an accordion with a selection-driven toolbar into a flat
// list with per-row actions and a details column, so the steps below no longer "select" anything:
// clickTableRow EXPANDS our objective (its chevron), a key-result row click OPENS the key result details,
// Edit / Weight are the rows' own actions, and Delete is in the details column that the objective row opens.
When('I add a key result to the goal', async () => {
	await goalsPage.tableRowVisible();
	await goalsPage.clickTableRow(0, goalName);
	await goalsPage.addButtonVisible();
	await goalsPage.clickAddButton(1, goalName);
	await goalsPage.keyResultInputVisible();
	await goalsPage.enterKeyResultNameData(GoalsPageData.keyResultName);
	await goalsPage.keyResultOwnerDropdownVisible();
	await goalsPage.clickKeyResultOwnerDropdown();
	await goalsPage.selectKeyResultOwnerFromDropdown(0);
	await goalsPage.keyResultLeadDropdownVisible();
	await goalsPage.clickKeyResultLeadDropdown();
	await goalsPage.selectKeyResultLeadFromDropdown(0);
	await goalsPage.toggleButtonVisible();
	await goalsPage.clickToggleButton();
	await goalsPage.clickToggleButton();
	await goalsPage.confirmButtonVisible();
	await goalsPage.clickConfirmButton();
});

When('I add a new deadline to the key result', async () => {
	await goalsPage.waitMessageToHide();
	// Saving the key result re-read the list. Make sure our objective is expanded (idempotent: adding
	// a key result already expands it), then click OUR key-result row, which opens the key result
	// details (openKeyResultDetails) — the objective's details column has no deadline UI.
	await goalsPage.clickTableRow(0, goalName);
	await goalsPage.keyResultRowVisible(goalName);
	await goalsPage.clickKeyResultRow(0, goalName);
	await goalsPage.addNewDeadlineButtonVisible();
	await goalsPage.clickAddDeadlineButton();
	await goalsPage.updatedValueInputVisible();
	await goalsPage.enterUpdatedValueData(1);
	// Dialog-scoped: the update dialog is stacked on the details dialog, so the generic confirm/save
	// selectors are ambiguous and were leaving both overlays open over the list the next step needs.
	await goalsPage.confirmUpdateKeyResultVisible();
	await goalsPage.clickConfirmUpdateKeyResult();
	await goalsPage.saveDeadlineButtonVisible();
	await goalsPage.clickSaveDeadlineButton();
});

When('I add a weight parameter to the key result', async () => {
	await goalsPage.waitMessageToHide();
	// Closing the key-result details re-read the list. Weight (%) is now an action on the key-result
	// row itself, so make sure our objective is expanded and use OUR key result's action. Do NOT click
	// the key-result row here: that opens the key result details, not the weight dialog.
	await goalsPage.clickTableRow(0, goalName);
	await goalsPage.keyResultRowVisible(goalName);
	await goalsPage.weightTypeButtonVisible(goalName);
	await goalsPage.clickWeightTypeButton(0, goalName);
	await goalsPage.weightParameterDropdownVisible();
	await goalsPage.clickWeightParameterDropdown();
	await goalsPage.selectWeightParameterFromDropdown(GoalsPageData.weightParameter);
	await goalsPage.confirmButtonVisible();
	await goalsPage.clickConfirmButton();
});

When('I edit the goal', async () => {
	await goalsPage.waitMessageToHide();
	// Edit is OUR objective row's own action (the key-result rows' Edit edits the key result instead),
	// so there is nothing to select first; just let the list settle after the weight save.
	await goalsPage.ensureObjectiveSelected(0, goalName);
	await goalsPage.editButtonVisible(goalName);
	await goalsPage.clickEditButton(0, goalName);
	await goalsPage.ownerDropdownVisible();
	await goalsPage.clickOwnerDropdown();
	await goalsPage.selectOwnerFromDropdown(GoalsPageData.owner);
	await goalsPage.confirmButtonVisible();
	await goalsPage.clickConfirmButton();
});

When('I delete the goal', async () => {
	await goalsPage.waitMessageToHide();
	// "View" = a click on OUR objective's row, which opens its details in the column beside the list;
	// Delete there opens the delete confirmation (ga-goal-delete-confirm), whose Delete is the danger
	// button. The generic confirmButtonCss (a footer success button) does not exist on that dialog.
	await goalsPage.ensureObjectiveSelected(0, goalName);
	await goalsPage.viewButtonVisible(goalName);
	await goalsPage.clickViewButton(0, goalName);
	await goalsPage.deleteButtonVisible();
	await goalsPage.clickDeleteButton();
	await goalsPage.deleteConfirmButtonVisible();
	await goalsPage.clickDeleteConfirmButton();
	await goalsPage.waitMessageToHide();
	// Reload so the objectives grid re-queries after the delete. The old flow followed this with an
	// UNCONDITIONAL CustomCommands.login — a Cypress-era assumption that a reload drops the session.
	// It does not: the app restores it and CustomCommands.login's own `goto('/')` redirects straight
	// to the dashboard, so the login form never renders and the helper just burned its 24s waiting for
	// `h2#title`. (This step is only now reachable, so the stale assumption had never been exercised.)
	// Wait for the reload to settle into EITHER state, then re-login only if we really were logged out.
	await getPage().reload();
	await getPage()
		.locator('h2#title, nb-layout-header')
		.first()
		.waitFor({ state: 'visible', timeout: 60_000 })
		.catch(() => {});
	if (
		await getPage()
			.locator('h2#title')
			.first()
			.isVisible()
			.catch(() => false)
	) {
		await CustomCommands.login(loginPage, LoginPageData, dashboardPage);
	}
	await getPage().goto('/#/pages/goals');
	// Scope the verify-deleted to OUR goal name: the shared seed can carry objectives from earlier
	// specs/runs, so a blanket empty-grid check would be flaky.
	await goalsPage.verifyElementIsDeleted(goalName);
});

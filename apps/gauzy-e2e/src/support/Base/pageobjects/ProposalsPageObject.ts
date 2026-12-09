export const ProposalsPage = {
	gridButtonCss: 'div.layout-switch > button',
	registerProposalButtonCss: '.gauzy-button-container button[status="success"]',
	selectEmployeeDropdownCss: 'ga-employee-selector.employees',
	selectEmployeeDropdownOptionCss: 'div.ng-option',
	// Contact ng-select on the register form (formcontrolname="organizationContact"); registerProposal()
	// dereferences organizationContact.id, so a contact MUST be set or the create silently no-ops.
	contactDropdownCss: 'ga-contact-select',
	contactDropdownOptionCss: 'div.ng-option',
	jobPostUrlInputCss: '[formcontrolname="jobPostUrl"]',
	dateInputCss: '[formcontrolname="valueDate"]',
	jobPostContentInputCss: '[formControlName="jobPostContent"]',
	proposalContentInputCss: '[formControlName="proposalContent"]',
	addTagsDropdownCss: '#addTags',
	tagsDropdownOption: 'div.ng-option',
	// The register page keeps its footer Save; the redesigned edit page (#12199) has no footer and saves from
	// its header (`.pe-actions`), so the selector names both. Only one of them exists on either page.
	saveProposalButtonCss: 'nb-card-footer > button[status="success"], ngx-proposal-edit .pe-actions button.pe-action',
	selectTableRowCss: 'table > tbody > tr.angular2-smart-row',
	// "Job Title" column filter (custom InputFilterComponent -> setFilter({ field: 'jobPostContent' }),
	// a server-side LIKE on the job post content). The default seed (job-proposal plugin,
	// createDefaultProposals) adds 30 proposals per organization dated `startOf('day')` of the seed run —
	// the same valueDate as the one this spec registers — and the list is sorted by valueDate only and
	// paged by 10, so neither "our proposal is on page 1" nor "our proposal is row 0" holds without it.
	jobTitleFilterInputCss: 'th.angular2-smart-th.jobTitle input',
	// #9975 removed the toolbar's duplicate "Details" button: the View button — previously an
	// `underConstruction` placeholder — took over `(click)="details(selectedItem)"` and is now the only
	// way into the proposal details page. It is `class="action secondary"` and sits under
	// ngxPermissionsOnly="ORG_PROPOSALS_VIEW" rather than in the EDIT block. The old
	// `button.action.primary:has-text("Details")` matches ZERO elements — absent, not hidden. Keeping
	// the historical key name so the page-object/step names stay stable.
	// No text match: `action secondary` occurs exactly ONCE in proposal.component.html (the View
	// button), so the class pair alone identifies it and the selector cannot be broken by a language
	// change — unlike a `:has-text("View")` qualifier, which this suite's language-switching scenarios
	// would invalidate.
	detailsButtonCss: '.gauzy-button-container button.action.secondary',
	// On the proposal DETAILS page the Edit button is in the record page header actions (`.pd-actions`, #12199),
	// identified by its icon so a language switch cannot break it.
	editProposalButtonCss: 'ngx-proposal-details .pd-actions button.pd-action:has(nb-icon[icon="edit-outline"])',
	markAsStatusButtonCss: '.gauzy-button-container button.action.warning',
	deleteProposalButtonCss: '.gauzy-button-container button.action:has(nb-icon[icon="trash-2-outline"])',
	confirmDeleteButtonCss: 'nb-card-footer > button[status="danger"]',
	confirmStatusButtonCss: 'nb-card-footer > button[status="success"]',
	// A neutral spot to click so the tags dropdown closes: the register page's footer, or the edit page's
	// title (the redesigned edit page has no footer).
	cardBodyCss: 'nb-card-footer.text-left, ngx-proposal-edit h4.pe-title',
	backButtonCss: 'div.main > button[status="primary"]',
	toastrMessageCss: 'nb-toast.ng-trigger',
	verifyProposalCss: 'angular2-smart-table',
	// Status cell of a grid row (ga-status-badge renders `<div class="badge badge-success">` for
	// ACCEPTED). Scoped to the data rows so only the (filtered) proposal's own badge can satisfy it.
	acceptedProposalCss: 'table > tbody > tr.angular2-smart-row div.badge-success',
	manageTemplatesBtnCss: 'button.action[status="info"]:has-text("Templates")',
	addProposalTemplateBtnCss: '.gauzy-button-container button[status="success"]',
	editProposalTemplateBtnCss: '.gauzy-button-container button.action.primary:has-text("Edit")',
	deleteProposalTemplateBtnCss: '.gauzy-button-container button.action:has(nb-icon[icon="trash-2-outline"])',
	templateNameInputCss: 'div.form-group > input[formcontrolname="name"]',
	saveTemplateBtnCss: 'nb-card-footer.text-left > button[status="success"]',
	confirmDeleteTemplateBtnCss: 'nb-card-footer > button[status="primary"]',
	rejectDeleteBtnCss: 'nb-card-footer > button[status="basic"]',
	verifyProposalTemplateCss: 'div.ng-star-inserted',
	employeeMultiSelectCss: 'ga-employee-multi-select button.select-button',
	employeeMultiSelectDropdownOptionCss: '.option-list nb-option',
	headerTitleCss: 'ngx-header-title'
};

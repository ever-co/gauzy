import '../entities/internal';

import { ForbiddenException } from '@nestjs/common';
import { PermissionsEnum } from '@gauzy/contracts';
import { RequestContext } from '../context';
import {
	Candidate,
	CandidateInterview,
	Contact,
	Employee,
	Equipment,
	ExpenseCategory,
	Goal,
	Organization,
	OrganizationContact,
	OrganizationDepartment,
	OrganizationEmploymentType,
	OrganizationProject,
	OrganizationTeam,
	OrganizationVendor,
	Skill,
	Tag,
	Task,
	TimeOffPolicy
} from '../entities/internal';
import { relationEdges, relationGraphOf } from '../testing/relation-graph';
import { assertSensitiveRelationsAllowed } from './sensitive-relations.helper';
import { TRACKED_DATA_SENSITIVE_RELATIONS } from './tracked-data-sensitive-relations.config';

/**
 * A tag, a skill, a department or a project is a row the whole tenant reads, and `relations` is the client's: each
 * hop from such a row into a record with a read permission of its own asks for that permission. The walk runs here
 * over the relations the entities really declare, so an entry that names no relation does not pass for a gate.
 */
describe('records reached from a row every member reads', () => {
	let granted: PermissionsEnum[];

	beforeEach(() => {
		granted = [];
		jest.spyOn(RequestContext, 'currentRequestContext').mockReturnValue({} as any);
		jest.spyOn(RequestContext, 'hasPermission').mockImplementation((permission: PermissionsEnum) =>
			granted.includes(permission)
		);
	});

	afterEach(() => jest.restoreAllMocks());

	const cases: Array<[Function, string, PermissionsEnum]> = [
		[Tag, 'candidates', PermissionsEnum.ORG_CANDIDATES_VIEW],
		[Tag, 'employees', PermissionsEnum.ORG_EMPLOYEES_VIEW],
		[Tag, 'users', PermissionsEnum.ORG_USERS_VIEW],
		[Tag, 'organizationContacts', PermissionsEnum.ORG_CONTACT_VIEW],
		[Tag, 'invoices', PermissionsEnum.INVOICES_VIEW],
		[Tag, 'payments', PermissionsEnum.ORG_PAYMENT_VIEW],
		[Tag, 'expenses', PermissionsEnum.ORG_EXPENSES_VIEW],
		[Tag, 'incomes', PermissionsEnum.ORG_INCOMES_VIEW],
		[Tag, 'requestApprovals', PermissionsEnum.REQUEST_APPROVAL_VIEW],
		[Skill, 'employees', PermissionsEnum.ORG_EMPLOYEES_VIEW],
		[OrganizationDepartment, 'candidates', PermissionsEnum.ORG_CANDIDATES_VIEW],
		[OrganizationEmploymentType, 'candidates', PermissionsEnum.ORG_CANDIDATES_VIEW],
		[OrganizationVendor, 'expenses', PermissionsEnum.ORG_EXPENSES_VIEW],
		[Contact, 'candidate', PermissionsEnum.ORG_CANDIDATES_VIEW],
		[Employee, 'candidate', PermissionsEnum.ORG_CANDIDATES_VIEW],
		[Employee, 'timeSlotSessions', PermissionsEnum.CHANGE_SELECTED_EMPLOYEE],
		[Employee, 'expenses', PermissionsEnum.ORG_EXPENSES_VIEW],
		[OrganizationDepartment, 'members.expenses', PermissionsEnum.ORG_EXPENSES_VIEW],
		[OrganizationDepartment, 'members.invoiceItems', PermissionsEnum.INVOICES_VIEW],
		[Task, 'invoiceItems', PermissionsEnum.INVOICES_VIEW],
		[Organization, 'deals', PermissionsEnum.VIEW_SALES_PIPELINES],
		[Task, 'organization.deals', PermissionsEnum.VIEW_SALES_PIPELINES],
		[ExpenseCategory, 'expenses', PermissionsEnum.ORG_EXPENSES_VIEW],
		[TimeOffPolicy, 'timeOffRequests', PermissionsEnum.CHANGE_SELECTED_EMPLOYEE],
		[OrganizationTeam, 'assignedComments', PermissionsEnum.CHANGE_SELECTED_EMPLOYEE],
		[OrganizationContact, 'invoices', PermissionsEnum.INVOICES_VIEW],
		[OrganizationContact, 'payments', PermissionsEnum.ORG_PAYMENT_VIEW],
		[OrganizationContact, 'expenses', PermissionsEnum.ORG_EXPENSES_VIEW],
		[OrganizationContact, 'incomes', PermissionsEnum.ORG_INCOMES_VIEW],
		[OrganizationContact, 'timeLogs', PermissionsEnum.CHANGE_SELECTED_EMPLOYEE],
		[OrganizationProject, 'payments', PermissionsEnum.ORG_PAYMENT_VIEW],
		[OrganizationProject, 'expenses', PermissionsEnum.ORG_EXPENSES_VIEW],
		[OrganizationProject, 'invoiceItems', PermissionsEnum.INVOICES_VIEW],
		[OrganizationProject, 'organizationStrategicInitiatives', PermissionsEnum.CHANGE_SELECTED_EMPLOYEE],
		[Goal, 'organizationStrategicInitiative', PermissionsEnum.CHANGE_SELECTED_EMPLOYEE],
		[Candidate, 'documents', PermissionsEnum.ORG_CANDIDATES_DOCUMENTS_VIEW],
		[Candidate, 'educations', PermissionsEnum.ORG_CANDIDATES_VIEW],
		[Candidate, 'experience', PermissionsEnum.ORG_CANDIDATES_VIEW],
		[Candidate, 'interview', PermissionsEnum.ORG_CANDIDATES_VIEW],
		[Candidate, 'skills', PermissionsEnum.ORG_CANDIDATES_VIEW],
		[Candidate, 'source', PermissionsEnum.ORG_CANDIDATES_VIEW]
	];
	const named = cases.map(([root, path, permission]) => [root.name, path, permission, root] as const);

	it.each(named)('refuses %s.%s without %s, and answers it with', (_name, path, permission, root) => {
		expect(() => assertSensitiveRelationsAllowed(relationGraphOf(root), [path])).toThrow(ForbiddenException);
		expect(() => assertSensitiveRelationsAllowed(relationGraphOf(root), [path])).toThrow(new RegExp(permission));

		granted = [permission];
		expect(() => assertSensitiveRelationsAllowed(relationGraphOf(root), [path])).not.toThrow();
	});

	// A tag may belong to no tenant and be linked to the rows of several, so what its lists hold is not followed from
	// another row, whatever the caller holds. Read from the tag itself, `payments` asks for its permission (above).
	it('refuses the lists of a tag reached from another row, with or without the permission', () => {
		const load = () => assertSensitiveRelationsAllowed(relationGraphOf(Equipment), ['tags.payments']);
		expect(load).toThrow(ForbiddenException);

		granted = [PermissionsEnum.ORG_PAYMENT_VIEW];
		expect(load).toThrow(ForbiddenException);
	});

	it('leaves the relations the screens load on these rows alone', () => {
		const loaded: Array<[Function, string[]]> = [
			[Tag, ['tagType', 'organizationTeam']],
			[Skill, ['organizations']],
			[OrganizationDepartment, ['members', 'members.user', 'tags']],
			[OrganizationContact, ['projects', 'projects.members', 'members', 'members.user', 'tags', 'contact']],
			[OrganizationProject, ['organizationContact', 'members.employee.user', 'tags', 'teams']],
			[Employee, ['user', 'organizationPosition', 'tags', 'skills', 'contact', 'organizationDepartments']],
			[CandidateInterview, ['interviewers', 'technologies', 'personalQualities', 'candidate', 'candidate.user']]
		];

		for (const [root, relations] of loaded) {
			expect(() => assertSensitiveRelationsAllowed(relationGraphOf(root), relations)).not.toThrow();
		}
	});

	// An activity points at its employee and a time log at its team, a screenshot at its time slot, with no list on the
	// employee or the team: nothing loads under these names, nor under others. They take effect if a list is added.
	const NOT_DECLARED_YET = [
		'Employee.activities',
		'Employee.screenshots',
		'OrganizationTeam.timeLogs',
		'OrganizationTeam.activities'
	];

	it('names only relations the entities declare', () => {
		const declared = new Set(relationEdges().map(({ from, property }) => `${from}.${property}`));
		const gated = Object.entries(TRACKED_DATA_SENSITIVE_RELATIONS).flatMap(([entity, relations]) =>
			Object.keys(relations).map((relation) => `${entity}.${relation}`)
		);

		expect(gated.filter((relation) => !declared.has(relation))).toEqual(NOT_DECLARED_YET);
	});

	it('gates every relation that lands on a candidate from outside the hiring records', () => {
		const ungated = relationEdges()
			.filter(({ from, to }) => to === Candidate.name && !from.startsWith('Candidate'))
			.filter(({ from, property }) => !TRACKED_DATA_SENSITIVE_RELATIONS[from]?.[property])
			.map(({ from, property }) => `${from}.${property}`);

		expect(ungated).toEqual([]);
	});
});

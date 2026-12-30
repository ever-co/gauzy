import { PermissionsEnum } from '@gauzy/contracts';
import { SensitiveRelationConfig } from '../decorators/sensitive-relations.decorator';
import { RequestContext } from '../context';

/**
 * Tracked data — time logs, time slots, screenshots and application/URL activities — belongs to one
 * employee, and the automatic per-employee restriction in `TenantAwareCrudService` only ever applies to
 * the ROOT entity of a read. A client-supplied `relations` that starts from an entity the whole
 * organization may read therefore walks straight into everybody's tracked data:
 *
 *   GET /tasks/:id?relations[]=timeLogs.timeSlots.screenshots
 *   GET /organization-team/:id?relations[]=members.employee.timeSlots.screenshots
 *
 * Both are reachable with default EMPLOYEE permissions (`ORG_TASK_VIEW`, `ORG_TEAM_VIEW`).
 *
 * This table names the hops that cross FROM such a shared entity INTO an employee's tracked data, and
 * requires the permission that already governs reading another employee's data. It is keyed by the
 * entity the relation is loaded from, so the same relation name stays free where it is harmless.
 *
 * Deliberately NOT listed: `TimeLog.timeSlots` and `TimeSlot.screenshots`. Those reads start from a row
 * that is already scoped to the caller's own employee id — the desktop timer's retry queue and the
 * screenshot modal load exactly that — so gating them would break self-service without closing
 * anything: reaching another employee's slot needs one of the hops above first.
 */
export const TRACKED_DATA_SENSITIVE_RELATIONS: Readonly<Record<string, SensitiveRelationConfig>> = {
	Employee: {
		timeSlots: PermissionsEnum.CHANGE_SELECTED_EMPLOYEE,
		timeLogs: PermissionsEnum.CHANGE_SELECTED_EMPLOYEE,
		activities: PermissionsEnum.CHANGE_SELECTED_EMPLOYEE,
		screenshots: PermissionsEnum.CHANGE_SELECTED_EMPLOYEE,
		timesheets: PermissionsEnum.CHANGE_SELECTED_EMPLOYEE,
		timeSlotSessions: PermissionsEnum.CHANGE_SELECTED_EMPLOYEE,
		// The application of someone who is an employee now.
		candidate: PermissionsEnum.ORG_CANDIDATES_VIEW,
		expenses: PermissionsEnum.ORG_EXPENSES_VIEW,
		invoiceItems: PermissionsEnum.INVOICES_VIEW
	},
	Task: {
		timeLogs: PermissionsEnum.CHANGE_SELECTED_EMPLOYEE,
		activities: PermissionsEnum.CHANGE_SELECTED_EMPLOYEE,
		invoiceItems: PermissionsEnum.INVOICES_VIEW
	},
	ExpenseCategory: {
		expenses: PermissionsEnum.ORG_EXPENSES_VIEW
	},
	// The invitations a person accepted, under the grant `GET /invite` states. It is the only relation that leads to one.
	User: {
		invites: PermissionsEnum.ORG_INVITE_VIEW
	},
	// Everybody's requests under a policy its members may read.
	TimeOffPolicy: {
		timeOffRequests: PermissionsEnum.CHANGE_SELECTED_EMPLOYEE
	},
	// What a project was paid and what it cost is read under the grants `/payments`, `/expense` and `/invoice-item`
	// state; the project itself is open to every member who may read projects.
	OrganizationProject: {
		timeLogs: PermissionsEnum.CHANGE_SELECTED_EMPLOYEE,
		activities: PermissionsEnum.CHANGE_SELECTED_EMPLOYEE,
		payments: PermissionsEnum.ORG_PAYMENT_VIEW,
		expenses: PermissionsEnum.ORG_EXPENSES_VIEW,
		invoiceItems: PermissionsEnum.INVOICES_VIEW,
		organizationStrategicInitiatives: PermissionsEnum.CHANGE_SELECTED_EMPLOYEE
	},
	// An initiative may be kept to its teams or to the leadership. Its own routes apply that; a relation cannot, so it
	// asks for the grant of those who see every initiative (organization-strategic-initiative.service.ts `viewer`).
	Goal: {
		organizationStrategicInitiative: PermissionsEnum.CHANGE_SELECTED_EMPLOYEE
	},
	OrganizationTeam: {
		// A comment is read with the record it is on, which the comment routes check and a relation cannot.
		assignedComments: PermissionsEnum.CHANGE_SELECTED_EMPLOYEE,
		timeLogs: PermissionsEnum.CHANGE_SELECTED_EMPLOYEE,
		activities: PermissionsEnum.CHANGE_SELECTED_EMPLOYEE
	},
	// The other way round: the invoice line that bills a time log states what the client pays for it, so it is read
	// under the grant `/invoice-item` itself states, whoever may read the log.
	TimeLog: {
		invoiceItem: PermissionsEnum.INVOICES_VIEW
	},
	// The panel's verdicts on a candidate are read with ORG_CANDIDATES_VIEW (`/candidate-feedbacks`), so are the
	// relations that load them from an interview, a candidate or a criterion's rating: the interview routes are open to
	// the roles that run interviews (ORG_CANDIDATES_INTERVIEW_EDIT), which do not read verdicts by default.
	CandidateInterview: {
		feedbacks: PermissionsEnum.ORG_CANDIDATES_VIEW
	},
	Candidate: {
		feedbacks: PermissionsEnum.ORG_CANDIDATES_VIEW,
		documents: PermissionsEnum.ORG_CANDIDATES_DOCUMENTS_VIEW,
		educations: PermissionsEnum.ORG_CANDIDATES_VIEW,
		experience: PermissionsEnum.ORG_CANDIDATES_VIEW,
		interview: PermissionsEnum.ORG_CANDIDATES_VIEW,
		skills: PermissionsEnum.ORG_CANDIDATES_VIEW,
		source: PermissionsEnum.ORG_CANDIDATES_VIEW
	},
	CandidateCriterionsRating: {
		feedback: PermissionsEnum.ORG_CANDIDATES_VIEW
	},
	// Rows every member of the tenant reads (a tag, a skill, a department, ...), and the hops from them into records
	// that have a read permission of their own. Each hop states the permission of the route that serves the record.
	Tag: {
		candidates: PermissionsEnum.ORG_CANDIDATES_VIEW,
		employees: PermissionsEnum.ORG_EMPLOYEES_VIEW,
		users: PermissionsEnum.ORG_USERS_VIEW,
		organizationContacts: PermissionsEnum.ORG_CONTACT_VIEW,
		invoices: PermissionsEnum.INVOICES_VIEW,
		payments: PermissionsEnum.ORG_PAYMENT_VIEW,
		expenses: PermissionsEnum.ORG_EXPENSES_VIEW,
		incomes: PermissionsEnum.ORG_INCOMES_VIEW,
		requestApprovals: PermissionsEnum.REQUEST_APPROVAL_VIEW
	},
	Skill: {
		employees: PermissionsEnum.ORG_EMPLOYEES_VIEW
	},
	OrganizationDepartment: {
		candidates: PermissionsEnum.ORG_CANDIDATES_VIEW
	},
	OrganizationEmploymentType: {
		candidates: PermissionsEnum.ORG_CANDIDATES_VIEW
	},
	OrganizationVendor: {
		expenses: PermissionsEnum.ORG_EXPENSES_VIEW
	},
	Contact: {
		candidate: PermissionsEnum.ORG_CANDIDATES_VIEW
	},
	// A client is read with ORG_CONTACT_VIEW, which every employee holds by default; its money and the time tracked
	// for it are not.
	OrganizationContact: {
		invoices: PermissionsEnum.INVOICES_VIEW,
		payments: PermissionsEnum.ORG_PAYMENT_VIEW,
		expenses: PermissionsEnum.ORG_EXPENSES_VIEW,
		incomes: PermissionsEnum.ORG_INCOMES_VIEW,
		timeLogs: PermissionsEnum.CHANGE_SELECTED_EMPLOYEE
	}
};

/**
 * Relations that are gated only when their row is REACHED through another one, never when the read starts at it.
 *
 * An employee opens their own profile with their address (`GET /employee/:id?relations[0]=contact`), so
 * `Employee.contact` cannot go in the table above. Arriving at an employee from a team, a task or a project is another
 * matter: the row is a colleague's, and their home address and phone numbers are read with `ORG_EMPLOYEES_VIEW`.
 *
 * Their time off, their requests, their settings, their favorites and the comments assigned to them are theirs: the
 * routes that read those keep a member to their own, unless they may act for other employees.
 *
 * A person reads the accounts they sign in with from their own record (`GET /user/me?relations[0]=socialAccounts`). Those
 * of a user reached from another row are read with the grant the user list asks for.
 */
export const REACHED_ROW_SENSITIVE_RELATIONS: Readonly<Record<string, SensitiveRelationConfig>> = {
	Employee: {
		contact: PermissionsEnum.ORG_EMPLOYEES_VIEW,
		phoneNumbers: PermissionsEnum.ORG_EMPLOYEES_VIEW,
		timeOffRequests: PermissionsEnum.CHANGE_SELECTED_EMPLOYEE,
		requestApprovals: PermissionsEnum.CHANGE_SELECTED_EMPLOYEE,
		settings: PermissionsEnum.CHANGE_SELECTED_EMPLOYEE,
		favorites: PermissionsEnum.CHANGE_SELECTED_EMPLOYEE,
		assignedComments: PermissionsEnum.CHANGE_SELECTED_EMPLOYEE
	},
	User: {
		socialAccounts: PermissionsEnum.ORG_USERS_VIEW
	}
};

/**
 * Relation names {@link TRACKED_DATA_SENSITIVE_RELATIONS} and {@link REACHED_ROW_SENSITIVE_RELATIONS} declare, for the
 * cheap pre-filter that keeps an ordinary request from paying for an entity-metadata walk.
 */
export const TRACKED_DATA_SENSITIVE_RELATION_NAMES: ReadonlySet<string> = new Set(
	[TRACKED_DATA_SENSITIVE_RELATIONS, REACHED_ROW_SENSITIVE_RELATIONS]
		.flatMap((table) => Object.values(table))
		.flatMap((config: SensitiveRelationConfig) => Object.keys(config))
);

/**
 * Relation path segments that reach an employee's tracked data.
 */
const TRACKED_DATA_PATH_SEGMENTS: ReadonlySet<string> = new Set([
	'timeSlots',
	'screenshots',
	'activities',
	'timeLogs',
	'timesheet',
	'timesheets'
]);

/**
 * Drops the requested relations that reach tracked data, for a caller who may not act for other
 * employees.
 *
 * {@link TRACKED_DATA_SENSITIVE_RELATIONS} gates relations by the entity they are loaded from, which is
 * the right tool when the root row is shared. It cannot help where the root row itself may belong to
 * someone else — `GET /timesheet/timer/status/worked?employeeId=<teammate>` is allowed to name a
 * teammate, because the last-worked log is a team-presence feature — so those routes narrow instead.
 * Narrowing rather than refusing keeps every existing client working: the answer loses the tracked-data
 * rows, not the request.
 *
 * @param relations - The requested `relations` option.
 * @returns The relations to actually load.
 */
export function withoutTrackedDataRelations<T>(relations: T): T {
	if (RequestContext.hasPermission(PermissionsEnum.CHANGE_SELECTED_EMPLOYEE)) {
		return relations;
	}
	if (!Array.isArray(relations)) {
		// Only the string-array form reaches the routes that narrow; anything else is left to the
		// sensitive-relation walk, which runs before this.
		return relations;
	}
	return relations.filter(
		(relation: unknown) =>
			typeof relation !== 'string' ||
			!relation.split('.').some((segment: string) => TRACKED_DATA_PATH_SEGMENTS.has(segment))
	) as T;
}

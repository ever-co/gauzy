import { IBasePerTenantAndOrganizationEntityModel, ID } from './base-entity.model';
import { CurrencyCode, DecimalString } from './money.model';
import { IRequestApprovalEmployee } from './request-approval-employee.model';
import { IEmployee } from './employee.model';
import { IOrganizationTeam } from './organization-team.model';
import { IRequestApprovalTeam } from './request-approval-team.model';
import { ApprovalPolicyTypesStringEnum, IApprovalPolicy } from './approval-policy.model';
import { ITaggable } from './tag.model';

export enum RequestApprovalStatusTypesEnum {
	REQUESTED = 1,
	APPROVED = 2,
	REFUSED = 3
}

export const RequestApprovalStatus = {
	REQUESTED: 1,
	APPROVED: 2,
	REFUSED: 3
};

export interface IBaseRequestApprovalProperties extends IBasePerTenantAndOrganizationEntityModel {
	name: string;
	min_count: number;
	approvalPolicyId?: ID;
	approvalPolicy?: IApprovalPolicy;
	/** The value being committed, as an exact decimal, so a threshold policy can be applied to it. */
	amount?: DecimalString;
	/** The ISO currency `amount` is stated in. */
	currency?: CurrencyCode;
	/** Free text kept beside the request, for the approver's list. */
	note?: string;
}

interface IRequestApprovalAssociations extends ITaggable {
	employeeApprovals?: IRequestApprovalEmployee[];
	teamApprovals?: IRequestApprovalTeam[];
	employees?: IEmployee[];
	teams?: IOrganizationTeam[];
}

export interface IRequestApproval extends IBaseRequestApprovalProperties, IRequestApprovalAssociations {
	status: number;
	requestId: ID;
	requestType: ApprovalPolicyTypesStringEnum;
}

export interface IRequestApprovalCreateInput extends IBaseRequestApprovalProperties, IRequestApprovalAssociations {
	status?: number;
	/** The document the request is about. Polymorphic together with `requestType`. */
	requestId?: ID;
	/** What kind of document `requestId` names. */
	requestType?: ApprovalPolicyTypesStringEnum;
}

export interface IRequestApprovalFindInput extends IBasePerTenantAndOrganizationEntityModel {}

/**
 * Who decides a request approval, as the request-approval router and the settlers are told.
 */
export interface IRequestApprovalActor {
	/** The deciding user, or null when the decision has no signed-in user. */
	userId: ID | null;
	/** The deciding user's employee, when known. */
	employeeId?: ID | null;
	/** Whether the decider holds a tenant administrator role (`SUPER_ADMIN` or `ADMIN`), when known. */
	isTenantAdmin?: boolean;
}

/** What the request-approval router answers for one answer to a request approval. */
export interface IRequestApprovalRouteResult {
	/**
	 * True when the router governs the request and took the answer: the classic answer then records nothing of its
	 * own (no approver slot, no status, no linked record). False hands the answer back to the classic flow.
	 */
	handled: boolean;
	/** The request as the router left it, answered to the caller; the request as read is answered when omitted. */
	request?: IRequestApproval;
}

/**
 * The optional port the request-approval flow asks before it records an answer, and tells when a request is decided
 * outside that answer (a record's own approve or deny route, a platform flow that settles its own requests).
 *
 * Bound by the plugin that governs request approvals by its own rules; unbound (the default), every request approval
 * is answered and settled exactly as it is without it.
 *
 * Each call runs on the decision's open transaction, handed over as `transaction` (the ORM entity manager it runs
 * on), so what the router writes commits or rolls back with the decision. A router that throws refuses the decision:
 * nothing of it is written.
 */
export interface IRequestApprovalRouter<TTransaction = unknown> {
	/**
	 * Asked on every answer to a request approval (`PUT /request-approval/approval|refuse/:id` and their GraphQL
	 * mutations), after the request is read again under its row lock and before anything is written.
	 *
	 * @param request The request, as the locked read found it.
	 * @param verdict The answer: `APPROVED` or `REFUSED`.
	 * @param actor Who answers.
	 * @param transaction The answer's transaction.
	 */
	route(
		request: IRequestApproval,
		verdict: RequestApprovalStatusTypesEnum,
		actor: IRequestApprovalActor,
		transaction: TTransaction
	): Promise<IRequestApprovalRouteResult>;
	/**
	 * Told after a request approval was decided outside its own answer, once its new status is written.
	 *
	 * @param request The request, with the status it was given.
	 * @param status The status it was given.
	 * @param actor Who decided.
	 * @param transaction The decision's transaction.
	 */
	onSettledOutside(
		request: IRequestApproval,
		status: RequestApprovalStatusTypesEnum,
		actor: IRequestApprovalActor,
		transaction: TTransaction
	): Promise<void>;
}

/**
 * The injection token of the request-approval router. Core injects it with `@Optional() @Inject(…)`: when nothing
 * binds it, request approvals behave as they do without it.
 */
export const REQUEST_APPROVAL_ROUTER = 'REQUEST_APPROVAL_ROUTER';

import { ConflictException, NotFoundException } from '@nestjs/common';
import {
	ID,
	IRequestApproval,
	IRequestApprovalActor,
	StatusTypesEnum,
	StatusTypesMapRequestApprovalEnum
} from '@gauzy/contracts';
import { RequestContext } from '../core/context';
import { IOrganizationBoundary, isWithinOrganizationBoundary } from '../core/crud/organization-boundary';
import type { RequestApprovalVerdict } from './request-approval-decision';
import type { IRequestApprovalSettlerTransaction } from './request-approval-settler.registry';
import type {
	IRequestApprovalAnswerTransaction,
	IRequestApprovalLinkedDocument,
	RequestApprovalLinkedDocumentKind
} from './request-approval.service';

/** Whether a document of the organization named is the decision's to move. */
export type LinkedDocumentScope = (organizationId: ID | null | undefined) => boolean;

/**
 * The scope of a caller's answer: the caller's organization boundary, as the document's own service reads it (every
 * organization of the tenant for a tenant administrator).
 */
export const callerDocumentScope: LinkedDocumentScope = (organizationId) =>
	isWithinOrganizationBoundary(organizationId);

/**
 * The scope of a decision no caller makes (a completed workflow): the request's own organization, or every organization
 * of the tenant when the request names none.
 *
 * @param requestApproval The request.
 */
export function requestOrganizationScope(requestApproval: IRequestApproval): LinkedDocumentScope {
	const boundary = requestOrganizationBoundary(requestApproval);
	return (organizationId) => isWithinOrganizationBoundary(organizationId, boundary);
}

/** The request's organization as a boundary, or none when the request names no organization. */
function requestOrganizationBoundary(requestApproval: IRequestApproval): IOrganizationBoundary | null {
	if (!requestApproval.organizationId) {
		return null;
	}
	return { organizationId: requestApproval.organizationId };
}

/**
 * The settler of time-off requests: moves the time-off request a settling decision is about, on the decision's
 * transaction.
 *
 * The leave is read on the transaction, in the caller's tenant, withdrawn rows left out, and inside the decision's
 * scope ({@link callerDocumentScope} for an answer: the scope the leave's own service reads it in), and is not found
 * otherwise; it then moves as {@link moveTimeOff} moves it.
 *
 * @param requestApproval The request, as the decision's locked read found it, with the decision applied.
 * @param status The decision.
 * @param _actor Who decided: the leave moves the same whoever decided.
 * @param transaction The decision's transaction.
 * @throws NotFoundException when the leave is not in the decision's scope.
 * @throws ConflictException when the leave was decided otherwise.
 */
export async function settleTimeOffRequest(
	requestApproval: IRequestApproval,
	status: RequestApprovalVerdict,
	_actor: IRequestApprovalActor,
	{ statements, isInScope }: IRequestApprovalSettlerTransaction
): Promise<void> {
	const tenantId = settlementTenantOf(requestApproval);
	const timeOffStatus = StatusTypesMapRequestApprovalEnum[status] as StatusTypesEnum;
	const timeOff = await readLinkedDocument(statements, 'time-off', requestApproval.requestId, tenantId, isInScope);
	await moveTimeOff(statements, timeOff.id, tenantId, timeOffStatus);
}

/**
 * The settler of equipment sharings: moves the equipment sharing a settling decision is about, on the decision's
 * transaction, read as {@link settleTimeOffRequest} reads the leave.
 *
 * @param requestApproval The request, as the decision's locked read found it, with the decision applied.
 * @param status The decision.
 * @param _actor Who decided: the sharing moves the same whoever decided.
 * @param transaction The decision's transaction.
 * @throws NotFoundException when the sharing is not in the decision's scope.
 */
export async function settleEquipmentSharing(
	requestApproval: IRequestApproval,
	status: RequestApprovalVerdict,
	_actor: IRequestApprovalActor,
	{ statements, isInScope }: IRequestApprovalSettlerTransaction
): Promise<void> {
	const tenantId = settlementTenantOf(requestApproval);
	const sharingId = requestApproval.requestId;
	const sharing = await readLinkedDocument(statements, 'equipment-sharing', sharingId, tenantId, isInScope);
	await statements.moveEquipmentSharing(sharing.id, tenantId, status);
}

/** The tenant a settlement reads and writes in: the caller's, else the request's own. */
function settlementTenantOf(requestApproval: IRequestApproval): ID {
	return RequestContext.currentTenantId() ?? requestApproval.tenantId;
}

/**
 * Reads the document a request is about, inside the decision's scope.
 *
 * It is read under a row lock, held until the answer commits: the organization checked is the one the row holds
 * now, and stays so through the write that moves it. A plain read on MySQL (REPEATABLE READ) answers from the
 * transaction's snapshot, taken at the slots' read, so a document an administrator moved to another organization
 * since then still read as the former one, and the write (by id and tenant) then moved it in the new one.
 *
 * @throws NotFoundException when it is not there, or outside the decision's scope.
 */
async function readLinkedDocument(
	transaction: IRequestApprovalAnswerTransaction,
	kind: RequestApprovalLinkedDocumentKind,
	id: ID,
	tenantId: ID,
	isInScope: LinkedDocumentScope
): Promise<IRequestApprovalLinkedDocument> {
	const document = id && tenantId ? await transaction.readLinkedDocument(kind, id, tenantId, true) : null;

	if (!document || !isInScope(document.organizationId)) {
		throw new NotFoundException(`The ${kind} this request approval is about was not found.`);
	}

	return document;
}

/**
 * Moves the time-off request a decision is about.
 *
 * The leave moves only while it is `REQUESTED` (a compare-and-set, as the time-off route's own 409 states). A
 * leave can already carry the status this decision gives it — it was decided through its own route — and the
 * answer is written then, instead of being refused. Any other status stands, such as an administrator deciding an
 * approved leave the other way.
 *
 * After a compare-and-set that moved nothing, the leave is read again under a row lock: on MySQL (REPEATABLE READ)
 * a plain read answers from the transaction's snapshot, which predates a decision the time-off route committed
 * while the answer ran, and would still show the leave `REQUESTED`.
 *
 * A leave that moves takes its leave balance with it, by the time-off route's own rules (see
 * `IRequestApprovalAnswerTransaction.moveTimeOff`, ever-co/ever-gauzy#10183); a leave its own route decided has
 * settled its balance then.
 *
 * @param transaction The answer's transaction.
 * @param id The time-off request.
 * @param tenantId The caller's tenant.
 * @param status The status the decision gives it.
 * @throws ConflictException when the leave was decided otherwise.
 * @throws BadRequestException when its policy requires sufficient balance and its balances cannot cover it.
 */
async function moveTimeOff(
	transaction: IRequestApprovalAnswerTransaction,
	id: ID,
	tenantId: ID,
	status: StatusTypesEnum
): Promise<void> {
	if ((await transaction.moveTimeOff(id, tenantId, status)) > 0) {
		return;
	}
	if ((await transaction.readLinkedDocument('time-off', id, tenantId, true))?.status === status) {
		return;
	}
	throw new ConflictException('Request time off is Conflict');
}

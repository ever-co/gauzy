import { ApprovalPolicyTypesStringEnum, IRequestApproval, IRequestApprovalActor } from '@gauzy/contracts';
import type { MultiOrmEntityManager } from '../core/entities/subscribers/entity-event-subscriber.types';
import type { RequestApprovalVerdict } from './request-approval-decision';
import type { IRequestApprovalAnswerTransaction } from './request-approval.service';
import { LinkedDocumentScope, settleEquipmentSharing, settleTimeOffRequest } from './linked-document.settlement';

/**
 * The settler registry: what happens to a request type's own record when a request approval of that type is approved
 * or refused.
 *
 * A feature that files core request approvals of its own type registers one settler for it, once, when its code is
 * loaded. The settler runs on the decision's transaction, so what it writes commits with the decision and what it
 * throws refuses the decision (nothing of it is written), and it runs the same whether the decision comes from the
 * Approvals page, an approver's answer or a completed workflow (`RequestApprovalService.settleByWorkflow`). It does not
 * depend on the workflows feature. Who may decide a type's request is that type's decision gate, in
 * `linked-document-decision.gate.ts`.
 *
 * Time off and equipment sharing are registered here with the settlement they have always had.
 */

/** The decision's transaction, as a settler is handed it. */
export interface IRequestApprovalSettlerTransaction {
	/** The ORM entity manager the decision's transaction runs on: the settler writes its record on it. */
	readonly manager: MultiOrmEntityManager;
	/** The decision's own statements on that transaction: the request's lock, and the time-off and sharing moves. */
	readonly statements: IRequestApprovalAnswerTransaction;
	/**
	 * Whether a record of the organization named is the decision's to move: inside the caller's organization boundary
	 * for an answer, in the request's own organization for a workflow's decision.
	 */
	readonly isInScope: LinkedDocumentScope;
}

/**
 * Moves a request type's own record on a decision of one of its request approvals.
 *
 * @param request The request, as the decision's locked read found it, with the decision applied.
 * @param status The decision.
 * @param actor Who decided.
 * @param transaction The decision's transaction.
 */
export type RequestApprovalSettler = (
	request: IRequestApproval,
	status: RequestApprovalVerdict,
	actor: IRequestApprovalActor,
	transaction: IRequestApprovalSettlerTransaction
) => Promise<void>;

/** The settler of each request type, by type. */
const settlers = new Map<string, RequestApprovalSettler>();

/**
 * Registers the settler of a request type. A type has one settler: registering another one for a type that has one
 * fails, at boot, naming the type; registering the same settler again changes nothing.
 *
 * @param type The request type (`requestType`).
 * @param settle The settler.
 * @throws Error when the type is empty, the settler is not a function, or the type has another settler.
 */
export function registerRequestApprovalSettler(
	type: ApprovalPolicyTypesStringEnum | string,
	settle: RequestApprovalSettler
): void {
	assertSettlerRegistration(type, settle);

	const registered = settlers.get(type);
	if (registered === settle) {
		return;
	}
	if (registered) {
		throw new Error(`A request approval settler is already registered for the request type "${type}".`);
	}
	settlers.set(type, settle);
}

/**
 * The settler registered for a request type.
 *
 * @param type The request type.
 * @returns The settler, or null when the type has none.
 */
export function requestApprovalSettlerOf(type: string | null | undefined): RequestApprovalSettler | null {
	if (!type) {
		return null;
	}
	return settlers.get(type) ?? null;
}

/**
 * Runs the settler of a decided request's type, on the decision's transaction. A type without a settler moves nothing
 * (a business trip, a purchase or sales order, whose own flows settle them).
 *
 * @param request The request, as the decision's locked read found it, with the decision applied.
 * @param status The decision.
 * @param actor Who decided.
 * @param transaction The decision's transaction.
 */
export async function settleRequestApproval(
	request: IRequestApproval,
	status: RequestApprovalVerdict,
	actor: IRequestApprovalActor,
	transaction: IRequestApprovalSettlerTransaction
): Promise<void> {
	const settle = requestApprovalSettlerOf(request.requestType);
	if (!settle) {
		return;
	}
	await settle(request, status, actor, transaction);
}

/** Refuses a registration that names no type or no settler. */
function assertSettlerRegistration(type: unknown, settle: unknown): void {
	const namesType = typeof type === 'string' && type.length > 0;
	if (!namesType) {
		throw new Error('A request approval settler is registered for a request type, and none was named.');
	}
	if (typeof settle !== 'function') {
		throw new Error(`The request approval settler registered for "${type}" is not a function.`);
	}
}

registerRequestApprovalSettler(ApprovalPolicyTypesStringEnum.TIME_OFF, settleTimeOffRequest);
registerRequestApprovalSettler(ApprovalPolicyTypesStringEnum.EQUIPMENT_SHARING, settleEquipmentSharing);

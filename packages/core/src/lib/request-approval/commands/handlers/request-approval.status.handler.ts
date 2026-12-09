import { ICommandHandler, CommandHandler } from '@nestjs/cqrs';
import { RequestApprovalStatusCommand } from '../request-approval.status.command';
import { RequestApproval } from '../../request-approval.entity';
import { IRequestApprovalSettlement, RequestApprovalService } from '../../request-approval.service';
import { RequestApprovalVerdict } from '../../request-approval-decision';
import { assertMayDecideLinkedDocument } from '../../linked-document-decision.gate';
import { callerDocumentScope } from '../../linked-document.settlement';
import { settleRequestApproval } from '../../request-approval-settler.registry';

/**
 * Answers a request approval: `PUT /request-approval/approval/:id`, `PUT /request-approval/refuse/:id`, and the
 * GraphQL `approveRequestApproval` / `refuseRequestApproval` that dispatch the same command.
 *
 * The routes are open to `REQUEST_APPROVAL_EDIT`, which every employee holds, so the handler decides who may
 * answer: a designated approver of the request (their own employee slot, or an approver team they belong to) or a
 * tenant administrator; `min_count` decides when approvers' approvals approve the request; a decided request is a
 * conflict except to an administrator deciding it the other way (see `request-approval-decision.ts`).
 *
 * When the answer decides the request, the time-off request or equipment sharing it is about moves with it — and
 * only for a caller who could move that document through its own approve/refuse route, because this command is a
 * second door onto the same state change. The record of any other request type moves through the settler that type
 * registered (`registerRequestApprovalSettler`).
 *
 * The whole answer is one transaction (see {@link RequestApprovalService.answer}): the request is read again under a
 * row lock, the decision is made on what the lock found, and the slots, the request's status and the document are
 * written in the same commit. Two approvers answering at the same time answer one after the other, so the document
 * ends up with the request's own decision, and a refusal (403, 404, or the document's 409) leaves the request, its
 * slots and the document exactly as they were.
 */
@CommandHandler(RequestApprovalStatusCommand)
export class RequestApprovalStatusHandler implements ICommandHandler<RequestApprovalStatusCommand> {
	constructor(private readonly requestApprovalService: RequestApprovalService) {}

	public async execute(command?: RequestApprovalStatusCommand): Promise<RequestApproval> {
		const { requestApprovalId, status } = command;

		return await this.requestApprovalService.answer(
			requestApprovalId,
			status as RequestApprovalVerdict,
			(settlement) => this.settleLinkedDocument(settlement)
		);
	}

	/**
	 * Moves the document a settling decision is about, on the answer's transaction.
	 *
	 * The caller must pass the document's own approve/refuse gate; the settler registered for the request's type
	 * (`request-approval-settler.registry.ts`) then moves it, inside the caller's organization boundary.
	 *
	 * @param settlement The request as the locked read found it, what the answer did, who answered, and the transaction.
	 * @throws ForbiddenException when the caller does not pass the document's gate.
	 * @throws NotFoundException when the document is not in the caller's scope.
	 * @throws ConflictException when a time-off request was decided otherwise.
	 */
	private async settleLinkedDocument({
		requestApproval,
		outcome,
		actor,
		transaction,
		manager
	}: IRequestApprovalSettlement): Promise<void> {
		assertMayDecideLinkedDocument(requestApproval.requestType);

		const status = outcome.status as RequestApprovalVerdict;
		const settlerTransaction = { manager, statements: transaction, isInScope: callerDocumentScope };
		await settleRequestApproval(requestApproval, status, actor, settlerTransaction);
	}
}

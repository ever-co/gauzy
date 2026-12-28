import { ICommandHandler, CommandHandler } from '@nestjs/cqrs';
import { Inject, NotFoundException, Optional } from '@nestjs/common';
import { EntityManager, IsNull } from 'typeorm';
import { isMySQL, isPostgres } from '@gauzy/config';
import {
	ApprovalPolicyTypesStringEnum,
	ID,
	REQUEST_APPROVAL_ROUTER,
	StatusTypesEnum,
	StatusTypesMapRequestApprovalEnum
} from '@gauzy/contracts';
import { RequestContext } from '../../../core/context';
import { isWithinOrganizationBoundary } from '../../../core/crud/organization-boundary';
import { RequestApproval } from '../../../core/entities/internal';
import { TimeOffStatusCommand } from '../time-off.status.command';
import { TimeOffRequest } from '../../time-off-request.entity';
import { TypeOrmTimeOffRequestRepository } from '../../repository/type-orm-time-off-request.repository';
import { TypeOrmRequestApprovalRepository } from '../../../request-approval/repository/type-orm-request-approval.repository';
import { TimeOffBalanceDeductionService } from '../../../time-off-balance/time-off-balance-deduction.service';
import { typeOrmTimeOffBalanceLedger } from '../../../time-off-balance/time-off-balance-ledger';
import {
	CoreRequestApprovalRouter,
	notifyRequestApprovalSettledOutside
} from '../../../request-approval/request-approval.router';

@CommandHandler(TimeOffStatusCommand)
export class TimeOffStatusHandler implements ICommandHandler<TimeOffStatusCommand> {
	constructor(
		private readonly typeOrmTimeOffRequestRepository: TypeOrmTimeOffRequestRepository,
		private readonly typeOrmRequestApprovalRepository: TypeOrmRequestApprovalRepository,
		private readonly timeOffBalanceDeductionService: TimeOffBalanceDeductionService,
		@Optional()
		@Inject(REQUEST_APPROVAL_ROUTER)
		private readonly requestApprovalRouter?: CoreRequestApprovalRouter
	) {}

	/**
	 * Approves or denies a time-off request (`PUT /time-off-request/approval|denied/:id`, GraphQL
	 * `approveTimeOffRequest` / `denyTimeOffRequest`), and the request approval recorded beside it.
	 *
	 * Who may decide, and that a decided request may be decided again, are unchanged. What changed is how the two rows
	 * are written (follow-up listed on ever-co/ever-gauzy#11382), and that a decision moves the leave balance of the
	 * request's employees (ever-co/ever-gauzy#10183): see {@link decide}.
	 *
	 * @param command The request and the decision.
	 * @returns The request, as decided.
	 * @throws NotFoundException when the request is not one of the caller's tenant, or of an organization they reach.
	 */
	public async execute(command?: TimeOffStatusCommand): Promise<TimeOffRequest> {
		const { id, status } = command;
		// Both repositories are RAW (not tenant-aware): the request and its approval row must be
		// resolved inside the caller's tenant, or an admin of tenant A could approve / deny any tenant
		// B request by UUID (GHSA-gwpq-mmw7-vx85 class).
		const tenantId = RequestContext.currentTenantId();
		if (!id || !tenantId) {
			throw new NotFoundException('Request time off not found');
		}

		// The read that answers an unknown (or withdrawn) request with 404, as before.
		const timeOffRequest = await this.typeOrmTimeOffRequestRepository.findOneBy({ id, tenantId });
		if (!timeOffRequest || !isWithinOrganizationBoundary(timeOffRequest.organizationId)) {
			throw new NotFoundException('Request time off not found');
		}

		await this.decide(timeOffRequest.id, tenantId, status);

		return await this.typeOrmTimeOffRequestRepository.findOneBy({ id: timeOffRequest.id, tenantId });
	}

	/**
	 * Writes the decision on the request and on its request approval, in one transaction.
	 *
	 * The route used to read both rows, set their status in memory, and `save()` each copy on its own. A save writes
	 * every column its copy differs in from the stored row, so an edit of the leave that landed between the read and
	 * the save (its dates, its policy, its employees) was written back to what the read had found, and the two rows
	 * could end up disagreeing when two decisions, or a decision and an answer through the request approval's own
	 * route, crossed.
	 *
	 * Now, on one transaction: the request approval's row is locked first (`SELECT … FOR UPDATE` on PostgreSQL and
	 * MySQL; SQLite serializes the transaction instead), the lock the request approval's own answer route takes before
	 * it moves the leave (ever-co/ever-gauzy#11382), so the two routes take turns and take their locks in one order;
	 * then the leave is read again under its own lock, and refused (404, nothing written) when it is gone; then each
	 * row's status is written, and nothing else.
	 *
	 * This handler works through TypeORM's repositories on either ORM the installation runs, as it always has: the
	 * locks are the database's, so they hold against the MikroORM answer route as well.
	 *
	 * The leave balance moves on the same transaction, and only on a real move into or out of `APPROVED` (see
	 * {@link TimeOffBalanceDeductionService}): approving takes the request's working days from the balances its
	 * employees have for its policy and year, denying an approved request gives back what its approval took, and
	 * deciding a request the way it is already decided moves nothing. No balance row, no change — approval works as
	 * before for an organization that never allocated balances. A balance that cannot cover the request is overdrawn,
	 * unless the request's policy requires sufficient balance (`requireSufficientBalance`, off by default). The lock on
	 * the leave makes two decisions of the same request take turns, so the second sees the first's status and its
	 * deduction.
	 *
	 * @param id The time-off request.
	 * @param tenantId The caller's tenant.
	 * @param status The decision.
	 * @throws NotFoundException when the leave was removed since it was read; neither status is written then.
	 * @throws BadRequestException when the policy requires sufficient balance and an approval needs more days than a
	 * balance has left; nothing is written then.
	 */
	protected async decide(id: ID, tenantId: ID, status: StatusTypesEnum): Promise<void> {
		// SQLite has no row locks (TypeORM refuses `setLock` there); its transactions are serialized instead.
		const rowLock = isPostgres() || isMySQL();

		await this.typeOrmTimeOffRequestRepository.manager.transaction(async (manager: EntityManager) => {
			// Each row alone (a query builder joins no eager relation, such as the leave's document), so each lock is
			// on that row; the approval's first, then the leave's.
			const approvalQuery = manager
				.createQueryBuilder(RequestApproval, 'request_approval')
				.where({ requestId: id, tenantId });
			const requestApproval = rowLock
				? await approvalQuery.setLock('pessimistic_write').getOne()
				: await approvalQuery.getOne();

			// The leave again, under its lock: one removed (or withdrawn) since the read that answered 404 is not
			// decided, and neither is its approval — the transaction rolls back with the same 404.
			const leaveQuery = manager.createQueryBuilder(TimeOffRequest, 'time_off_request').where({ id, tenantId });
			const leave = rowLock ? await leaveQuery.setLock('pessimistic_write').getOne() : await leaveQuery.getOne();
			if (!leave) {
				throw new NotFoundException('Request time off not found');
			}

			// The balance first, so an approval a strict policy's balance cannot cover is refused (400) before a status is
			// written; the transaction rolls back whatever was written either way.
			await this.timeOffBalanceDeductionService.settle(typeOrmTimeOffBalanceLedger(manager), leave, status);

			await manager.update(TimeOffRequest, { id, tenantId }, { status });

			if (requestApproval) {
				await manager.update(
					RequestApproval,
					{ id: requestApproval.id, tenantId },
					{ status: StatusTypesMapRequestApprovalEnum[status] }
				);
				await this.notifySettledOutside(requestApproval, leave, status, manager);
			}
		});
	}

	/**
	 * Tells a bound request-approval router, on the decision's transaction, that the leave's own route decided the
	 * leave's own request approval. Nothing is read when no router is bound.
	 *
	 * The lookup above matches the leave's id and tenant alone, as it always has, and `POST /request-approval` stores
	 * the `requestId` and `requestType` it is given: the approval it found and wrote may be another organization's, or
	 * one of another type, that names this leave. The router is never told about such an approval, which would close
	 * another workflow on this leave's decision; it is told about the leave's own approval, read on the transaction
	 * when it is not the one written. Its stored status follows the decision only when it is the row written.
	 *
	 * @param written The approval the decision wrote, as its lock read it.
	 * @param leave The leave, as its lock read it.
	 * @param status The decision.
	 * @param manager The decision's transaction.
	 */
	private async notifySettledOutside(
		written: RequestApproval,
		leave: TimeOffRequest,
		status: StatusTypesEnum,
		manager: EntityManager
	): Promise<void> {
		if (!this.requestApprovalRouter) {
			return;
		}
		const ownApproval = await this.leaveOwnApproval(written, leave, manager);
		if (!ownApproval) {
			return;
		}
		ownApproval.status = StatusTypesMapRequestApprovalEnum[status];
		await notifyRequestApprovalSettledOutside(this.requestApprovalRouter, ownApproval, ownApproval.status, manager);
	}

	/**
	 * The leave's own request approval: the approval written when it is that one, else the leave's time-off approval in
	 * the leave's organization, read without a lock (every writer takes the approval's lock before the leave's, and
	 * the leave's is held now).
	 *
	 * @param written The approval the decision wrote.
	 * @param leave The leave.
	 * @param manager The decision's transaction.
	 */
	private async leaveOwnApproval(
		written: RequestApproval,
		leave: TimeOffRequest,
		manager: EntityManager
	): Promise<RequestApproval | null> {
		if (isApprovalOfLeave(written, leave)) {
			return written;
		}
		const organizationId = leave.organizationId ?? IsNull();
		return await manager.findOne(RequestApproval, {
			where: {
				requestId: leave.id,
				requestType: ApprovalPolicyTypesStringEnum.TIME_OFF,
				tenantId: leave.tenantId,
				organizationId
			},
			loadEagerRelations: false
		});
	}
}

/**
 * Whether a request approval is the leave's own: a time-off approval in the leave's organization.
 *
 * @param requestApproval The approval.
 * @param leave The leave.
 */
function isApprovalOfLeave(requestApproval: RequestApproval, leave: TimeOffRequest): boolean {
	const isTimeOffApproval = requestApproval.requestType === ApprovalPolicyTypesStringEnum.TIME_OFF;
	const approvalOrganizationId = requestApproval.organizationId ?? null;
	const leaveOrganizationId = leave.organizationId ?? null;
	const isInLeaveOrganization = approvalOrganizationId === leaveOrganizationId;
	return isTimeOffApproval && isInLeaveOrganization;
}

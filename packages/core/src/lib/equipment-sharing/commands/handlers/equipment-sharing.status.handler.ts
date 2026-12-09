import { ICommandHandler, CommandHandler } from '@nestjs/cqrs';
import { Inject, NotFoundException, Optional } from '@nestjs/common';
import { ID, IEquipmentSharing, REQUEST_APPROVAL_ROUTER } from '@gauzy/contracts';
import type { MultiOrmEntityManager } from '../../../core/entities/subscribers/entity-event-subscriber.types';
import { RequestApprovalService } from '../../../request-approval/request-approval.service';
import {
	CoreRequestApprovalRouter,
	notifyRequestApprovalSettledOutside
} from '../../../request-approval/request-approval.router';
import { EquipmentSharingStatusCommand } from '../equipment-sharing.status.command';
import { EquipmentSharingService } from '../../equipment-sharing.service';

@CommandHandler(EquipmentSharingStatusCommand)
export class EquipmentSharingStatusHandler implements ICommandHandler<EquipmentSharingStatusCommand> {
	constructor(
		private readonly _equipmentSharingService: EquipmentSharingService,
		private readonly _requestApprovalService: RequestApprovalService,
		@Optional()
		@Inject(REQUEST_APPROVAL_ROUTER)
		private readonly _requestApprovalRouter?: CoreRequestApprovalRouter
	) {}

	/**
	 * Updates the status of an Equipment Sharing record and its corresponding Request Approval.
	 *
	 * @param command - An object containing the equipment sharing record's ID and the new status.
	 * @returns A promise that resolves to the updated Equipment Sharing record.
	 */
	public async execute(command: EquipmentSharingStatusCommand): Promise<IEquipmentSharing> {
		const { id, status } = command;

		// The equipment sharing record, in the caller's scope.
		const equipmentSharing = await this._equipmentSharingService.findOneByIdString(id);

		// If the equipment sharing record is not found, throw an exception.
		if (!equipmentSharing) {
			throw new NotFoundException('Equipment Sharing not found');
		}

		// Its request approval: the one the filing and the edit record beside the sharing, in the sharing's own
		// organization. `requestId` alone could name another organization's approval of the tenant (a tenant
		// administrator's read is not confined to one organization), since `POST /request-approval` stores the
		// `requestId` it is given.
		const requestApproval = await this._requestApprovalService.findOneByWhereOptions({
			requestId: equipmentSharing.id,
			...(equipmentSharing.organizationId ? { organizationId: equipmentSharing.organizationId } : {})
		});

		if (!requestApproval) {
			throw new NotFoundException('Request Approval not found');
		}

		// The sharing's status and its request approval's, in one transaction. NOT update(): that one deletes the
		// row and re-inserts the payload, so approving/refusing (a { status }-only body) replaced the record with a
		// stub. The sharing's status is a compare-and-set on the version read, answered 409 when the record changed
		// in between, and the approval is written on the same transaction, under the locks it holds: a concurrent
		// decision can no longer land between the two writes and leave the rows disagreeing. The approval is the one
		// read above, in the caller's scope, locked and written by its own id: another organization's approval that
		// carries the same `requestId` is not touched, and one that is gone by then refuses the decision (404).
		const onDecided = (manager: MultiOrmEntityManager) =>
			this.notifySettledOutside(requestApproval.id, status, manager);
		return await this._equipmentSharingService.decideWithRequestApproval(id, status, requestApproval.id, onDecided);
	}

	/**
	 * Tells a bound request-approval router, on the decision's transaction, that the sharing's own route decided its
	 * request approval. The router is handed the approval as the decision locked and wrote it, read again on that
	 * transaction, not the read above: an edit may have changed the row in between. Nothing is read when no router
	 * is bound.
	 *
	 * @param requestApprovalId The sharing's request approval.
	 * @param status The decision.
	 * @param manager The decision's transaction.
	 */
	private async notifySettledOutside(
		requestApprovalId: ID,
		status: number,
		manager: MultiOrmEntityManager
	): Promise<void> {
		if (!this._requestApprovalRouter) {
			return;
		}
		const locked = await this._requestApprovalService.lockedRequestOn(requestApprovalId, manager);
		locked.status = status;
		await notifyRequestApprovalSettledOutside(this._requestApprovalRouter, locked, status, manager);
	}
}

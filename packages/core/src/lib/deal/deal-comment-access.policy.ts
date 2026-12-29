import { Injectable, NotFoundException } from '@nestjs/common';
import { In } from 'typeorm';
import { BaseEntityEnum, ID, PermissionsEnum } from '@gauzy/contracts';
import { CommentParentAccessPolicy, ICommentParent, ICommentParentAccessPolicy } from '../comment/parent-access';
import { DealService } from './deal.service';

/**
 * Who may read and write the comments of a deal: whoever may view it.
 *
 * Both take `VIEW_SALES_PIPELINES`, the permission that guards the deal's own reads: a comment is a remark about the
 * deal and changes nothing on it. Either way the deal must be one the caller reaches through the deal read itself
 * (the caller's tenant, inside their organization boundary), so a deal of another organization answers as a missing
 * one.
 */
@CommentParentAccessPolicy()
@Injectable()
export class DealCommentAccessPolicy implements ICommentParentAccessPolicy {
	readonly entity = BaseEntityEnum.Deal;
	readonly readPermissions = [PermissionsEnum.VIEW_SALES_PIPELINES];
	readonly writePermissions = [PermissionsEnum.VIEW_SALES_PIPELINES];

	constructor(private readonly dealService: DealService) {}

	async findAccessibleParent(entityId: ID): Promise<ICommentParent | null> {
		try {
			const deal = await this.dealService.findOneByIdString(entityId);
			return deal ? { id: deal.id, organizationId: deal.organizationId ?? null } : null;
		} catch (error) {
			if (error instanceof NotFoundException) {
				return null;
			}
			throw error;
		}
	}

	/** The deals among `entityIds` the caller reaches through the deal read: one tenant-scoped read. */
	async findAccessibleParents(entityIds: ID[]): Promise<ICommentParent[]> {
		if (!entityIds.length) {
			return [];
		}
		// Whole rows: MikroORM leaves `organizationId` empty in a read that selects it by name.
		const deals = await this.dealService.find({ where: { id: In(entityIds) } });
		return deals.map((deal) => ({ id: deal.id, organizationId: deal.organizationId ?? null }));
	}
}

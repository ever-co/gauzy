import { Body, Controller, Delete, HttpCode, HttpStatus, Param, Post, Put, UseGuards, UsePipes } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { PermissionsEnum } from '@gauzy/contracts';
import {
	AbstractValidationPipe,
	CrudController,
	FeatureFlagGuard,
	Permissions,
	PermissionGuard,
	TenantOrganizationBaseDTO,
	TenantPermissionGuard,
	UseValidationPipe,
	UUIDValidationPipe
} from '@gauzy/core';
import { FeatureFlag } from '@gauzy/common';
import { PromotionAction } from './promotion-action.entity';
import { PromotionActionService } from './promotion-action.service';
import { CreatePromotionActionDTO, UpdatePromotionActionDTO } from './dto';
import { PromotionPermission } from '../promotion.permissions';
import { PromotionFeatures } from '../promotion.features';

/**
 * The promotion-action resource: what an offer does when it matches.
 *
 * An action is normally authored as part of its promotion — `PUT /promotions/:id/actions` replaces
 * the whole set at once, because the positions of the actions are what decide how their discounts
 * compose. This path is the one-row view of the same table: it is what an operator reads to explain
 * a single line of an offer, and what a repair edits when one action's value has to be corrected
 * without restating the set.
 *
 * Changing an action's type, target or allocation is how an offer is reshaped; the service refuses a
 * combination the promotion's own type does not allow, so a `BUY_GET` promotion cannot be given a
 * percentage that its buy rules could never drive.
 *
 * Every route answers `404` while `FEATURE_PROMOTION` is off for the tenant.
 */
@ApiTags('PromotionAction')
@UseGuards(TenantPermissionGuard, PermissionGuard, FeatureFlagGuard)
@FeatureFlag(PromotionFeatures.PROMOTION)
@Permissions(PromotionPermission.PROMOTIONS_VIEW as PermissionsEnum)
@Controller('/promotion-actions')
export class PromotionActionController extends CrudController<PromotionAction> {
	constructor(private readonly promotionActionService: PromotionActionService) {
		super(promotionActionService);
	}

	/**
	 * Creates one action on a promotion.
	 *
	 * The action is validated against its promotion's type, the promotion must be the caller's, and the action is
	 * stamped with the caller's tenant and organization (review R2-G28) — the same rules `PUT /promotions/:id/actions`
	 * applies to a whole set.
	 *
	 * @param entity The action to create.
	 * @returns The stored action.
	 */
	@ApiOperation({ summary: 'Create a promotion action' })
	@ApiResponse({ status: HttpStatus.CREATED, description: 'Action created' })
	@ApiResponse({ status: HttpStatus.BAD_REQUEST, description: 'The action is invalid for its promotion type' })
	@Permissions(PromotionPermission.PROMOTIONS_EDIT as PermissionsEnum)
	@Post()
	@UseValidationPipe({ transform: true, whitelist: true })
	async create(@Body() entity: CreatePromotionActionDTO): Promise<PromotionAction> {
		return this.promotionActionService.createAction(entity as never) as Promise<PromotionAction>;
	}

	/**
	 * Changes one action.
	 *
	 * The action as the change leaves it is validated against its promotion's type, and both the action and the
	 * promotion it ends up on must be the caller's (review R2-G28).
	 *
	 * @param id The action to change.
	 * @param entity The fields to change.
	 * @returns The result of the update.
	 */
	@ApiOperation({ summary: 'Update a promotion action' })
	@ApiResponse({ status: HttpStatus.OK, description: 'Action updated' })
	@ApiResponse({ status: HttpStatus.NOT_FOUND, description: 'Action not found' })
	@Permissions(PromotionPermission.PROMOTIONS_EDIT as PermissionsEnum)
	@Put(':id')
	@UseValidationPipe({ transform: true, whitelist: true })
	async update(@Param('id', UUIDValidationPipe) id: string, @Body() entity: UpdatePromotionActionDTO) {
		return this.promotionActionService.updateAction(id, entity as never);
	}

	/**
	 * Deletes one action, leaving the others in their positions.
	 *
	 * @param id The action to delete.
	 * @returns The result of the deletion.
	 */
	@ApiOperation({ summary: 'Delete a promotion action' })
	@ApiResponse({ status: HttpStatus.ACCEPTED, description: 'Action deleted' })
	@ApiResponse({ status: HttpStatus.NOT_FOUND, description: 'Action not found' })
	@Permissions(PromotionPermission.PROMOTIONS_EDIT as PermissionsEnum)
	@Delete(':id')
	async delete(@Param('id', UUIDValidationPipe) id: string): Promise<unknown> {
		return super.delete(id);
	}

	/**
	 * Soft deletes one action of a promotion.
	 *
	 * The route belongs to `CrudController`, which declares it with no `@Permissions` metadata at
	 * all, so `PermissionGuard` answers `true` to that empty metadata (`permission.guard.ts`, the
	 * `isEmpty` return) and only the class-level view grant was left in front of it. The override
	 * exists only to state the destructive grant the route needs, `PROMOTIONS_DELETE`: the row is a
	 * child of one offer, so the promotion's own delete grant governs it.
	 *
	 * @param id The action to soft delete.
	 * @returns The soft-deleted action.
	 */
	@ApiOperation({ summary: 'Soft delete a promotion action' })
	@ApiResponse({ status: HttpStatus.ACCEPTED, description: 'Action soft deleted' })
	@Permissions(PromotionPermission.PROMOTIONS_DELETE as PermissionsEnum)
	@Delete(':id/soft')
	@HttpCode(HttpStatus.ACCEPTED)
	@UsePipes(new AbstractValidationPipe({ whitelist: true }, { query: TenantOrganizationBaseDTO }))
	async softRemove(@Param('id', UUIDValidationPipe) id: string, ...options: any[]): Promise<any> {
		return await super.softRemove(id, ...options);
	}

	/**
	 * Restores a soft-deleted action of a promotion.
	 *
	 * The route belongs to `CrudController`, which declares it with no `@Permissions` metadata at
	 * all, so `PermissionGuard` answers `true` to that empty metadata (`permission.guard.ts`, the
	 * `isEmpty` return) and only the class-level view grant was left in front of it. The override
	 * exists only to state the destructive grant the route needs, `PROMOTIONS_DELETE`, because a
	 * restored action changes the discount its offer computes again.
	 *
	 * @param id The action to restore.
	 * @returns The restored action.
	 */
	@ApiOperation({ summary: 'Restore a soft-deleted promotion action' })
	@ApiResponse({ status: HttpStatus.ACCEPTED, description: 'Action restored' })
	@Permissions(PromotionPermission.PROMOTIONS_DELETE as PermissionsEnum)
	@Put(':id/recover')
	@HttpCode(HttpStatus.ACCEPTED)
	@UsePipes(new AbstractValidationPipe({ whitelist: true }, { query: TenantOrganizationBaseDTO }))
	async softRecover(@Param('id', UUIDValidationPipe) id: string, ...options: any[]): Promise<any> {
		return await super.softRecover(id, ...options);
	}
}

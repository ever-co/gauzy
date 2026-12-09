import { Body, Controller, Delete, HttpCode, HttpStatus, Param, Post, Put, UseGuards, UsePipes } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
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
import { FulfillmentLine } from './fulfillment-line.entity';
import { FulfillmentLineService } from './fulfillment-line.service';
import { FulfillmentService } from '../fulfillment/fulfillment.service';
import { CreateFulfillmentLineDTO, UpdateFulfillmentLineDTO } from './dto';
import { FEATURE_FULFILLMENT } from '../fulfillment.features';
import { FULFILLMENT_PERMISSIONS } from '../fulfillment.permissions';

/**
 * The FulfillmentLine resource.
 *
 * One controller per entity, on the entity's own concept path, with the same guards and permissions the
 * rest of the platform uses. There is no second surface and no parallel controller for this resource.
 *
 * A line is normally written as part of its fulfilment, which is why the two write routes below carry
 * the fulfilment grants: they are the repair surface for a line recorded on its own, and they are
 * declared rather than inherited because a body is validated from the type the handler names — the
 * base class names the entity's shape as a generic, whose reflected type is `Object`, and a parameter
 * the validation pipe cannot name a class for is skipped, so an inherited route accepts any body at
 * all and writes it.
 */
@ApiTags('FulfillmentLine')
@UseGuards(TenantPermissionGuard, PermissionGuard, FeatureFlagGuard)
@FeatureFlag(FEATURE_FULFILLMENT)
@Permissions(FULFILLMENT_PERMISSIONS.FULFILLMENTS_VIEW)
@Controller('/fulfillment-lines')
export class FulfillmentLineController extends CrudController<FulfillmentLine> {
	constructor(
		private readonly service: FulfillmentLineService,
		private readonly fulfillmentService: FulfillmentService
	) {
		super(service);
	}

	/**
	 * Writes one line against a fulfilment, by the shipment's own rules.
	 *
	 * The route used to write the row straight through the line service, which moves no order-line counter and
	 * reads neither the shipment's status, nor its order, nor what the order line still has to ship. A line could
	 * join a shipment that had already left, name an order line of another order, or exceed what was ordered, and
	 * the shipment's later `ship` and `cancel` then moved that order line's counters by a line they had never
	 * counted: a cancel gave back units that were never taken, so another order's line read as unfulfilled and
	 * could be shipped again. It now appends through `FulfillmentService.addLine`, the operation behind
	 * `POST /fulfillments/:id/lines` and `addFulfillmentLine`, and answers the line it wrote.
	 *
	 * @param entity The line to write.
	 * @returns The created line.
	 */
	@ApiOperation({ summary: 'Create a fulfillment line' })
	@ApiResponse({ status: HttpStatus.CREATED, description: 'Fulfillment line created' })
	@ApiResponse({ status: HttpStatus.BAD_REQUEST, description: 'Invalid line input' })
	@Permissions(FULFILLMENT_PERMISSIONS.FULFILLMENTS_CREATE)
	@Post()
	@UseValidationPipe({ transform: true, whitelist: true })
	async create(@Body() entity: CreateFulfillmentLineDTO): Promise<FulfillmentLine> {
		const fulfillment = await this.fulfillmentService.addLine(entity.fulfillmentId, entity as any);

		// One line per order line in a shipment (`FULFILLMENT_LINE_DUPLICATE`), so the order line names the one written.
		return (fulfillment.lines ?? []).find((line) => line.orderLineId === entity.orderLineId) as FulfillmentLine;
	}

	/**
	 * Corrects one line.
	 *
	 * @param id The line.
	 * @param entity The fields to change.
	 * @returns The result of the update.
	 */
	@ApiOperation({ summary: 'Update a fulfillment line' })
	@ApiResponse({ status: HttpStatus.ACCEPTED, description: 'Fulfillment line updated' })
	@ApiResponse({ status: HttpStatus.NOT_FOUND, description: 'Fulfillment line not found' })
	@Permissions(FULFILLMENT_PERMISSIONS.FULFILLMENTS_EDIT)
	@HttpCode(HttpStatus.ACCEPTED)
	@Put(':id')
	@UseValidationPipe({ transform: true, whitelist: true })
	async update(@Param('id', UUIDValidationPipe) id: string, @Body() entity: UpdateFulfillmentLineDTO) {
		return this.service.update(id, entity as any);
	}

	/**
	 * Deletes a fulfilment line.
	 *
	 * The route belongs to `CrudController`, and this override exists only to state its permission: the
	 * base declares it with no permission metadata at all, and `PermissionGuard`
	 * (`shared/guards/permission.guard.ts`) returns `true` to empty metadata — `if (isEmpty(permissions))
	 * { return true; }` — so an inherited handler stands on the class-level read grant alone. A line is
	 * written as part of its fulfilment, so this states `FULFILLMENTS_EDIT`: the plugin declares no
	 * `FULFILLMENTS_DELETE`, and the fulfilment's own write routes take that same grant.
	 *
	 * @param id The line.
	 * @returns The result of the delete.
	 */
	@ApiOperation({ summary: 'Delete a fulfillment line' })
	@ApiResponse({ status: HttpStatus.ACCEPTED, description: 'Fulfillment line deleted' })
	@Permissions(FULFILLMENT_PERMISSIONS.FULFILLMENTS_EDIT)
	@Delete(':id')
	@HttpCode(HttpStatus.ACCEPTED)
	async delete(@Param('id', UUIDValidationPipe) id: string, ...options: any[]): Promise<any> {
		return super.delete(id);
	}

	/**
	 * Soft-deletes a fulfilment line.
	 *
	 * The route belongs to `CrudController`, and this override exists only to state its permission: the
	 * base declares it with no permission metadata at all, and `PermissionGuard`
	 * (`shared/guards/permission.guard.ts`) returns `true` to empty metadata — `if (isEmpty(permissions))
	 * { return true; }` — so an inherited handler stands on the class-level read grant alone. Soft
	 * removal is the same write staged for recovery, so it states `FULFILLMENTS_EDIT` too.
	 *
	 * @param id The line.
	 * @returns The soft-deleted line.
	 */
	@ApiOperation({ summary: 'Soft delete a fulfillment line' })
	@ApiResponse({ status: HttpStatus.ACCEPTED, description: 'Fulfillment line soft deleted' })
	@Permissions(FULFILLMENT_PERMISSIONS.FULFILLMENTS_EDIT)
	@Delete(':id/soft')
	@HttpCode(HttpStatus.ACCEPTED)
	@UsePipes(new AbstractValidationPipe({ whitelist: true }, { query: TenantOrganizationBaseDTO }))
	async softRemove(@Param('id', UUIDValidationPipe) id: string, ...options: any[]): Promise<any> {
		return await super.softRemove(id, ...options);
	}

	/**
	 * Restores a soft-deleted fulfilment line.
	 *
	 * The route belongs to `CrudController`, and this override exists only to state its permission: the
	 * base declares it with no permission metadata at all, and `PermissionGuard`
	 * (`shared/guards/permission.guard.ts`) returns `true` to empty metadata — `if (isEmpty(permissions))
	 * { return true; }` — so an inherited handler stands on the class-level read grant alone. Restoring
	 * is the same grant exercised backwards, so it states `FULFILLMENTS_EDIT` as well.
	 *
	 * @param id The line.
	 * @returns The restored line.
	 */
	@ApiOperation({ summary: 'Restore a soft-deleted fulfillment line' })
	@ApiResponse({ status: HttpStatus.ACCEPTED, description: 'Fulfillment line restored' })
	@Permissions(FULFILLMENT_PERMISSIONS.FULFILLMENTS_EDIT)
	@Put(':id/recover')
	@HttpCode(HttpStatus.ACCEPTED)
	@UsePipes(new AbstractValidationPipe({ whitelist: true }, { query: TenantOrganizationBaseDTO }))
	async softRecover(@Param('id', UUIDValidationPipe) id: string, ...options: any[]): Promise<any> {
		return await super.softRecover(id, ...options);
	}
}
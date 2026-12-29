import {
	Body,
	Controller,
	Delete,
	Get,
	HttpCode,
	HttpStatus,
	Param,
	Post,
	Put,
	Query,
	UseGuards,
	UsePipes
} from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { ID, IPagination } from '@gauzy/contracts';
import {
	AbstractValidationPipe,
	BaseQueryDTO,
	CrudController,
	FeatureFlagGuard,
	PermissionGuard,
	Permissions,
	TenantOrganizationBaseDTO,
	TenantPermissionGuard,
	UUIDValidationPipe,
	UseValidationPipe
} from '@gauzy/core';
import { FeatureFlag } from '@gauzy/common';
import { PurchasingFeatures } from '../purchasing.features';
import { PurchasingPermissions } from '../purchasing.permissions';
import { PurchaseOrder } from '../purchase-order/purchase-order.entity';
import { PurchaseOrderService } from '../purchase-order/purchase-order.service';
import { CreatePurchaseOrderLineDTO, UpdatePurchaseOrderLineDTO } from './dto';
import { PurchaseOrderLine } from './purchase-order-line.entity';
import { PurchaseOrderLineService } from './purchase-order-line.service';

/**
 * Purchase-order lines.
 *
 * The lines of an order are normally written with the order itself; this surface exists for the
 * operator who corrects one line. Every write here still obeys the order's rule — only a draft order's
 * line set may be written — and every write recomputes the order's header, because the header is a
 * function of the whole line set and a line changed here must leave it exactly as correct as one
 * changed through the order.
 */
@ApiTags('PurchaseOrderLine')
@UseGuards(TenantPermissionGuard, PermissionGuard, FeatureFlagGuard)
@FeatureFlag(PurchasingFeatures.PURCHASING)
@Permissions(PurchasingPermissions.PURCHASE_ORDERS_VIEW)
@Controller('/purchase-order-lines')
export class PurchaseOrderLineController extends CrudController<PurchaseOrderLine> {
	constructor(
		private readonly purchaseOrderLineService: PurchaseOrderLineService,
		private readonly purchaseOrderService: PurchaseOrderService
	) {
		super(purchaseOrderLineService);
	}

	/**
	 * Lists purchase-order lines.
	 *
	 * @param options The filter, including `filter[purchaseOrderId]` and `filter[variantId]`.
	 * @returns The lines, paginated.
	 */
	@ApiOperation({ summary: 'List purchase-order lines' })
	@ApiResponse({ status: HttpStatus.OK, description: 'The lines were listed.' })
	@Permissions(PurchasingPermissions.PURCHASE_ORDERS_VIEW)
	// The route the CRUD base maps for this method. An override replaces the inherited method *and*
	// its decorators, so the overriding controller restates it.
	@Get()
	async findAll(@Query() options: BaseQueryDTO<PurchaseOrderLine>): Promise<IPagination<PurchaseOrderLine>> {
		return await this.purchaseOrderLineService.findAll(options);
	}

	/**
	 * Adds a line to a draft purchase order.
	 *
	 * @param entity The line to add.
	 * @returns The created line.
	 */
	@ApiOperation({ summary: 'Add a line to a draft purchase order' })
	@ApiResponse({ status: HttpStatus.CREATED, description: 'The line was added.' })
	@ApiResponse({ status: HttpStatus.CONFLICT, description: 'The order has left DRAFT, or the variant is already ordered on it.' })
	@Permissions(PurchasingPermissions.PURCHASE_ORDERS_CREATE)
	@HttpCode(HttpStatus.CREATED)
	@Post()
	@UseValidationPipe({ transform: true, whitelist: true })
	async create(@Body() entity: CreatePurchaseOrderLineDTO): Promise<PurchaseOrderLine> {
		const purchaseOrder = await this.purchaseOrderService.assertEditable(entity.purchaseOrderId);

		const line = await this.purchaseOrderLineService.addLine(
			purchaseOrder.id,
			{
				variantId: entity.variantId,
				quantity: entity.quantity,
				unitId: entity.unitId,
				conversionFactor: entity.conversionFactor,
				unitCost: entity.unitCost,
				taxRate: entity.taxRate,
				discountTotal: entity.discountTotal,
				expectedAt: entity.expectedAt,
				note: entity.note
			},
			// The supplier and the currency are what a line with no stated cost is priced from: the
			// standing agreement with that supplier, in the order's own currency.
			{ vendorId: purchaseOrder.vendorId, currency: purchaseOrder.currency },
			// A line that is refused leaves the order's approval standing.
			() => this.purchaseOrderService.openForAmendment(purchaseOrder.id)
		);

		// The line's own total and the header's totals are both derived, and both are rewritten here:
		// a line added through this surface has to leave the order exactly as correct as one added
		// with the order itself.
		await this.purchaseOrderLineService.rewriteLineTotals(purchaseOrder.id, purchaseOrder.currency);
		await this.purchaseOrderService.recomputeTotalsFor(purchaseOrder.id);

		return await this.purchaseOrderLineService.findOneByIdString(line.id);
	}

	/**
	 * Updates a line of a draft purchase order.
	 *
	 * The received counters are not reachable from here: they are the order's record of what the stock
	 * ledger already holds, and only a goods receipt moves them. Nor is the billed one, which the bill side
	 * re-derives. A line moved to another order changes both, so both have to be drafts.
	 *
	 * @param id The line to update.
	 * @param entity The fields to change.
	 * @returns The updated line.
	 */
	@ApiOperation({ summary: 'Update a purchase-order line' })
	@ApiResponse({ status: HttpStatus.ACCEPTED, description: 'The line was updated.' })
	@ApiResponse({ status: HttpStatus.CONFLICT, description: 'The order has left DRAFT.' })
	@Permissions(PurchasingPermissions.PURCHASE_ORDERS_EDIT)
	@HttpCode(HttpStatus.ACCEPTED)
	@Put(':id')
	@UseValidationPipe({ transform: true, whitelist: true })
	async update(
		@Param('id', UUIDValidationPipe) id: ID,
		@Body() entity: UpdatePurchaseOrderLineDTO
	): Promise<PurchaseOrderLine> {
		const line = await this.purchaseOrderLineService.findOneByIdString(id);
		const { receivedQuantity, damagedQuantity, billedQuantity, total, ...changes } = entity as any;
		const orderIds: ID[] = [line.purchaseOrderId];

		if (changes.purchaseOrderId && changes.purchaseOrderId !== line.purchaseOrderId) {
			orderIds.push(changes.purchaseOrderId);
		}

		// A change that is refused leaves the approval of both orders standing.
		await this.purchaseOrderLineService.assertChangeable(changes);
		for (const orderId of orderIds) {
			await this.purchaseOrderService.assertEditable(orderId);
		}

		const purchaseOrders: PurchaseOrder[] = [];
		for (const orderId of orderIds) {
			purchaseOrders.push(await this.purchaseOrderService.openForAmendment(orderId));
		}

		await this.purchaseOrderLineService.update(id, changes);

		for (const purchaseOrder of purchaseOrders) {
			await this.purchaseOrderLineService.rewriteLineTotals(purchaseOrder.id, purchaseOrder.currency);
			await this.purchaseOrderService.recomputeTotalsFor(purchaseOrder.id);
		}

		return await this.purchaseOrderLineService.findOneByIdString(id);
	}

	/**
	 * Removes a line from a draft purchase order.
	 *
	 * @param id The line to remove.
	 * @returns The deletion result.
	 */
	@ApiOperation({ summary: 'Remove a purchase-order line' })
	@ApiResponse({ status: HttpStatus.OK, description: 'The line was removed.' })
	@ApiResponse({ status: HttpStatus.CONFLICT, description: 'The order has left DRAFT.' })
	@Permissions(PurchasingPermissions.PURCHASE_ORDERS_EDIT)
	@Delete(':id')
	async delete(@Param('id', UUIDValidationPipe) id: ID): Promise<any> {
		const line = await this.purchaseOrderLineService.findOneByIdString(id);
		const purchaseOrder = await this.purchaseOrderService.openForAmendment(line.purchaseOrderId);

		const result = await this.purchaseOrderLineService.delete(id);

		await this.purchaseOrderLineService.rewriteLineTotals(purchaseOrder.id, purchaseOrder.currency);
		await this.purchaseOrderService.recomputeTotalsFor(purchaseOrder.id);

		return result;
	}

	/**
	 * Soft deletes a purchase-order line.
	 *
	 * The `DELETE ':id/soft'` route belongs to `CrudController`, and this override exists only to state
	 * the permission it demands. The base declares the route with no permission metadata of its own, so
	 * `PermissionGuard` resolves the metadata handler-first-then-class — `getAllAndOverride` over
	 * `PERMISSIONS_METADATA` in `packages/core/src/lib/shared/guards/permission.guard.ts` — and answers
	 * `true` to empty metadata with its `isEmpty(permissions)` return, which left the inherited route
	 * demanding only this controller's class-level view grant. It now states `PURCHASE_ORDERS_EDIT`, the
	 * grant the order these rows belong to is amended and deleted under.
	 *
	 * The withdrawal keeps to the hard delete's rule (review R2-11): only a line of a `DRAFT` order, and the line
	 * and header totals are rewritten after it — `PurchaseOrderService.softRemoveLine` does both.
	 *
	 * @param id The line to soft delete.
	 * @param options The inherited options; the withdrawal takes none.
	 * @returns The soft-deleted line.
	 */
	@ApiOperation({ summary: 'Soft delete a record by ID' })
	@ApiResponse({ status: HttpStatus.ACCEPTED, description: 'Record soft deleted successfully' })
	@ApiResponse({ status: HttpStatus.CONFLICT, description: 'The order has left DRAFT.' })
	@Permissions(PurchasingPermissions.PURCHASE_ORDERS_EDIT)
	@Delete(':id/soft')
	@HttpCode(HttpStatus.ACCEPTED)
	@UsePipes(new AbstractValidationPipe({ whitelist: true }, { query: TenantOrganizationBaseDTO }))
	async softRemove(@Param('id', UUIDValidationPipe) id: ID, ...options: any[]): Promise<any> {
		return await this.purchaseOrderService.softRemoveLine(id);
	}

	/**
	 * Restores a soft-deleted purchase-order line.
	 *
	 * The `PUT ':id/recover'` route belongs to `CrudController`, and this override exists only to state
	 * the permission it demands. The base declares the route with no permission metadata of its own, so
	 * `PermissionGuard` resolves the metadata handler-first-then-class — `getAllAndOverride` over
	 * `PERMISSIONS_METADATA` in `packages/core/src/lib/shared/guards/permission.guard.ts` — and answers
	 * `true` to empty metadata with its `isEmpty(permissions)` return, which left the inherited route
	 * demanding only this controller's class-level view grant. It now states `PURCHASE_ORDERS_EDIT`, the
	 * grant the order these rows belong to is amended and deleted under.
	 *
	 * Putting a line back keeps to the same rule (review R2-11): only into a `DRAFT` order, with the totals
	 * rewritten — `PurchaseOrderService.softRecoverLine`.
	 *
	 * @param id The line to restore.
	 * @param options The inherited options; the recovery takes none.
	 * @returns The restored line.
	 */
	@ApiOperation({ summary: 'Restore a soft-deleted record by ID' })
	@ApiResponse({ status: HttpStatus.ACCEPTED, description: 'Record restored successfully' })
	@ApiResponse({ status: HttpStatus.CONFLICT, description: 'The order has left DRAFT.' })
	@Permissions(PurchasingPermissions.PURCHASE_ORDERS_EDIT)
	@Put(':id/recover')
	@HttpCode(HttpStatus.ACCEPTED)
	@UsePipes(new AbstractValidationPipe({ whitelist: true }, { query: TenantOrganizationBaseDTO }))
	async softRecover(@Param('id', UUIDValidationPipe) id: ID, ...options: any[]): Promise<any> {
		return await this.purchaseOrderService.softRecoverLine(id);
	}
}

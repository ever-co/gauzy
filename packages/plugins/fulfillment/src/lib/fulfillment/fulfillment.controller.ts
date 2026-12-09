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
	Req,
	UseGuards,
	UsePipes
} from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Request } from 'express';
import { FulfillmentDirection, IPagination } from '@gauzy/contracts';
import {
	AbstractValidationPipe,
	BaseQueryDTO,
	CrudController,
	FeatureFlagGuard,
	Idempotent,
	Permissions,
	PermissionGuard,
	TenantOrganizationBaseDTO,
	TenantPermissionGuard,
	UUIDValidationPipe,
	UseValidationPipe,
	Versioned,
	versionExpectationOf
} from '@gauzy/core';
import { FeatureFlag } from '@gauzy/common';
import { Fulfillment } from './fulfillment.entity';
import { FulfillmentService } from './fulfillment.service';
import { FEATURE_FULFILLMENT } from '../fulfillment.features';
import { FULFILLMENT_PERMISSIONS } from '../fulfillment.permissions';
import { fulfillmentVersionOf } from '../fulfillment.types';
import {
	AddFulfillmentLineDTO,
	CreateFulfillmentDTO,
	FulfillmentTransitionDTO,
	RequestFulfillmentLabelDTO,
	UpdateFulfillmentDTO
} from './dto';

/**
 * The fulfilment resource, and the shipment's own transitions.
 *
 * The transitions live on this controller because they are what a shipment *is*: a status is not a field
 * a caller patches, it is the outcome of an event that has a precondition. `ship` may only follow
 * `PENDING`, `deliver` may only follow `SHIPPED` or `IN_TRANSIT`, and nothing may follow `DELIVERED` —
 * a delivered shipment is returned, not cancelled.
 *
 * Two of the routes below declare the platform's retry convention, and they are the two a client
 * retries after losing a response. Creating a fulfilment **demands** a key, because creating one twice
 * ships the same goods twice, and that is not a duplicate row but a duplicate parcel. Handing one to
 * the carrier honours a key when it is presented: a repeated `ship` is refused by the status machine
 * rather than by the key, so the key is offered rather than required, and a caller that never sends one
 * is unaffected.
 *
 * The four transition routes honour a version rather than demanding one. A status move is the outcome
 * of an event a carrier or an operator reports, and a carrier callback has never read an `ETag` — so a
 * route that required `If-Match` would make the shipment unmovable from the one caller that reports
 * most of these events. What changed is the write underneath: the move is a conditional
 * `UPDATE … WHERE id = :id AND version = :expected` either way, so two operators shipping the same
 * parcel at once no longer both succeed and both move the order line's counters. A caller that does
 * state a version gets its own precondition compared as well.
 *
 * The label route adopts both of the platform's write conventions, because it is the route where they
 * meet. Requesting a label asks a carrier for a document, and asking again for one the carrier has
 * already issued is the ordinary way to re-fetch it — so the key is honoured rather than demanded, and
 * a client that lost the first answer is answered from its record instead of asking the carrier a
 * second time. The shipment is also a versioned aggregate on this branch: the write states the version
 * it was based on, and a shipment that moved on in the meantime is refused rather than overwritten.
 */
@ApiTags('Fulfillment')
@UseGuards(TenantPermissionGuard, PermissionGuard, FeatureFlagGuard)
@FeatureFlag(FEATURE_FULFILLMENT)
@Permissions(FULFILLMENT_PERMISSIONS.FULFILLMENTS_VIEW)
@Controller('/fulfillments')
export class FulfillmentController extends CrudController<Fulfillment> {
	constructor(private readonly fulfillmentService: FulfillmentService) {
		super(fulfillmentService);
	}

	/**
	 * Lists fulfilments.
	 *
	 * @param options The query options.
	 * @returns A page of fulfilments.
	 */
	@ApiOperation({ summary: 'List fulfillments' })
	@ApiResponse({ status: HttpStatus.OK, description: 'Fulfillments found' })
	@Get()
	@UseValidationPipe()
	async findAll(@Query() options: BaseQueryDTO<Fulfillment>): Promise<IPagination<Fulfillment>> {
		return this.fulfillmentService.findAll(options);
	}

	/**
	 * Reads one fulfilment with its lines.
	 *
	 * @param id The fulfilment.
	 * @returns The fulfilment.
	 */
	@ApiOperation({ summary: 'Find a fulfillment by id' })
	@ApiResponse({ status: HttpStatus.OK, description: 'Fulfillment found' })
	@Get(':id')
	async findById(@Param('id', UUIDValidationPipe) id: string): Promise<Fulfillment> {
		return this.fulfillmentService.findOneByIdString(id, { relations: ['lines'] });
	}

	/**
	 * Creates a fulfilment for an order, partially or in full.
	 *
	 * @param entity The fulfilment and its lines.
	 * @returns The created fulfilment.
	 */
	@ApiOperation({ summary: 'Create a fulfillment' })
	@ApiResponse({ status: HttpStatus.CREATED, description: 'Fulfillment created' })
	@Permissions(FULFILLMENT_PERMISSIONS.FULFILLMENTS_CREATE)
	@Idempotent({ scope: 'fulfillment.create', required: true, resourceType: 'fulfillment' })
	@Post()
	@UseValidationPipe({ transform: true, whitelist: true })
	async create(@Body() entity: CreateFulfillmentDTO): Promise<Fulfillment> {
		return this.fulfillmentService.create(entity as any);
	}

	/**
	 * Appends a line to a shipment that has not left yet.
	 *
	 * `FulfillmentService.addLine` applies what the shipment's creation applies to each of its lines: the
	 * shipment must still be `PENDING`, the order line must be one of its order's and still have the quantity
	 * to ship, and the order line's counter moves with the line (review R2-G40). The standalone
	 * `POST /fulfillment-lines` is unchanged. A caller that read the shipment may state the version it read.
	 *
	 * @param id The shipment.
	 * @param body The line.
	 * @param request The request, which carries the version the caller read the shipment at when it stated one.
	 * @returns The shipment, with its lines.
	 */
	@ApiOperation({ summary: 'Append a line to a pending fulfillment' })
	@ApiResponse({ status: HttpStatus.CREATED, description: 'Line appended; the shipment is answered with its lines' })
	@ApiResponse({ status: HttpStatus.CONFLICT, description: 'The shipment is no longer pending, or it moved on' })
	@Permissions(FULFILLMENT_PERMISSIONS.FULFILLMENTS_EDIT)
	@Idempotent({ scope: 'fulfillment.line.add', required: false, resourceType: 'fulfillment' })
	@Versioned({ resource: FulfillmentService, required: false })
	@Post(':id/lines')
	@UseValidationPipe({ transform: true, whitelist: true })
	async addLine(
		@Param('id', UUIDValidationPipe) id: string,
		@Body() body: AddFulfillmentLineDTO,
		@Req() request?: Request
	): Promise<Fulfillment> {
		return this.fulfillmentService.addLine(id, body as any, fulfillmentVersionOf(request));
	}

	/**
	 * Updates a fulfilment's tracking details or note.
	 *
	 * @param id The fulfilment.
	 * @param entity The fields to change.
	 * @returns The fulfilment.
	 */
	@ApiOperation({ summary: 'Update a fulfillment' })
	@ApiResponse({ status: HttpStatus.OK, description: 'Fulfillment updated' })
	@Permissions(FULFILLMENT_PERMISSIONS.FULFILLMENTS_EDIT)
	@Put(':id')
	@UseValidationPipe({ transform: true, whitelist: true })
	async update(
		@Param('id', UUIDValidationPipe) id: string,
		@Body() entity: UpdateFulfillmentDTO
	): Promise<Fulfillment> {
		await this.fulfillmentService.update(id, entity as any);

		return this.fulfillmentService.findOneByIdString(id, { relations: ['lines'] });
	}

	/**
	 * Marks a fulfilment as handed to the carrier.
	 *
	 * @param id The fulfilment.
	 * @param body The tracking details.
	 * @param request The request, which carries the version the caller read the shipment at when it
	 * stated one.
	 * @returns The shipped fulfilment.
	 */
	@ApiOperation({ summary: 'Mark a fulfillment shipped' })
	@ApiResponse({ status: HttpStatus.OK, description: 'Fulfillment shipped' })
	@Permissions(FULFILLMENT_PERMISSIONS.FULFILLMENTS_EDIT)
	@Idempotent({ scope: 'fulfillment.ship', required: false, resourceType: 'fulfillment' })
	@Versioned({ resource: FulfillmentService, required: false })
	@Post(':id/ship')
	@HttpCode(HttpStatus.OK)
	@UseValidationPipe({ transform: true, whitelist: true })
	async ship(
		@Param('id', UUIDValidationPipe) id: string,
		@Body() body: FulfillmentTransitionDTO,
		@Req() request?: Request
	): Promise<Fulfillment> {
		return this.fulfillmentService.ship(id, body ?? {}, fulfillmentVersionOf(request));
	}

	/**
	 * Records that the carrier reported movement.
	 *
	 * @param id The fulfilment.
	 * @param request The request, which carries the version the caller read the shipment at when it
	 * stated one.
	 * @returns The updated fulfilment.
	 */
	@ApiOperation({ summary: 'Mark a fulfillment in transit' })
	@ApiResponse({ status: HttpStatus.OK, description: 'Fulfillment in transit' })
	@Permissions(FULFILLMENT_PERMISSIONS.FULFILLMENTS_EDIT)
	@Versioned({ resource: FulfillmentService, required: false })
	@Post(':id/in-transit')
	@HttpCode(HttpStatus.OK)
	async markInTransit(
		@Param('id', UUIDValidationPipe) id: string,
		@Req() request?: Request
	): Promise<Fulfillment> {
		return this.fulfillmentService.markInTransit(id, fulfillmentVersionOf(request));
	}

	/**
	 * Marks a fulfilment as delivered.
	 *
	 * @param id The fulfilment.
	 * @param body The delivery instant, when the carrier supplied one.
	 * @param request The request, which carries the version the caller read the shipment at when it
	 * stated one.
	 * @returns The delivered fulfilment.
	 */
	@ApiOperation({ summary: 'Mark a fulfillment delivered' })
	@ApiResponse({ status: HttpStatus.OK, description: 'Fulfillment delivered' })
	@Permissions(FULFILLMENT_PERMISSIONS.FULFILLMENTS_EDIT)
	@Versioned({ resource: FulfillmentService, required: false })
	@Post(':id/deliver')
	@HttpCode(HttpStatus.OK)
	@UseValidationPipe({ transform: true, whitelist: true })
	async deliver(
		@Param('id', UUIDValidationPipe) id: string,
		@Body() body: FulfillmentTransitionDTO,
		@Req() request?: Request
	): Promise<Fulfillment> {
		return this.fulfillmentService.deliver(id, undefined, fulfillmentVersionOf(request));
	}

	/**
	 * Cancels a fulfilment that has not been delivered.
	 *
	 * @param id The fulfilment.
	 * @param body The reason.
	 * @param request The request, which carries the version the caller read the shipment at when it
	 * stated one.
	 * @returns The cancelled fulfilment.
	 */
	@ApiOperation({ summary: 'Cancel a fulfillment' })
	@ApiResponse({ status: HttpStatus.OK, description: 'Fulfillment cancelled' })
	@Permissions(FULFILLMENT_PERMISSIONS.FULFILLMENTS_EDIT)
	@Versioned({ resource: FulfillmentService, required: false })
	@Post(':id/cancel')
	@HttpCode(HttpStatus.OK)
	@UseValidationPipe({ transform: true, whitelist: true })
	async cancel(
		@Param('id', UUIDValidationPipe) id: string,
		@Body() body: FulfillmentTransitionDTO,
		@Req() request?: Request
	): Promise<Fulfillment> {
		return this.fulfillmentService.cancel(id, body?.reason, fulfillmentVersionOf(request));
	}

	/**
	 * Requests a carrier label for a shipment, or asks the carrier for the one it already issued.
	 *
	 * The route is one operation, not two: a carrier answers a request for a label it has already
	 * issued with the document it holds for that tracking number, so re-fetching and requesting are the
	 * same call and the fulfilment comes back with `labelUrl` and `labelData` populated either way.
	 *
	 * A key is honoured rather than demanded. Re-fetching is exactly the request a client repeats after
	 * losing a response, and a repeat that presents the key of the lost attempt is answered with what
	 * that attempt recorded rather than with a second trip to the carrier. A caller that never sends one
	 * is unaffected: the version it states is what protects a re-fetch from overwriting a shipment that
	 * moved on in between.
	 *
	 * @param id The fulfilment.
	 * @param body The carrier strategy, and the service level when the caller restates it.
	 * @param request The request, which carries the version the caller read the shipment at.
	 * @returns The fulfilment with its label recorded.
	 */
	@ApiOperation({ summary: 'Request or re-fetch a carrier label' })
	@ApiResponse({ status: HttpStatus.OK, description: 'Label recorded on the fulfillment' })
	@ApiResponse({ status: HttpStatus.BAD_REQUEST, description: 'The shipment carries no tracking number' })
	@ApiResponse({ status: HttpStatus.BAD_GATEWAY, description: 'No carrier label provider is registered' })
	@Permissions(FULFILLMENT_PERMISSIONS.FULFILLMENTS_EDIT)
	@Idempotent({ scope: 'fulfillment.label', required: false, resourceType: 'fulfillment' })
	@Versioned({ resource: FulfillmentService })
	@Post(':id/label')
	@HttpCode(HttpStatus.OK)
	@UseValidationPipe({ transform: true, whitelist: true })
	async requestLabel(
		@Param('id', UUIDValidationPipe) id: string,
		@Body() body: RequestFulfillmentLabelDTO,
		@Req() request: Request
	): Promise<Fulfillment> {
		return this.fulfillmentService.requestLabel(id, body, versionExpectationOf(request));
	}

	/**
	 * The quantity of an order line that may still be shipped.
	 *
	 * @param orderLineId The order line.
	 * @returns The outstanding quantity, which is what a picking screen shows.
	 */
	@ApiOperation({ summary: 'Read what an order line still has to ship' })
	@ApiResponse({ status: HttpStatus.OK, description: 'Outstanding quantity' })
	@Get('outstanding/:orderLineId')
	async outstanding(@Param('orderLineId', UUIDValidationPipe) orderLineId: string): Promise<{ orderLineId: string; outstanding: number }> {
		return { orderLineId, outstanding: await this.fulfillmentService.outstandingOf(orderLineId) };
	}

	/**
	 * Creates a return shipment for an order.
	 *
	 * A return is a fulfilment whose direction is `RETURN`: the goods move the other way, and everything
	 * else about a shipment — lines, carrier, tracking, lifecycle — is identical.
	 *
	 * @param entity The return shipment.
	 * @returns The created fulfilment.
	 */
	@ApiOperation({ summary: 'Create a return shipment' })
	@ApiResponse({ status: HttpStatus.CREATED, description: 'Return shipment created' })
	@Permissions(FULFILLMENT_PERMISSIONS.FULFILLMENTS_CREATE)
	@Post('returns')
	@UseValidationPipe({ transform: true, whitelist: true })
	async createReturn(@Body() entity: CreateFulfillmentDTO): Promise<Fulfillment> {
		return this.fulfillmentService.create({
			...(entity as any),
			direction: FulfillmentDirection.RETURN
		});
	}

	/**
	 * Deletes a fulfilment.
	 *
	 * The route belongs to `CrudController`, and this override exists only to state its permission: the
	 * base declares it with no permission metadata at all, and `PermissionGuard`
	 * (`shared/guards/permission.guard.ts`) returns `true` to empty metadata — `if (isEmpty(permissions))
	 * { return true; }` — so an inherited handler stands on the class-level read grant alone. The plugin
	 * declares no `FULFILLMENTS_DELETE`, so this states `FULFILLMENTS_EDIT`, the grant that already lets
	 * a caller write a shipment.
	 *
	 * @param id The fulfilment.
	 * @returns The result of the delete.
	 */
	@ApiOperation({ summary: 'Delete a fulfillment' })
	@ApiResponse({ status: HttpStatus.ACCEPTED, description: 'Fulfillment deleted' })
	@Permissions(FULFILLMENT_PERMISSIONS.FULFILLMENTS_EDIT)
	@Delete(':id')
	@HttpCode(HttpStatus.ACCEPTED)
	async delete(@Param('id', UUIDValidationPipe) id: string, ...options: any[]): Promise<any> {
		return super.delete(id);
	}

	/**
	 * Soft-deletes a fulfilment.
	 *
	 * The route belongs to `CrudController`, and this override exists only to state its permission: the
	 * base declares it with no permission metadata at all, and `PermissionGuard`
	 * (`shared/guards/permission.guard.ts`) returns `true` to empty metadata — `if (isEmpty(permissions))
	 * { return true; }` — so an inherited handler stands on the class-level read grant alone. Soft
	 * removal is the same destructive write staged for recovery, so it states `FULFILLMENTS_EDIT` too.
	 *
	 * @param id The fulfilment.
	 * @returns The soft-deleted fulfilment.
	 */
	@ApiOperation({ summary: 'Soft delete a fulfillment' })
	@ApiResponse({ status: HttpStatus.ACCEPTED, description: 'Fulfillment soft deleted' })
	@Permissions(FULFILLMENT_PERMISSIONS.FULFILLMENTS_EDIT)
	@Delete(':id/soft')
	@HttpCode(HttpStatus.ACCEPTED)
	@UsePipes(new AbstractValidationPipe({ whitelist: true }, { query: TenantOrganizationBaseDTO }))
	async softRemove(@Param('id', UUIDValidationPipe) id: string, ...options: any[]): Promise<any> {
		return await super.softRemove(id, ...options);
	}

	/**
	 * Restores a soft-deleted fulfilment.
	 *
	 * The route belongs to `CrudController`, and this override exists only to state its permission: the
	 * base declares it with no permission metadata at all, and `PermissionGuard`
	 * (`shared/guards/permission.guard.ts`) returns `true` to empty metadata — `if (isEmpty(permissions))
	 * { return true; }` — so an inherited handler stands on the class-level read grant alone. Restoring
	 * is the same destructive grant exercised backwards, so it states `FULFILLMENTS_EDIT` as well.
	 *
	 * @param id The fulfilment.
	 * @returns The restored fulfilment.
	 */
	@ApiOperation({ summary: 'Restore a soft-deleted fulfillment' })
	@ApiResponse({ status: HttpStatus.ACCEPTED, description: 'Fulfillment restored' })
	@Permissions(FULFILLMENT_PERMISSIONS.FULFILLMENTS_EDIT)
	@Put(':id/recover')
	@HttpCode(HttpStatus.ACCEPTED)
	@UsePipes(new AbstractValidationPipe({ whitelist: true }, { query: TenantOrganizationBaseDTO }))
	async softRecover(@Param('id', UUIDValidationPipe) id: string, ...options: any[]): Promise<any> {
		return await super.softRecover(id, ...options);
	}
}

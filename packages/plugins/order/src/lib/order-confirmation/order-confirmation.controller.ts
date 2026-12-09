import { Body, Controller, HttpCode, HttpStatus, Param, Post, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { FeatureFlag } from '@gauzy/common';
import { ID } from '@gauzy/contracts';
import {
	FeatureFlagGuard,
	Idempotent,
	PermissionGuard,
	Permissions,
	TenantPermissionGuard,
	UUIDValidationPipe,
	UseValidationPipe
} from '@gauzy/core';
import { OrderFeatures } from '../order.features';
import { ORDER_PERMISSIONS } from '../order.permissions';
import { SendOrderConfirmationDTO } from './dto';
import { IOrderConfirmationDelivery, OrderConfirmationService } from './order-confirmation.service';

/**
 * Sends an order's confirmation to its buyer again.
 *
 * A controller of its own beside the order controller, under the same path and the same guards: the route answers
 * `404` while `FEATURE_ORDER` is off for the tenant, and requires `ORDERS_EDIT`.
 */
@ApiTags('Order')
@UseGuards(TenantPermissionGuard, PermissionGuard, FeatureFlagGuard)
@FeatureFlag(OrderFeatures.ORDER)
@Permissions(ORDER_PERMISSIONS.ORDERS_EDIT)
@Controller('/orders')
export class OrderConfirmationController {
	constructor(private readonly confirmationService: OrderConfirmationService) {}

	/**
	 * Emails a confirmed order's confirmation to the order's own address.
	 *
	 * Rate limited: each call sends an email, so a caller holding `ORDERS_EDIT` cannot use the route to flood a
	 * buyer's inbox.
	 *
	 * @param id The order.
	 * @param _body Names nothing: it is declared so the validation pipe refuses a body that names a field, such as
	 * an address to send to.
	 * @returns Whether the email went, and where.
	 */
	@ApiOperation({ summary: "Send an order's confirmation to its buyer again" })
	@ApiResponse({ status: HttpStatus.OK, description: '`sent` says whether the email went, and `recipient` where' })
	@ApiResponse({ status: HttpStatus.BAD_REQUEST, description: 'The body names a field; the route takes none' })
	@ApiResponse({ status: HttpStatus.CONFLICT, description: 'The order is not confirmed, being worked or completed' })
	@ApiResponse({ status: HttpStatus.NOT_FOUND, description: 'No such order of the tenant' })
	@Throttle({ default: { limit: 5, ttl: 60000 } })
	@Idempotent({ scope: 'order.confirmation.send', required: false, resourceType: 'order' })
	@Post(':id/confirmation/send')
	@HttpCode(HttpStatus.OK)
	@UseValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true })
	async send(
		@Param('id', UUIDValidationPipe) id: ID,
		@Body() _body: SendOrderConfirmationDTO
	): Promise<IOrderConfirmationDelivery> {
		return this.confirmationService.send(id);
	}
}

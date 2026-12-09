import { UseGuards } from '@nestjs/common';
import { Args, ID, Mutation, Resolver } from '@nestjs/graphql';
import { Throttle } from '@nestjs/throttler';
import { FeatureFlag } from '@gauzy/common';
import {
	FEATURE_GRAPHQL,
	FeatureFlagGuard,
	Idempotent,
	PermissionGuard,
	Permissions,
	TenantPermissionGuard
} from '@gauzy/core';
import { OrderFeatures } from '../order.features';
import { ORDER_PERMISSIONS } from '../order.permissions';
import { IOrderConfirmationDelivery, OrderConfirmationService } from './order-confirmation.service';

/**
 * `OrderConfirmation` over GraphQL: the mirror of `POST /orders/:id/confirmation/send`, with the same service
 * method, the same grant, the same rate limit and the same retry scope. A mutation states its retry key as
 * `idempotencyKey`, as the order mutations do, because one request may carry several mutations.
 *
 * Gated on the GraphQL endpoint and on `FEATURE_ORDER`, so a tenant with either off is refused the field as the
 * route answers `404`. A provider of `OrderConfirmationModule`, not one of `orderResolvers`: the order module, which
 * the worker hosts, never builds the confirmation.
 */
@Resolver()
@UseGuards(TenantPermissionGuard, PermissionGuard, FeatureFlagGuard)
@FeatureFlag(FEATURE_GRAPHQL)
@FeatureFlag(OrderFeatures.ORDER)
@Permissions(ORDER_PERMISSIONS.ORDERS_EDIT)
export class OrderConfirmationResolver {
	constructor(private readonly confirmationService: OrderConfirmationService) {}

	/**
	 * Sends a confirmed order's confirmation to the order's own address again.
	 *
	 * Rate limited as the route is: the global throttler guard runs per resolved field, so every alias of the field
	 * in one request spends one call of the allowance.
	 *
	 * @param id The order.
	 * @returns Whether the email went, and where.
	 */
	@Throttle({ default: { limit: 5, ttl: 60000 } })
	@Idempotent({ scope: 'order.confirmation.send', required: false, resourceType: 'order' })
	@Mutation(() => Object, { name: 'sendOrderConfirmation' })
	async sendOrderConfirmation(@Args('id', { type: () => ID }) id: string): Promise<IOrderConfirmationDelivery> {
		return this.confirmationService.send(id);
	}
}

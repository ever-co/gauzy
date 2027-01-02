import { PluginSubscriptionStatus } from '@gauzy/contracts';
import { Logger } from '@nestjs/common';
import { EventsHandler, IEventHandler } from '@nestjs/cqrs';
import { PluginSubscriptionService } from '../../services/plugin-subscription.service';
import { MULTIPLE_PAYMENT_FAILURES } from './plugin-billing-failed.handler';
import { PluginBillingPaidEvent } from '../plugin-billing-paid.event';

/**
 * Event handler for PluginBillingPaidEvent
 * Updates subscription status and handles post-payment actions
 */
@EventsHandler(PluginBillingPaidEvent)
export class PluginBillingPaidHandler implements IEventHandler<PluginBillingPaidEvent> {
	private readonly logger = new Logger(PluginBillingPaidHandler.name);

	constructor(private readonly pluginSubscriptionService: PluginSubscriptionService) {}

	/**
	 * Handles the billing paid event
	 * @param event - The billing paid event
	 */
	async handle(event: PluginBillingPaidEvent): Promise<void> {
		const { billing, paymentReference } = event;

		try {
			this.logger.log(`Handling billing paid event for billing: ${billing.id}`);

			// Get the subscription, in its own tenant: the publisher, who marks the bill, is of another one
			const subscription = await this.pluginSubscriptionService.findOneInAnyTenant(billing.subscriptionId);
			if (!subscription) {
				this.logger.warn(`Subscription not found for billing: ${billing.id}`);
				return;
			}

			// The failures are over: a single later one must not suspend the subscription again
			const { suspendedAt, suspensionReason, ...kept } = subscription.metadata ?? {};
			// Only a suspension for unpaid bills ends with a payment, not one the publisher decided
			const reactivated =
				subscription.status === PluginSubscriptionStatus.SUSPENDED &&
				suspensionReason === MULTIPLE_PAYMENT_FAILURES;

			await this.pluginSubscriptionService.updateInAnyTenant(billing.subscriptionId, {
				...(reactivated && { status: PluginSubscriptionStatus.ACTIVE }),
				metadata: {
					...(reactivated ? kept : subscription.metadata),
					...(reactivated && {
						reactivatedAt: new Date().toISOString(),
						reactivatedBy: 'payment_success'
					}),
					paymentFailureCount: 0,
					lastPaymentDate: new Date().toISOString(),
					lastPaymentAmount: billing.amount,
					lastPaymentReference: paymentReference
				}
			});
			if (reactivated) {
				this.logger.log(`Reactivated suspended subscription: ${billing.subscriptionId}`);
			}

			// TODO: Send payment confirmation email
			// TODO: Generate invoice/receipt
			// TODO: Update analytics/reporting

			this.logger.log(`Successfully handled billing paid event for billing: ${billing.id}`);
		} catch (error) {
			this.logger.error(
				`Error handling billing paid event for billing ${billing.id}: ${error.message}`,
				error.stack
			);
		}
	}
}

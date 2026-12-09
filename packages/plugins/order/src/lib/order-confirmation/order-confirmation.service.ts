import { ConflictException, Injectable, InternalServerErrorException } from '@nestjs/common';
import { ID, OrderStatus } from '@gauzy/contracts';
import { EmailService, IOrderConfirmationEmail, RequestContext } from '@gauzy/core';
import { Order } from '../order/order.entity';
import { OrderService } from '../order/order.service';
import { OrderAddressService } from '../order-address/order-address.service';
import { OrderTotalsService } from '../order-totals/order-totals.service';
import { confirmationLanguageOf, customerNameOf, orderConfirmationContent } from './order-confirmation.content';

/** The statuses of an order its buyer has been told is confirmed: confirmed, being worked, or done. */
export const ORDER_CONFIRMED_STATUSES: readonly OrderStatus[] = [
	OrderStatus.CONFIRMED,
	OrderStatus.PROCESSING,
	OrderStatus.COMPLETED
];

/** What sending an order's confirmation did. */
export interface IOrderConfirmationDelivery {
	/** Whether the email was handed to the mail transport. */
	readonly sent: boolean;
	/** The address it was sent to, when there was one. */
	readonly recipient?: string;
	/**
	 * Why it was not sent: `NO_RECIPIENT` (the order carries no address) or `EMAIL_NOT_SENT` (the mail transport
	 * refused it, or the address is of a domain the platform never emails).
	 */
	readonly reason?: 'NO_RECIPIENT' | 'EMAIL_NOT_SENT';
}

/**
 * Emails an order's confirmation to its buyer: the order's number, the day it was placed, its lines and totals, in
 * the buyer's language, through the platform's `order-confirmation` template and the organization's mail settings.
 *
 * It is sent only when a user asks for it: no order is emailed when it is confirmed, whatever its source, so a
 * checkout buyer receives exactly what they received before.
 */
@Injectable()
export class OrderConfirmationService {
	constructor(
		private readonly orderService: OrderService,
		private readonly totalsService: OrderTotalsService,
		private readonly addressService: OrderAddressService,
		private readonly emailService: EmailService
	) {}

	/**
	 * Sends the confirmation of a confirmed order again, to the order's own address.
	 *
	 * The address is always the order's: a caller cannot name another one, so the resend cannot email an order's
	 * contents to an arbitrary address.
	 *
	 * A send that could not be made is an outcome rather than an error: nothing was written, and the caller says the
	 * email did not go.
	 *
	 * @param orderId The order.
	 * @returns Whether the email went, and where.
	 * @throws NotFoundException when the order is not the caller's.
	 * @throws ConflictException with `ORDER_NOT_CONFIRMED` when the order is not confirmed, being worked or done.
	 */
	public async send(orderId: ID): Promise<IOrderConfirmationDelivery> {
		const order = await this.orderService.findOneByIdString(orderId);
		this.assertConfirmed(order);

		const email = recipientOf(order);
		if (!email) {
			return { sent: false, reason: 'NO_RECIPIENT' };
		}

		const confirmation = await this.emailOf(order, email);
		try {
			const sent = await this.emailService.sendOrderConfirmation(confirmation);
			if (!sent) {
				return { sent: false, recipient: email, reason: 'EMAIL_NOT_SENT' };
			}
			return { sent: true, recipient: email };
		} catch {
			return { sent: false, recipient: email, reason: 'EMAIL_NOT_SENT' };
		}
	}

	/** The email of one order, to one address. */
	private async emailOf(order: Order, email: string): Promise<IOrderConfirmationEmail> {
		const breakdown = await this.totalsService.computeBreakdown(order);
		const languageCode = confirmationLanguageOf(order.locale, RequestContext.getLanguageCode());
		const customerName = customerNameOf(await this.billingAddressOf(order));
		const content = orderConfirmationContent(order, breakdown, languageCode, customerName);

		return {
			...content,
			languageCode,
			email,
			...tenancyOf(order)
		};
	}

	/** The order's billing address, which names whom the email greets; null when the order has none. */
	private async billingAddressOf(order: Order) {
		if (!order.billingAddressId) {
			return null;
		}
		return this.addressService.findOneByIdString(order.billingAddressId).catch(() => null);
	}

	/**
	 * @throws ConflictException with `ORDER_NOT_CONFIRMED` when the buyer was never told the order is confirmed: a
	 * draft, an order awaiting approval or action, a cancelled or an archived one.
	 */
	private assertConfirmed(order: Order): void {
		if (ORDER_CONFIRMED_STATUSES.includes(order.status)) {
			return;
		}
		throw new ConflictException({
			message: `Order ${order.number} is ${order.status}, and only a confirmed order has a confirmation to send.`,
			code: 'ORDER_NOT_CONFIRMED',
			details: { orderId: order.id, status: order.status, confirmed: ORDER_CONFIRMED_STATUSES }
		});
	}
}

/**
 * The tenant and organization an order's email is sent through and filed under: the order's own.
 *
 * @throws InternalServerErrorException for an order row without them, which no order write produces.
 */
function tenancyOf(order: Order): Pick<IOrderConfirmationEmail, 'organizationId' | 'tenantId'> {
	if (!order.organizationId || !order.tenantId) {
		throw new InternalServerErrorException(`Order ${order.number} carries no tenant or organization.`);
	}
	return { organizationId: order.organizationId, tenantId: order.tenantId };
}

/** Where the email goes: the order's own address; empty when it carries none. */
function recipientOf(order: Order): string {
	return String(order.email ?? '').trim();
}

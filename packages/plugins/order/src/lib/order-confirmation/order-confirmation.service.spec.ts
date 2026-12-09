/**
 * Sending an order's confirmation again. The order, its totals and its address are read through doubles answering
 * what the real services answer; the content is built by the real pure functions. `@gauzy/core` and the order
 * services are doubled at the module boundary for the reason the package's other suites state: their barrels boot
 * the whole application graph.
 */
let mockLanguage = 'en';

jest.mock('@gauzy/core', () => ({
	...jest.requireActual('@gauzy/core/src/lib/money/decimal'),
	...jest.requireActual('@gauzy/core/src/lib/money/rounding'),
	EmailService: class EmailService {},
	RequestContext: { getLanguageCode: () => mockLanguage }
}));
jest.mock('../order/order.service', () => ({ OrderService: class OrderService {} }));
jest.mock('../order-address/order-address.service', () => ({ OrderAddressService: class OrderAddressService {} }));
jest.mock('../order-totals/order-totals.service', () => ({ OrderTotalsService: class OrderTotalsService {} }));

import { ConflictException, NotFoundException } from '@nestjs/common';
import { OrderStatus } from '@gauzy/contracts';
import { OrderLineKind } from '../order.types';
import { OrderConfirmationService } from './order-confirmation.service';

const ORDER = {
	id: 'order-1',
	tenantId: 'tenant-1',
	organizationId: 'org-1',
	number: 'SO-1042',
	status: OrderStatus.CONFIRMED,
	email: 'marie@acme.test',
	locale: 'fr-FR',
	currency: 'EUR',
	currencyDecimals: 2,
	placedAt: new Date('2026-11-28T10:00:00Z'),
	billingAddressId: 'address-1'
};

const BREAKDOWN = {
	lines: [
		{
			line: { title: 'Oak desk', kind: OrderLineKind.ITEM },
			quantity: '2',
			unitPrice: '320',
			subtotal: '640',
			discount: '0',
			tax: '128',
			total: '768'
		}
	],
	shippingMethods: [],
	exactTotals: {
		itemSubtotal: '640',
		discountTotal: '0',
		shippingSubtotal: '0',
		taxTotal: '128',
		shippingTaxTotal: '0',
		grandTotal: '768'
	}
};

describe('OrderConfirmationService', () => {
	let orders: { findOneByIdString: jest.Mock };
	let totals: { computeBreakdown: jest.Mock };
	let addresses: { findOneByIdString: jest.Mock };
	let emails: { sendOrderConfirmation: jest.Mock };
	let service: OrderConfirmationService;

	beforeEach(() => {
		mockLanguage = 'en';
		orders = { findOneByIdString: jest.fn(async () => ({ ...ORDER })) };
		totals = { computeBreakdown: jest.fn(async () => BREAKDOWN) };
		addresses = { findOneByIdString: jest.fn(async () => ({ firstName: 'Marie', lastName: 'Martin' })) };
		emails = { sendOrderConfirmation: jest.fn(async () => true) };
		service = new OrderConfirmationService(orders as never, totals as never, addresses as never, emails as never);
	});

	it("emails a confirmed order to its buyer's address, in the language they ordered in, with its lines and totals", async () => {
		await expect(service.send('order-1')).resolves.toEqual({ sent: true, recipient: 'marie@acme.test' });

		expect(orders.findOneByIdString).toHaveBeenCalledWith('order-1');
		expect(addresses.findOneByIdString).toHaveBeenCalledWith('address-1');
		expect(emails.sendOrderConfirmation).toHaveBeenCalledWith({
			languageCode: 'fr',
			email: 'marie@acme.test',
			organizationId: 'org-1',
			tenantId: 'tenant-1',
			orderNumber: 'SO-1042',
			placedAt: ORDER.placedAt,
			customerName: 'Marie Martin',
			currency: 'EUR',
			lines: [{ title: 'Oak desk', quantity: '2', amount: '640,00' }],
			subtotal: '640,00',
			discount: null,
			shipping: null,
			tax: '128,00',
			total: '768,00'
		});
	});

	it("emails only the order's own address: an address a caller passes beside the order is never used", async () => {
		// A caller that still passes an address (an old client, plain JavaScript) cannot redirect the email.
		const sendWithStrayAddress = service.send as (orderId: string, recipient?: string) => Promise<unknown>;

		await expect(sendWithStrayAddress.call(service, 'order-1', 'attacker@evil.test')).resolves.toEqual({
			sent: true,
			recipient: 'marie@acme.test'
		});

		expect(emails.sendOrderConfirmation).toHaveBeenCalledTimes(1);
		expect(emails.sendOrderConfirmation).toHaveBeenCalledWith(
			expect.objectContaining({ email: 'marie@acme.test' })
		);
	});

	it('writes in the language of the user who sends it when the order states none', async () => {
		mockLanguage = 'bg';
		orders.findOneByIdString.mockResolvedValueOnce({ ...ORDER, locale: undefined });

		await service.send('order-1');

		expect(emails.sendOrderConfirmation).toHaveBeenCalledWith(
			expect.objectContaining({ languageCode: 'bg', total: '768,00' })
		);
	});

	it('greets nobody by name when the order has no billing address, or it cannot be read', async () => {
		orders.findOneByIdString.mockResolvedValueOnce({ ...ORDER, billingAddressId: undefined });
		await service.send('order-1');

		addresses.findOneByIdString.mockRejectedValueOnce(new NotFoundException());
		await service.send('order-1');

		expect(addresses.findOneByIdString).toHaveBeenCalledTimes(1);
		expect(emails.sendOrderConfirmation.mock.calls.map(([email]) => email.customerName)).toEqual([null, null]);
	});

	it.each([OrderStatus.CONFIRMED, OrderStatus.PROCESSING, OrderStatus.COMPLETED])(
		'sends the confirmation of an order that is %s',
		async (status) => {
			orders.findOneByIdString.mockResolvedValueOnce({ ...ORDER, status });

			await expect(service.send('order-1')).resolves.toEqual(expect.objectContaining({ sent: true }));
		}
	);

	it.each([
		OrderStatus.DRAFT,
		OrderStatus.PENDING,
		OrderStatus.REQUIRES_ACTION,
		OrderStatus.CANCELED,
		OrderStatus.ARCHIVED
	])('refuses an order that is %s, which has no confirmation to send, and emails nothing', async (status) => {
		orders.findOneByIdString.mockResolvedValueOnce({ ...ORDER, status });

		const refusal = await service.send('order-1').catch((error) => error);

		expect(refusal).toBeInstanceOf(ConflictException);
		expect(refusal.getResponse()).toEqual(
			expect.objectContaining({ code: 'ORDER_NOT_CONFIRMED', details: expect.objectContaining({ status }) })
		);
		expect(emails.sendOrderConfirmation).not.toHaveBeenCalled();
	});

	it.each([null, ' '])('says there is no recipient when the order carries no address (%p)', async (email) => {
		orders.findOneByIdString.mockResolvedValueOnce({ ...ORDER, email });

		await expect(service.send('order-1')).resolves.toEqual({ sent: false, reason: 'NO_RECIPIENT' });

		expect(totals.computeBreakdown).not.toHaveBeenCalled();
		expect(emails.sendOrderConfirmation).not.toHaveBeenCalled();
	});

	it('says the email did not go when the transport refused it or the address is never emailed', async () => {
		emails.sendOrderConfirmation.mockRejectedValueOnce(new Error('SMTP down'));
		emails.sendOrderConfirmation.mockResolvedValueOnce(false);

		const failed = await service.send('order-1');
		const blocked = await service.send('order-1');

		expect(failed).toEqual({ sent: false, recipient: 'marie@acme.test', reason: 'EMAIL_NOT_SENT' });
		expect(blocked).toEqual({ sent: false, recipient: 'marie@acme.test', reason: 'EMAIL_NOT_SENT' });
	});

	it('answers an order of another tenant as not found, and emails nothing', async () => {
		orders.findOneByIdString.mockRejectedValueOnce(new NotFoundException('The requested record was not found'));

		await expect(service.send('order-1')).rejects.toThrow(NotFoundException);

		expect(emails.sendOrderConfirmation).not.toHaveBeenCalled();
	});
});

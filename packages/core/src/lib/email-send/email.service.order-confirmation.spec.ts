import '../core/entities/internal';

import { NotFoundException } from '@nestjs/common';
import { environment as env } from '@gauzy/config';
import { EmailStatusEnum, EmailTemplateEnum, LanguagesEnum } from '@gauzy/contracts';
import { RequestContext } from '../core/context';
import { EmailService, IOrderConfirmationEmail } from './email.service';

/**
 * `order-confirmation`: the buyer of an order hears that it is confirmed, with its lines and totals. The order's own
 * tenant and organization decide the mail settings and the email history, never the request, so a user's resend and a
 * pass without a request send the same email.
 */
describe('EmailService.sendOrderConfirmation', () => {
	const organization = {
		id: 'org-1',
		tenantId: 'tenant-1',
		name: 'Acme Store',
		dateFormat: 'DD.MM.YYYY',
		timeZone: 'Europe/Sofia'
	};

	let service: EmailService;
	let send: jest.Mock;
	let getEmailInstance: jest.Mock;
	let save: jest.Mock;
	let findOrganization: jest.Mock;
	let logger: { warn: jest.Mock; error: jest.Mock; log: jest.Mock };

	beforeEach(() => {
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(undefined);
		send = jest.fn(async () => ({
			originalMessage: { subject: 'Your order SO-1042 from Acme Store is confirmed', html: '<p>h</p>' }
		}));
		getEmailInstance = jest.fn(async () => ({ send }));
		save = jest.fn(async (entity: unknown) => entity);
		findOrganization = jest.fn(async () => organization);
		service = new EmailService(
			{ save } as never,
			{ findOneBy: jest.fn(async () => ({ id: 'template-1' })) } as never,
			{ findOneBy: findOrganization } as never,
			{ getEmailInstance } as never
		);
		logger = { warn: jest.fn(), error: jest.fn(), log: jest.fn() };
		Object.assign(service, { logger });
	});

	afterEach(() => jest.restoreAllMocks());

	const confirmation: IOrderConfirmationEmail = {
		languageCode: LanguagesEnum.BULGARIAN,
		email: 'marie@acme.test',
		organizationId: 'org-1',
		tenantId: 'tenant-1',
		orderNumber: 'SO-1042',
		placedAt: new Date('2026-11-28T22:30:00Z'),
		customerName: 'Marie Martin',
		currency: 'EUR',
		lines: [{ title: 'Oak desk', quantity: '2', amount: '640.00' }],
		subtotal: '640.00',
		discount: '40.00',
		shipping: '25.00',
		tax: '125.00',
		total: '750.00'
	};

	it("sends the template through the order organization's mail settings, the day in its own zone and format", async () => {
		await expect(service.sendOrderConfirmation(confirmation)).resolves.toBe(true);

		expect(findOrganization).toHaveBeenCalledWith({ id: 'org-1', tenantId: 'tenant-1' });
		expect(getEmailInstance).toHaveBeenCalledWith({ organizationId: 'org-1', tenantId: 'tenant-1' });
		expect(send).toHaveBeenCalledWith({
			template: EmailTemplateEnum.ORDER_CONFIRMATION,
			message: { to: 'marie@acme.test' },
			locals: {
				...env.appIntegrationConfig,
				locale: LanguagesEnum.BULGARIAN,
				organizationId: 'org-1',
				tenantId: 'tenant-1',
				organizationName: 'Acme Store',
				orderNumber: 'SO-1042',
				// 22:30 UTC on the 28th is already the 29th in Sofia
				placedOn: '29.11.2026',
				customerName: 'Marie Martin',
				currency: 'EUR',
				lines: [{ title: 'Oak desk', quantity: '2', amount: '640.00' }],
				subtotal: '640.00',
				discount: '40.00',
				shipping: '25.00',
				tax: '125.00',
				total: '750.00'
			}
		});
	});

	it('sends empty values for what the order does not state, which the template leaves out', async () => {
		await service.sendOrderConfirmation({
			...confirmation,
			placedAt: null,
			customerName: undefined,
			discount: null,
			shipping: undefined
		});

		expect(send.mock.calls[0][0].locals).toEqual(
			expect.objectContaining({ placedOn: '', customerName: '', discount: '', shipping: '' })
		);
	});

	it("files the email in the organization's history, in its tenant", async () => {
		await service.sendOrderConfirmation(confirmation);

		expect(save).toHaveBeenCalledWith(
			expect.objectContaining({
				email: 'marie@acme.test',
				name: 'Your order SO-1042 from Acme Store is confirmed',
				status: EmailStatusEnum.SENT,
				tenantId: 'tenant-1',
				organizationId: 'org-1'
			})
		);
	});

	it('files a failed send as failed and raises it, so the caller can say the email did not go', async () => {
		send.mockRejectedValueOnce(new Error('SMTP down'));

		await expect(service.sendOrderConfirmation(confirmation)).rejects.toThrow('SMTP down');

		expect(logger.error).toHaveBeenCalledWith(
			expect.stringContaining('The confirmation of order SO-1042 could not be emailed')
		);
		expect(save).toHaveBeenCalledWith(expect.objectContaining({ status: EmailStatusEnum.FAILED }));
	});

	it('sends nothing to an address of a blocked domain, and answers that it did not', async () => {
		await expect(service.sendOrderConfirmation({ ...confirmation, email: 'marie@example.com' })).resolves.toBe(
			false
		);

		expect(send).not.toHaveBeenCalled();
		expect(save).not.toHaveBeenCalled();
	});

	it('reads the blocked domain in any case', async () => {
		await expect(service.sendOrderConfirmation({ ...confirmation, email: 'Marie@EXAMPLE.COM' })).resolves.toBe(
			false
		);

		expect(send).not.toHaveBeenCalled();
	});

	it('reads a recipient written with a display name by the address inside its angle brackets', async () => {
		await expect(
			service.sendOrderConfirmation({ ...confirmation, email: 'Marie <marie@example.com>' })
		).resolves.toBe(false);

		expect(send).not.toHaveBeenCalled();
	});

	it.each(['buyer@example.com.au', 'buyer@notexample.com'])(
		'emails %s, whose domain only contains the blocked one',
		async (email) => {
			await expect(service.sendOrderConfirmation({ ...confirmation, email })).resolves.toBe(true);

			expect(send).toHaveBeenCalledWith(expect.objectContaining({ message: { to: email } }));
		}
	);

	it('sends nothing for an organization the tenant does not have', async () => {
		findOrganization.mockResolvedValueOnce(null);

		await expect(service.sendOrderConfirmation(confirmation)).rejects.toThrow(NotFoundException);

		expect(send).not.toHaveBeenCalled();
		expect(save).not.toHaveBeenCalled();
	});
});

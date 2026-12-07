import '../core/entities/internal';

import { IInviteUserModel, IOrganization, IUser, LanguagesEnum } from '@gauzy/contracts';
import { RequestContext } from '../core/context';
import { EmailService } from './email.service';

/**
 * A sender skips an address only when its whole domain is one the platform never emails (`example.com`), in any case.
 * An address of a longer domain that only contains it is emailed.
 */
describe('EmailService - recipients of a blocked domain', () => {
	const organization = { id: 'org-1', tenantId: 'tenant-1', name: 'Acme' } as IOrganization;

	let service: EmailService;
	let send: jest.Mock;

	beforeEach(() => {
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue('tenant-1');
		send = jest.fn(async () => ({ originalMessage: { subject: 's', html: 'h' } }));
		const instance = { send };
		service = new EmailService(
			{ save: jest.fn(async (entity: unknown) => entity) } as never,
			{ findOneBy: jest.fn(async () => ({ id: 'template-1' })) } as never,
			{ findOneBy: jest.fn(async () => organization) } as never,
			{ getEmailInstance: jest.fn(async () => instance), getInstance: jest.fn(async () => instance) } as never
		);
		(service as unknown as { logger: unknown }).logger = { warn: jest.fn(), error: jest.fn(), log: jest.fn() };
	});

	afterEach(() => jest.restoreAllMocks());

	function emailInvoiceTo(email: string): Promise<boolean> {
		return service.emailInvoice(
			LanguagesEnum.ENGLISH,
			email,
			'cGRm',
			43,
			'invoice-43',
			false,
			'token',
			'https://app.ever.team',
			organization
		);
	}

	function inviteUser(email: string): Promise<void> {
		const invite = {
			email,
			role: 'EMPLOYEE',
			organization,
			registerUrl: 'https://app.ever.team/#/auth/accept-invite',
			languageCode: LanguagesEnum.ENGLISH
		} as unknown as IInviteUserModel;
		return service.inviteUser(invite);
	}

	function requestPasswordFor(email: string): Promise<void> {
		const user = { id: 'user-1', email, name: 'Marie Martin' } as IUser;
		return service.requestPassword(user, 'https://app.ever.team/#/auth/reset-password', LanguagesEnum.ENGLISH);
	}

	describe.each([
		['an invoice', emailInvoiceTo],
		['a user invitation', inviteUser],
		['a password reset', requestPasswordFor]
	])('%s', (_name, sendTo: (email: string) => Promise<unknown>) => {
		it.each(['marie@example.com', 'MARIE@EXAMPLE.COM'])('is not sent to %s', async (email) => {
			await sendTo(email);

			expect(send).not.toHaveBeenCalled();
		});

		it.each(['marie@example.com.au', 'marie@notexample.com'])(
			'is sent to %s, whose domain only contains the blocked one',
			async (email) => {
				await sendTo(email);

				expect(send).toHaveBeenCalledWith(
					expect.objectContaining({ message: expect.objectContaining({ to: email }) })
				);
			}
		);
	});

	it('does not send an invoice to a blocked address written with a display name', async () => {
		await expect(emailInvoiceTo('Marie <marie@example.com>')).resolves.toBe(false);

		expect(send).not.toHaveBeenCalled();
	});

	it.each([
		['marie@example.com', true],
		['MARIE@EXAMPLE.COM', true],
		['Marie <marie@example.com>', true],
		['marie@example.com.au', false]
	])('tells a caller whether %s is of a blocked domain', (email, isBlocked) => {
		expect(service.isOfBlockedDomain(email)).toBe(isBlocked);
	});
});

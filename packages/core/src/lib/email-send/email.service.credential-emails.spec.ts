import '../core/entities/internal';

import { EmailStatusEnum, IOrganization, IUser, LanguagesEnum } from '@gauzy/contracts';
import { EmailService } from './email.service';

/**
 * An email that carries a live link or code is recorded with its subject and status, without its body, which the email
 * history of the tenant shows. An email that carries none keeps its body.
 */
describe('EmailService: what the history keeps of an email that carries a credential', () => {
	const EMAIL = 'ada@example.test';
	const BODY = '<p>Your code is 482913</p>';
	const USER = { id: 'user-1', email: EMAIL, name: 'Ada' } as IUser;
	const ORGANIZATION = { id: 'organization-1', tenantId: 'tenant-1', name: 'Example' } as IOrganization;
	const RESET_LINK = 'https://app.example.com/#/auth/reset-password?token=signed';

	function serviceOver() {
		const saved: Record<string, unknown>[] = [];
		const instance = { send: jest.fn(async () => ({ originalMessage: { subject: 'Your code', html: BODY } })) };
		const service = new EmailService(
			{ save: async (row: Record<string, unknown>) => (saved.push(row), row) } as never,
			{ findOneBy: async () => ({ id: 'template-1' }) } as never,
			{} as never,
			{ getInstance: async () => instance, getEmailInstance: async () => instance } as never
		);
		return { service, saved };
	}

	const senders: [string, (service: EmailService) => Promise<unknown>][] = [
		['a password reset', (service) => service.requestPassword(USER, RESET_LINK, LanguagesEnum.ENGLISH)],
		[
			'a password reset of several workspaces',
			(service) =>
				service.multiTenantResetPassword(
					EMAIL,
					[{ resetLink: RESET_LINK, user: USER }] as never,
					LanguagesEnum.ENGLISH,
					'https://app.example.com'
				)
		],
		[
			'a sign-in code',
			(service) =>
				service.sendMagicLoginCode({
					email: EMAIL,
					magicCode: '482913',
					magicLink: 'https://app.example.com/#/auth/magic-sign-in?code=482913',
					locale: LanguagesEnum.ENGLISH,
					integration: {} as never
				})
		],
		['a change of address', (service) => service.emailReset(USER, LanguagesEnum.ENGLISH, '482913', ORGANIZATION)]
	];

	it.each(senders)('records %s without its body', async (_label, send) => {
		const { service, saved } = serviceOver();

		await send(service);

		expect(saved).toHaveLength(1);
		expect(saved[0]).toMatchObject({ email: EMAIL, name: 'Your code', status: EmailStatusEnum.SENT });
		expect(saved[0]['content']).toBeUndefined();
	});

	it('keeps the body of an email that carries none', async () => {
		const { service, saved } = serviceOver();

		await service.sendRejectionEmail(
			LanguagesEnum.ENGLISH,
			EMAIL,
			'Ada',
			ORGANIZATION,
			'https://app.example.com'
		);

		expect(saved[0]).toMatchObject({ content: BODY, status: EmailStatusEnum.SENT });
	});
});

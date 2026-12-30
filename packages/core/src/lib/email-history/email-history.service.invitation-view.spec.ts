import '../core/entities/internal';

import { InviteStatusEnum, PermissionsEnum, RolesEnum } from '@gauzy/contracts';
import { RequestContext } from '../core/context';
import { EmailHistoryResendHandler } from './commands/handler/email-history.resend.handler';
import { EmailHistoryModule } from './email-history.module';
import { EmailHistoryService } from './email-history.service';
import { TypeOrmInviteRepository } from '../invite/repository/type-orm-invite.repository';

/**
 * The email an invitation was sent in holds the link that accepts it. The list of invitations keeps that credential
 * from a caller who could not have issued the invitation; the list of sent emails answers by the same rule.
 */
describe('EmailHistoryService: the invitations among the sent emails', () => {
	const TENANT = '6a000000-0000-4000-8000-000000000001';
	const OWNER_TOKEN = 'eyJhbGciOiJIUzI1NiJ9.b3duZXI.c2lnbmVk';
	const STAFF_TOKEN = 'eyJhbGciOiJIUzI1NiJ9.c3RhZmY.c2lnbmVk';

	const bodyWith = (token: string) => `<a href="https://app.example.com/#/auth/accept-invite?token=${token}">Join</a>`;
	const OWNER_EMAIL = { id: 'owner', email: 'olga@example.com', name: 'Invitation', content: bodyWith(OWNER_TOKEN) };
	const STAFF_EMAIL = { id: 'staff', email: 'sam@example.com', name: 'Invitation', content: bodyWith(STAFF_TOKEN) };
	const NOTICE = { id: 'notice', email: 'olga@example.com', name: 'Timesheet', content: '<p>Approved</p>' };

	const invitationOf = (email: string, token: string, role: RolesEnum, status = InviteStatusEnum.INVITED) => ({
		email,
		token,
		code: null,
		status,
		role: { name: role }
	});

	function serviceOver(ownerStatus = InviteStatusEnum.INVITED) {
		const query: Record<string, unknown> = { alias: 'email_sent' };
		const chained = ['leftJoin', 'addSelect', 'where', 'andWhere', 'take', 'skip', 'orderBy', 'withDeleted'];
		chained.forEach((method) => (query[method] = jest.fn(() => query)));
		query['getManyAndCount'] = jest.fn(async () => [[{ ...OWNER_EMAIL }, { ...STAFF_EMAIL }, { ...NOTICE }], 3]);

		const invitations = {
			find: jest.fn(async () => [
				invitationOf('olga@example.com', OWNER_TOKEN, RolesEnum.SUPER_ADMIN, ownerStatus),
				invitationOf('sam@example.com', STAFF_TOKEN, RolesEnum.EMPLOYEE)
			])
		};
		const emails = { createQueryBuilder: () => query, metadata: { columns: [], relations: [] } };
		const service = new EmailHistoryService(emails as never, {} as never, invitations as never, {} as never);
		return { service, invitations };
	}

	function signInAs(role: RolesEnum, permissions: PermissionsEnum[] = [PermissionsEnum.ORG_INVITE_EDIT]) {
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(TENANT);
		jest.spyOn(RequestContext, 'currentRoleName').mockReturnValue(role);
		jest.spyOn(RequestContext, 'hasPermission').mockImplementation((permission) => permissions.includes(permission));
	}

	async function bodiesListed(service: EmailHistoryService) {
		const { items, total } = await service.findAll({ where: {} } as never);
		expect(total).toBe(3);
		return Object.fromEntries(items.map((email) => [email.id, email.content]));
	}

	afterEach(() => jest.restoreAllMocks());

	it('lists an invitation above the caller without its body, and every other email whole', async () => {
		signInAs(RolesEnum.ADMIN);
		const { service, invitations } = serviceOver();

		expect(await bodiesListed(service)).toEqual({
			owner: null,
			staff: STAFF_EMAIL.content,
			notice: NOTICE.content
		});
		expect(invitations.find).toHaveBeenCalledWith(
			expect.objectContaining({ where: expect.objectContaining({ tenantId: TENANT }) })
		);
	});

	it('lists every invitation whole to a caller who may issue them all', async () => {
		signInAs(RolesEnum.SUPER_ADMIN);
		const { service } = serviceOver();

		expect(await bodiesListed(service)).toEqual({
			owner: OWNER_EMAIL.content,
			staff: STAFF_EMAIL.content,
			notice: NOTICE.content
		});
	});

	it('lists no invitation body to a caller who may not invite', async () => {
		signInAs(RolesEnum.ADMIN, []);
		const { service } = serviceOver();

		expect(await bodiesListed(service)).toEqual({ owner: null, staff: null, notice: NOTICE.content });
	});

	it('lists an accepted invitation whole, since its link no longer opens anything', async () => {
		signInAs(RolesEnum.ADMIN);
		const { service } = serviceOver(InviteStatusEnum.ACCEPTED);

		expect((await bodiesListed(service))['owner']).toBe(OWNER_EMAIL.content);
	});

	it('answers a resend by the same rule, and leaves the row that was read as it is', async () => {
		signInAs(RolesEnum.ADMIN);
		const { service } = serviceOver();
		const row = { ...OWNER_EMAIL };
		const handler = new EmailHistoryResendHandler({ resendEmail: async () => row } as never, service);

		const answer = await handler.execute({ id: row.id, input: {}, languageCode: 'en' } as never);

		expect(answer).toMatchObject({ id: 'owner', email: 'olga@example.com', content: null });
		expect(row.content).toBe(OWNER_EMAIL.content);
	});

	it('is given the invitations by its module', () => {
		const providers = Reflect.getMetadata('providers', EmailHistoryModule);

		expect(providers).toContain(TypeOrmInviteRepository);
	});
});

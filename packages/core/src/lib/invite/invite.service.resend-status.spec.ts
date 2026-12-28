// Must stay first: loads the entity graph before a service is read (see invite-accept.security.spec.ts).
import '../core/entities/internal';

import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { InvitationTypeEnum, InviteStatusEnum, RolesEnum } from '@gauzy/contracts';
import { RequestContext } from '../core/context';
import { TenantAwareCrudService } from '../core/crud';
import { InviteService } from './invite.service';

/** Which invitations can be sent again, by their status. */
describe('InviteService.resendEmail - the status of the invitation', () => {
	let inviteUser: jest.Mock;
	let update: jest.SpyInstance;

	beforeEach(() => {
		inviteUser = jest.fn();
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue('tenant-1');
		jest.spyOn(RequestContext, 'currentUserId').mockReturnValue('caller-1');
		jest.spyOn(RequestContext, 'currentRoleName').mockReturnValue(RolesEnum.ADMIN);
		// `super.update` at the end of resendEmail.
		update = jest.spyOn(TenantAwareCrudService.prototype, 'update').mockResolvedValue({} as never);
	});

	afterEach(() => jest.restoreAllMocks());

	/** Resends an employee invitation of the given status, as a caller with the given role. */
	function resend(status: InviteStatusEnum, callerRole = RolesEnum.ADMIN) {
		const service: InviteService = Object.create(InviteService.prototype);
		Object.assign(service, {
			logger: { warn: jest.fn(), error: jest.fn(), log: jest.fn() },
			configService: { get: () => 'https://app.example.com' },
			emailService: { inviteUser },
			userService: { findOneByIdString: jest.fn(async () => ({ id: 'caller-1', role: { name: callerRole } })) },
			findOneByIdString: jest.fn(async () => ({
				id: 'invite-1',
				email: 'marie@example.com',
				status,
				organization: { id: 'organization-1', tenantId: 'tenant-1' },
				role: { name: RolesEnum.EMPLOYEE },
				teams: []
			}))
		});
		const input = { inviteId: 'invite-1', inviteType: InvitationTypeEnum.USER };
		return service.resendEmail(input as never, 'en' as never);
	}

	it('refuses an accepted invitation, mails nothing and leaves it accepted', async () => {
		await expect(resend(InviteStatusEnum.ACCEPTED)).rejects.toBeInstanceOf(BadRequestException);

		expect(inviteUser).not.toHaveBeenCalled();
		expect(update).not.toHaveBeenCalled();
	});

	it('answers a caller who may not issue the invitation as before, whatever its status', async () => {
		await expect(resend(InviteStatusEnum.ACCEPTED, RolesEnum.VIEWER)).rejects.toBeInstanceOf(ForbiddenException);
	});

	// The clients offer the resend for each of these
	it.each<[InviteStatusEnum, unknown]>([
		[InviteStatusEnum.INVITED, { id: 'invite-1', status: InviteStatusEnum.INVITED }],
		[InviteStatusEnum.REJECTED, { id: 'invite-1', status: InviteStatusEnum.REJECTED }],
		// Read as expired by its date, whatever is stored
		[InviteStatusEnum.EXPIRED, 'invite-1']
	])('sends an invitation that reads %s again', async (status, criteria) => {
		await resend(status);

		expect(inviteUser).toHaveBeenCalledTimes(1);
		expect(update).toHaveBeenCalledWith(
			criteria,
			expect.objectContaining({ status: InviteStatusEnum.INVITED, token: expect.any(String) })
		);
	});
});

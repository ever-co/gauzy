/**
 * This import must stay FIRST, before any import that pulls a core service: the entity graph has to finish
 * initializing before anything applies the custom validators. See invite-accept.security.spec.ts.
 */
import '../../../core/entities/internal';
import { InvitationExpirationEnum, InvitationTypeEnum } from '@gauzy/contracts';
import { InviteBatchService } from '../../invite-batch.service';
import { InviteService } from '../../invite.service';
import { InviteBulkCreateCommand } from '../invite.bulk.create.command';
import { InviteBulkCreateHandler } from './invite.bulk.create.handler';

const ACME = 'organization-acme';

function build() {
	const answer = { items: [{ id: 'invite-1', email: 'marie@example.com' }], total: 1, ignored: 0 };
	const inviteService = { createBulk: jest.fn(async () => answer) };
	const inviteBatchService = { send: jest.fn(async () => ({ ...answer, results: [] })) };
	const handler = new InviteBulkCreateHandler(
		inviteService as unknown as InviteService,
		inviteBatchService as unknown as InviteBatchService
	);
	return { handler, inviteService, inviteBatchService, answer };
}

describe('InviteBulkCreateHandler', () => {
	/** The bodies today's callers send: the Angular invite form, the Ever Teams web and mobile apps, a person sync. */
	const TODAYS_BODIES = [
		{
			emailIds: ['marie@example.com'],
			roleId: 'role-employee',
			inviteType: InvitationTypeEnum.EMPLOYEE,
			startedWorkOn: new Date('2026-12-01'),
			projectIds: [],
			departmentIds: [],
			organizationContactIds: [],
			teamIds: [],
			organizationId: ACME,
			invitationExpirationPeriod: InvitationExpirationEnum.WEEK
		},
		{
			emailIds: ['marie@example.com'],
			fullName: 'Marie',
			teamIds: ['team-a'],
			inviteType: InvitationTypeEnum.TEAM,
			organizationId: ACME,
			callbackUrl: 'http://localhost:3030/auth/passcode',
			invitationExpirationPeriod: 'Never',
			reportPerAddress: false
		}
	];

	it('answers the bodies of existing callers through createBulk, with the answer they read today', async () => {
		for (const body of TODAYS_BODIES) {
			const { handler, inviteService, inviteBatchService, answer } = build();

			const output = await handler.execute(new InviteBulkCreateCommand(body as any, 'en' as any));

			expect(inviteService.createBulk).toHaveBeenCalledWith(body, 'en', undefined);
			expect(inviteBatchService.send).not.toHaveBeenCalled();
			expect(output).toBe(answer);
			expect(output).not.toHaveProperty('results');
		}
	});

	it('answers address by address a body with a file of addresses, an access profile or the ask for it', async () => {
		for (const extra of [
			{ addressFile: 'marie@example.com' },
			{ accessProfileId: 'profile-1' },
			{ reportPerAddress: true }
		]) {
			const { handler, inviteService, inviteBatchService } = build();
			const body = { ...TODAYS_BODIES[0], ...extra };

			const output = await handler.execute(new InviteBulkCreateCommand(body as any, 'en' as any));

			expect(inviteBatchService.send).toHaveBeenCalledWith(body, 'en');
			expect(inviteService.createBulk).not.toHaveBeenCalled();
			expect(output).toHaveProperty('results');
		}
	});

	it('keeps a claim on createBulk, with the placeholder it hands over', async () => {
		const { handler, inviteService, inviteBatchService } = build();
		const body = { ...TODAYS_BODIES[0], reportPerAddress: true };

		await handler.execute(new InviteBulkCreateCommand(body as any, 'en' as any, 'employee-placeholder'));

		expect(inviteService.createBulk).toHaveBeenCalledWith(body, 'en', 'employee-placeholder');
		expect(inviteBatchService.send).not.toHaveBeenCalled();
	});
});

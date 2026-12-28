import '../../../core/entities/internal';

import { ForbiddenException } from '@nestjs/common';
import { LanguagesEnum, PermissionsEnum } from '@gauzy/contracts';
import { RequestContext } from '../../../core/context';
import { Invite } from '../../../core/entities/internal';
import { relationGraphOf } from '../../../core/testing/relation-graph';
import { assertSensitiveRelationsAllowed } from '../../../core/util/sensitive-relations.helper';
import { InviteAcceptCandidateCommand } from '../invite.accept-candidate.command';
import { InviteAcceptCandidateHandler } from './invite.accept-candidate.handler';

/**
 * A candidate accepts an invitation before they have an account, so the handler reads the invitation in a request
 * with no signed-in user, and every relation it names must be one such a request may load.
 */
describe('InviteAcceptCandidateHandler', () => {
	const DEPARTMENTS = [{ id: 'department-1' }, { id: 'department-2' }];
	const ORGANIZATION = { id: 'organization-1', tenantId: 'tenant-1', invitesAllowed: true };

	let inviteService: Record<string, jest.Mock>;
	let candidates: { create: jest.Mock; save: jest.Mock };
	let handler: InviteAcceptCandidateHandler;

	beforeEach(() => {
		jest.spyOn(RequestContext, 'currentRequestContext').mockReturnValue({} as any);
		jest.spyOn(RequestContext, 'currentUser').mockReturnValue(null);
		jest.spyOn(RequestContext, 'hasPermission').mockReturnValue(false);

		inviteService = {
			// The check `CrudService.findOneByIdString` runs on the relations before it reads.
			findOneByIdString: jest.fn(async (id: string, options: { relations?: unknown }) => {
				assertSensitiveRelationsAllowed(relationGraphOf(Invite), options?.relations);
				return {
					id,
					email: 'candidate@example.com',
					tenantId: 'tenant-1',
					organization: ORGANIZATION,
					departments: DEPARTMENTS
				};
			}),
			claimInvite: jest.fn().mockResolvedValue(true),
			releaseInvite: jest.fn(),
			update: jest.fn()
		};
		candidates = { create: jest.fn((row) => row), save: jest.fn() };
		const users = { findOneOrFail: jest.fn().mockRejectedValue(new Error('no account yet')) };
		const authService = { register: jest.fn().mockResolvedValue({ id: 'user-1' }) };

		handler = new InviteAcceptCandidateHandler(
			users as any,
			candidates as any,
			inviteService as any,
			authService as any
		);
	});

	afterEach(() => jest.restoreAllMocks());

	it('creates the candidate in the departments of the invitation, with no signed-in user', async () => {
		const input = { inviteId: 'invite-1', user: { email: 'candidate@example.com' }, password: 'invented' };

		const user = await handler.execute(new InviteAcceptCandidateCommand(input as any, LanguagesEnum.ENGLISH));

		expect(user).toEqual({ id: 'user-1' });
		expect(candidates.save).toHaveBeenCalledTimes(1);
		expect(candidates.create).toHaveBeenCalledWith(
			expect.objectContaining({ tenantId: 'tenant-1', organizationDepartments: DEPARTMENTS })
		);
		expect(inviteService.update).toHaveBeenCalledWith('invite-1', { userId: 'user-1' });
	});

	it('refuses the candidates of a department to a member who may not read candidates', () => {
		const relations = { departments: { candidates: true } };

		expect(() => assertSensitiveRelationsAllowed(relationGraphOf(Invite), relations)).toThrow(ForbiddenException);
		expect(() => assertSensitiveRelationsAllowed(relationGraphOf(Invite), relations)).toThrow(
			new RegExp(PermissionsEnum.ORG_CANDIDATES_VIEW)
		);
	});
});

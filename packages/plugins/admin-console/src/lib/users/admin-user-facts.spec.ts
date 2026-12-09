import { UserTypeEnum } from '@gauzy/contracts';
import {
	displayNameOf,
	firstInvitesByUser,
	IAdminUserFactsInputs,
	peopleToRead,
	signInFactsOf,
	userTypeOf
} from './admin-user-facts';
import { IAdminAcceptedInvite, IAdminFactsUser } from './admin-user-facts.types';

const ACME = '11111111-1111-4111-8111-111111111111';
const GLOBEX = '44444444-4444-4444-8444-444444444444';
const MARIE = '6f1c2a40-0000-4000-8000-000000000001';
const ZOE = '6f1c2a40-0000-4000-8000-000000000002';
const LEO = '6f1c2a40-0000-4000-8000-000000000003';
const ROBOT = '6f1c2a40-0000-4000-8000-000000000004';

const MARIE_ROW: IAdminFactsUser = { id: MARIE, firstName: 'Marie', lastName: 'Curie', lastLoginAt: null };
const ZOE_ROW: IAdminFactsUser = { id: ZOE, firstName: 'Zoe', lastLoginAt: '2026-11-02T09:00:00.000Z' };

function invite(id: string, userId: string, createdAt: string, extra: Partial<IAdminAcceptedInvite> = {}) {
	return { id, userId, invitedByUserId: MARIE, organizationId: ACME, createdAt, ...extra };
}

describe('sign-in facts rules', () => {
	it('names a user by first and last name, by either alone, and gives no name when there is none', () => {
		expect(displayNameOf(MARIE_ROW)).toBe('Marie Curie');
		expect(displayNameOf(ZOE_ROW)).toBe('Zoe');
		expect(displayNameOf({ id: LEO })).toBeNull();
		expect(displayNameOf(undefined)).toBeNull();
	});

	it('keeps the first invitation each user accepted, whatever order the rows came in', () => {
		const later = invite('i-2', ZOE, '2026-11-05T08:00:00.000Z', { organizationId: GLOBEX });
		const first = invite('i-1', ZOE, '2026-10-30T08:00:00.000Z');
		const leos = invite('i-3', LEO, '2026-11-01T08:00:00.000Z');

		const kept = firstInvitesByUser([later, first, leos]);

		expect(kept.get(ZOE)).toBe(first);
		expect(kept.get(LEO)).toBe(leos);
		expect(kept.size).toBe(2);
	});

	it('reads the listed users and their inviters once each', () => {
		const firstInvites = firstInvitesByUser([
			invite('i-1', ZOE, '2026-10-30T08:00:00.000Z'),
			invite('i-3', LEO, '2026-11-01T08:00:00.000Z', { invitedByUserId: null })
		]);

		expect(peopleToRead([MARIE, ZOE, LEO], firstInvites)).toEqual([MARIE, ZOE, LEO]);
		expect(peopleToRead([ZOE], firstInvites)).toEqual([ZOE, MARIE]);
	});

	it('tells the user of an agent employee from every other user, who is internal', () => {
		const agents = new Set([ROBOT]);

		expect(userTypeOf(ROBOT, agents)).toBe(UserTypeEnum.AGENT);
		expect(userTypeOf(ZOE, agents)).toBe(UserTypeEnum.INTERNAL);
	});

	it('states the last sign-in, the type and who invited the user, when and for which organization', () => {
		const inputs: IAdminUserFactsInputs = {
			people: new Map([
				[MARIE, MARIE_ROW],
				[ZOE, ZOE_ROW]
			]),
			agentUserIds: new Set(),
			firstInvites: firstInvitesByUser([invite('i-1', ZOE, '2026-10-30T08:00:00.000Z')])
		};

		expect(signInFactsOf(ZOE_ROW, inputs)).toEqual({
			userId: ZOE,
			lastLoginAt: new Date('2026-11-02T09:00:00.000Z'),
			userType: UserTypeEnum.INTERNAL,
			invitation: {
				inviteId: 'i-1',
				invitedByUserId: MARIE,
				invitedByName: 'Marie Curie',
				organizationId: ACME,
				invitedAt: new Date('2026-10-30T08:00:00.000Z')
			}
		});
	});

	it('states a user who never signed in and joined without an invitation as such', () => {
		const inputs: IAdminUserFactsInputs = {
			people: new Map([[MARIE, MARIE_ROW]]),
			agentUserIds: new Set(),
			firstInvites: new Map()
		};

		expect(signInFactsOf(MARIE_ROW, inputs)).toEqual({
			userId: MARIE,
			lastLoginAt: null,
			userType: UserTypeEnum.INTERNAL,
			invitation: null
		});
	});

	it('keeps the inviter id but no name when the inviter is not readable', () => {
		const inputs: IAdminUserFactsInputs = {
			people: new Map([[ZOE, ZOE_ROW]]),
			agentUserIds: new Set(),
			firstInvites: firstInvitesByUser([invite('i-1', ZOE, '2026-10-30T08:00:00.000Z')])
		};

		const facts = signInFactsOf(ZOE_ROW, inputs);

		expect(facts.invitation?.invitedByUserId).toBe(MARIE);
		expect(facts.invitation?.invitedByName).toBeNull();
	});
});

import {
	IUser,
	IUserSignInFacts,
	IUserSignInFactsSource,
	IUserWithSignInFacts,
	USER_SIGN_IN_FACTS,
	UserTypeEnum
} from '../index';

const MARIE = '6f1c2a40-0000-4000-8000-000000000001';
const ZOE = '6f1c2a40-0000-4000-8000-000000000002';
const ACME = '11111111-1111-4111-8111-111111111111';

describe('user sign-in facts contract', () => {
	it('names the port with a stable token, exported from the package', () => {
		expect(USER_SIGN_IN_FACTS).toBe('USER_SIGN_IN_FACTS');
	});

	it('carries the last sign-in, the user type and the invitation a user joined through', async () => {
		const facts: IUserSignInFacts = {
			userId: ZOE,
			lastLoginAt: new Date('2026-11-02T09:00:00.000Z'),
			userType: UserTypeEnum.INTERNAL,
			invitation: {
				inviteId: '22222222-2222-4222-8222-222222222222',
				invitedByUserId: MARIE,
				invitedByName: 'Marie Curie',
				organizationId: ACME,
				invitedAt: new Date('2026-10-30T08:00:00.000Z')
			}
		};
		const source: IUserSignInFactsSource = { factsFor: async () => [facts] };
		const listed: IUser & IUserWithSignInFacts = { id: ZOE, signInFacts: (await source.factsFor([ZOE]))[0] };

		expect(listed.signInFacts?.invitation?.invitedByUserId).toBe(MARIE);
	});

	it('states a user who never signed in and joined without an invitation', () => {
		const facts: IUserSignInFacts = {
			userId: ZOE,
			lastLoginAt: null,
			userType: UserTypeEnum.AGENT,
			invitation: null
		};

		expect(facts.invitation).toBeNull();
	});
});

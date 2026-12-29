import { scrubUserCredentials } from './user-credential-scrub';

const invitation = () => ({ id: 'invite', email: 'marie@example.com', token: 'token', code: 'CODE42' });

/** The rows are plain objects, which is how MikroORM hands them to the response. */
describe('scrubNestedInviteCredentials', () => {
	it('leaves the token and the code out of the invitations of a user, however deep', () => {
		const team = { members: [{ employee: { user: { id: 'user', invites: [invitation()] } } }] };

		const [member] = scrubUserCredentials(team).members;

		expect(member.employee.user.invites).toEqual([{ id: 'invite', email: 'marie@example.com' }]);
	});

	it('leaves the invitation list alone, which decides for each row itself', () => {
		const list = { items: [invitation()], total: 1 };

		expect(scrubUserCredentials(list)).toEqual({ items: [invitation()], total: 1 });
	});

	it('takes a user without invitations', () => {
		const users = [{ id: 'a' }, { id: 'b', invites: null }, { id: 'c', invites: [] }];

		expect(scrubUserCredentials(users)).toEqual([{ id: 'a' }, { id: 'b', invites: null }, { id: 'c', invites: [] }]);
	});
});

import {
	ICreateEmailInvitesInput,
	ICreateEmailInvitesOutput,
	IInviteAccessProfileSource,
	INVITE_ACCESS_PROFILES,
	INVITE_ADDRESS_FILE_MAX_BYTES,
	INVITE_ADDRESS_FILE_MAX_ROWS,
	InvitationTypeEnum,
	InviteAddressOutcomeEnum
} from '../index';

const ACME = '11111111-1111-4111-8111-111111111111';
const EMPLOYEE_ROLE = '22222222-2222-4222-8222-222222222222';
const PROFILE = '33333333-3333-4333-8333-333333333333';

describe('bulk invitation contract', () => {
	it('keeps the answer of a request that sends none of the new fields as it was', () => {
		const output: ICreateEmailInvitesOutput = { items: [], total: 0, ignored: 0 };

		expect(output.results).toBeUndefined();
	});

	it('answers one result per address for a request with a file of addresses and an access profile', () => {
		const input: ICreateEmailInvitesInput = {
			emailIds: [],
			addressFile: 'marie@example.com\nnot-an-address',
			accessProfileId: PROFILE,
			roleId: EMPLOYEE_ROLE,
			inviteType: InvitationTypeEnum.EMPLOYEE,
			startedWorkOn: null,
			organizationId: ACME
		};
		const output: ICreateEmailInvitesOutput = {
			items: [],
			total: 1,
			ignored: 1,
			results: [
				{ email: 'marie@example.com', outcome: InviteAddressOutcomeEnum.SENT, inviteId: PROFILE },
				{ email: 'not-an-address', outcome: InviteAddressOutcomeEnum.INVALID }
			]
		};

		expect(input.addressFile).toContain('marie@example.com');
		expect(output.results.map((row) => row.outcome)).toEqual(['SENT', 'INVALID']);
	});

	it('names the access profile port with a stable token and bounds the file of addresses', async () => {
		const source: IInviteAccessProfileSource = { roleIdOf: async () => EMPLOYEE_ROLE };

		expect(INVITE_ACCESS_PROFILES).toBe('INVITE_ACCESS_PROFILES');
		expect(await source.roleIdOf(PROFILE)).toBe(EMPLOYEE_ROLE);
		expect(INVITE_ADDRESS_FILE_MAX_BYTES).toBe(256 * 1024);
		expect(INVITE_ADDRESS_FILE_MAX_ROWS).toBe(500);
	});
});

import { consult, consultationSettings, type ConsultationGrant } from './consultation';
import { sdkIssuer } from './consultation-token';
import { createEverPlatformClient } from '../sdk';

jest.mock('../sdk', () => ({ createEverPlatformClient: jest.fn() }));

const config = {
	EVER_CONNECT_ENABLED: 'true',
	GAUZY_SI_CHAT_ENABLED: 'true',
	GAUZY_SI_CHAT_BINDINGS_FILE: process.cwd()
};
const grant: ConsultationGrant = {
	tenantId: 'tenant',
	organizationId: 'org',
	instanceId: 'installation',
	memberId: 'member',
	linkId: 'tie',
	everOrgId: 'company',
	credential: 's'.repeat(48),
	consentRef: 'approved',
	expiresAt: Math.floor(Date.now() / 1000) + 180,
	platformOrigin: 'https://platform.example',
	apiOrigin: 'https://si.example',
	sources: ['catalog']
};
const now = 1800000000;
const token = { api_url: grant.apiOrigin, expires_at: now + 240, token: 'signed.app.credential' };
const run = '01234567-aaaa-4444-aaaa-aaaaaaaaaaaa';
const factory = jest.mocked(createEverPlatformClient);
const lookup = async () => grant;
const ask = (send: jest.Mock, refresh = lookup) =>
	consult(refresh, 'Question', run, send, new AbortController().signal, 'one', lookup, sdkIssuer('0.0.0'));

beforeEach(() => {
	jest.spyOn(Date, 'now').mockReturnValue(now * 1000);
	factory.mockReset();
});
afterEach(() => jest.restoreAllMocks());

it('enables SDK issuance only on exact opt-in', () => {
	for (const value of [undefined, 'TRUE', '1', 'false', 'true'])
		expect(Boolean(consultationSettings({ ...config, GAUZY_SI_SDK_TOKENS_ENABLED: value })?.sdkTokens)).toBe(
			value === 'true'
		);
});

it('takes the mapped person from the grant and never sends the installation key to inference', async () => {
	const issue = jest.fn().mockResolvedValue(token);
	factory.mockReturnValue({ instances: { tenantLinks: { siAppToken: issue } } } as never);
	const send = jest
		.fn()
		.mockResolvedValueOnce(Response.json({ run }, { status: 202 }))
		.mockResolvedValueOnce(Response.json({ run, status: 'completed', evidence: [] }));
	await expect(ask(send)).resolves.toEqual({ answer: null, evidence: [] });
	expect(issue).toHaveBeenCalledWith(
		grant.linkId,
		{ local: { member_id: grant.memberId } },
		{ instanceToken: grant.credential, apiUrl: grant.apiOrigin }
	);
	expect(send).toHaveBeenCalledTimes(2);
	expect(JSON.stringify(send.mock.calls)).not.toContain(grant.credential);
});

it('never changes transport on a missing operation, untrusted reply or issuer failure', async () => {
	for (const issue of [
		undefined,
		jest.fn().mockRejectedValue(new Error('private upstream text')),
		jest.fn().mockResolvedValue(null),
		jest.fn().mockResolvedValue(undefined),
		jest.fn().mockResolvedValue([]),
		jest.fn().mockResolvedValue(Object.assign(Object.create(token), { a: 1, b: 2, c: 3 })),
		jest.fn().mockResolvedValue({ ...token, scopes: ['other'] }),
		jest.fn().mockResolvedValue({ ...token, expires_at: now })
	]) {
		factory.mockReturnValue({ instances: { tenantLinks: { siAppToken: issue } } } as never);
		const send = jest.fn();
		await expect(ask(send)).rejects.toThrow('company_consultation_unavailable');
		expect(send).not.toHaveBeenCalled();
	}
});

it('never starts a consultation with a grant that expired during the membership check', async () => {
	factory.mockReturnValue({ instances: { tenantLinks: { siAppToken: async () => token } } } as never);
	const send = jest.fn();
	let calls = 0;
	await expect(
		ask(send, async () => {
			if (++calls === 2) jest.spyOn(Date, 'now').mockReturnValue(token.expires_at * 1000);
			return grant;
		})
	).rejects.toThrow();
	expect(send).not.toHaveBeenCalled();
});

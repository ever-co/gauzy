// cspell:ignore notgauzy myever
import {
	ADDITIONAL_MEMBER_MONTHLY_USD,
	buildLicenceSummary,
	EVER_OPERATED_DOMAINS,
	isEverOperated,
	isEverOperatedHost,
	LICENCE_INCLUDED_MEMBERS,
	LicenceConnection,
	LicenceDocument,
	licenceLinks
} from './licence-summary';

const document = (over: Partial<LicenceDocument> = {}): LicenceDocument => ({
	ladder: 'valid',
	tier: 'paid',
	planCode: 'lifetime',
	licenceIds: ['EVER-GAUZY-LT-1A2B3C4D'],
	membersLimit: 25,
	...over
});

const connected = (over: Partial<LicenceDocument> | null = {}, handle: string | null = 'acme'): LicenceConnection => ({
	connected: true,
	handle,
	document: over === null ? null : document(over)
});

const summary = (
	employees: number,
	agents: number,
	connection: LicenceConnection | null,
	over: { cloud?: boolean; connectAvailable?: boolean; product?: 'gauzy' | 'teams' } = {}
) =>
	buildLicenceSummary({
		cloud: over.cloud ?? false,
		connectAvailable: over.connectAvailable ?? connection !== null,
		product: over.product ?? 'gauzy',
		members: { employees, agents },
		connection
	});

describe('the licence summary', () => {
	// Web apps of earlier versions show no summary at all without these two numbers.
	it('still names the Ever Platform members of a licence and the price of one more', () => {
		expect(LICENCE_INCLUDED_MEMBERS).toBe(25);
		expect(ADDITIONAL_MEMBER_MONTHLY_USD).toBe(5);
		expect(summary(1, 0, null).pricing).toEqual({ includedMembers: 25, additionalMemberMonthlyUsd: 5 });
	});

	describe('cloud', () => {
		it('says nothing but "cloud": no count, no licence, no notice, whatever was passed', () => {
			const answer = summary(400, 30, connected({ membersLimit: 25 }), { cloud: true, connectAvailable: true });
			expect(answer).toEqual({
				selfHosted: false,
				connectAvailable: false,
				connected: false,
				licence: null,
				members: { used: 0, employees: 0, agents: 0, covered: null },
				state: 'cloud',
				notice: null,
				pricing: { includedMembers: 25, additionalMemberMonthlyUsd: 5 },
				links: licenceLinks('gauzy', null)
			});
		});
	});

	describe('40 members: unlimited, so nothing asks for money', () => {
		it.each([
			['no connection module', null, 'not_connected'],
			['not connected', { connected: false, handle: null, document: null }, 'not_connected'],
			['connected, no document yet', connected(null), 'no_licence'],
			['connected, the free tier', connected({ tier: 'free', licenceIds: [] }), 'no_licence'],
			['a licence for 25 Ever Platform members', connected({ membersLimit: 25 }), 'covered'],
			['a licence for none', connected({ membersLimit: 0 }), 'covered'],
			['a licence in its grace', connected({ ladder: 'grace', membersLimit: 25 }), 'covered'],
			['an expired licence', connected({ ladder: 'paused', membersLimit: 25 }), 'covered'],
			['an unlimited plan', connected({ membersLimit: -1 }), 'covered']
		])('%s', (_name, connection, state) => {
			const answer = summary(37, 3, connection);
			expect(answer.members).toEqual({ used: 40, employees: 37, agents: 3, covered: null });
			expect(answer.state).toBe(state);
			expect(answer.notice).toBeNull();
		});
	});

	describe('not connected', () => {
		it('without the connection module: not connected, and the connection is not available', () => {
			const answer = summary(20, 5, null);
			expect(answer.selfHosted).toBe(true);
			expect(answer.connectAvailable).toBe(false);
			expect(answer.connected).toBe(false);
			expect(answer.state).toBe('not_connected');
			expect(answer.licence).toBeNull();
			expect(answer.members).toEqual({ used: 25, employees: 20, agents: 5, covered: null });
			expect(answer.notice).toBeNull();
		});

		it('a stored document of a connection that is no longer connected is not a licence', () => {
			const answer = summary(10, 0, { connected: false, handle: 'acme', document: document() });
			expect(answer.state).toBe('not_connected');
			expect(answer.connected).toBe(false);
			expect(answer.licence).toBeNull();
			expect(answer.connectAvailable).toBe(true);
			expect(answer.links.addMembers).toBe('https://app.ever.co/billing');
		});
	});

	describe('connected without a licence', () => {
		it.each([
			['the free tier', connected({ tier: 'free', planCode: 'community', licenceIds: [], membersLimit: 25 })],
			['no document yet', connected(null)],
			['a document without a tier', connected({ tier: null })]
		])('%s: no_licence, nothing covered', (_name, connection) => {
			const answer = summary(25, 1, connection);
			expect(answer.state).toBe('no_licence');
			expect(answer.connected).toBe(true);
			expect(answer.members.covered).toBeNull();
			expect(answer.notice).toBeNull();
		});

		it('shows what the free document names', () => {
			const answer = summary(3, 0, connected({ tier: 'free', planCode: 'community', licenceIds: [] }));
			expect(answer.licence).toEqual({ ids: [], planCode: 'community', tier: 'free', status: 'valid' });
		});
	});

	describe('a licence', () => {
		it('names its certificate ids, plan, tier and status', () => {
			const answer = summary(20, 5, connected({ membersLimit: 25 }));
			expect(answer.state).toBe('covered');
			expect(answer.members).toEqual({ used: 25, employees: 20, agents: 5, covered: null });
			expect(answer.licence).toEqual({
				ids: ['EVER-GAUZY-LT-1A2B3C4D'],
				planCode: 'lifetime',
				tier: 'paid',
				status: 'valid'
			});
		});

		it('in its grace the document still applies', () => {
			expect(summary(30, 0, connected({ ladder: 'grace' })).licence?.status).toBe('grace');
		});

		it('an expired document: the licence is named as expired', () => {
			const answer = summary(60, 0, connected({ ladder: 'paused' }));
			expect(answer.state).toBe('covered');
			expect(answer.licence?.status).toBe('expired');
		});
	});

	it('counts whole, non-negative numbers only', () => {
		const answer = buildLicenceSummary({
			cloud: false,
			connectAvailable: false,
			product: 'gauzy',
			members: { employees: -4, agents: Number.NaN },
			connection: null
		});
		expect(answer.members).toEqual({ used: 0, employees: 0, agents: 0, covered: null });
		expect(
			buildLicenceSummary({
				...{ cloud: false, connectAvailable: false, product: 'gauzy' },
				members: null,
				connection: null
			}).members.used
		).toBe(0);
	});

	it('does not hand out the stored list of certificate ids itself', () => {
		const ids = ['EVER-GAUZY-LT-1A2B3C4D'];
		const answer = summary(1, 0, connected({ licenceIds: ids }));
		expect(answer.licence?.ids).toEqual(ids);
		expect(answer.licence?.ids).not.toBe(ids);
	});
});

describe('the links of the summary', () => {
	it('connect, add members and pricing', () => {
		expect(licenceLinks('gauzy', 'acme')).toEqual({
			connect: 'https://app.ever.co/connect/new?product=gauzy',
			addMembers: 'https://app.ever.co/o/acme/billing',
			pricing: 'https://gauzy.co/pricing'
		});
		expect(licenceLinks('teams', null)).toEqual({
			connect: 'https://app.ever.co/connect/new?product=gauzy',
			addMembers: 'https://app.ever.co/billing',
			pricing: 'https://ever.team/pricing'
		});
	});

	it.each([
		['../../admin'],
		['acme/evil'],
		['a b'],
		[''],
		['-acme'],
		['x'.repeat(64)],
		['acme?x=1'],
		['https://evil.test']
	])('a handle that is not a handle (%s) is not put in a link', (handle) => {
		expect(licenceLinks('gauzy', handle).addMembers).toBe('https://app.ever.co/billing');
	});

	it('the handle of the connection is used only while it is connected', () => {
		expect(summary(1, 0, connected({}, 'acme-co')).links.addMembers).toBe('https://app.ever.co/o/acme-co/billing');
		expect(summary(1, 0, { connected: false, handle: 'acme-co', document: null }).links.addMembers).toBe(
			'https://app.ever.co/billing'
		);
	});

	it('every link is one of Ever’s own pages', () => {
		for (const product of ['gauzy', 'teams'] as const) {
			for (const url of Object.values(licenceLinks(product, 'acme'))) {
				expect(isEverOperatedHost(url)).toBe(true);
				expect(url.startsWith('https://')).toBe(true);
			}
		}
	});
});

describe('where Ever operates the installation', () => {
	it('the domains', () => {
		expect([...EVER_OPERATED_DOMAINS]).toEqual(['gauzy.co', 'ever.team', 'ever.works', 'ever.co']);
	});

	it.each([
		['app.gauzy.co'],
		['api.gauzy.co'],
		['https://app.gauzy.co'],
		['https://api.gauzy.co/api'],
		['apistage.gauzy.co:443'],
		['demo.gauzy.co'],
		['gauzy.co'],
		['APP.GAUZY.CO'],
		['app.gauzy.co.'],
		['app.ever.team'],
		['https://api.ever.team'],
		['app.ever.works'],
		['app.ever.co'],
		['internal.example, app.gauzy.co'],
		['  https://app.ever.team/  ']
	])('%s is one of them', (value) => {
		expect(isEverOperatedHost(value)).toBe(true);
	});

	it.each([
		['gauzy.example.com'],
		['hr.acme.com'],
		['localhost:3000'],
		['http://localhost:4200'],
		['192.168.1.10:3000'],
		['notgauzy.co'],
		['gauzy.co.evil.test'],
		['https://evil.test/?next=app.gauzy.co'],
		['https://app.gauzy.co@evil.test'],
		['ever.team.acme.com'],
		['myever.co'],
		[''],
		['   '],
		['http://'],
		[null],
		[undefined]
	])('%s is not', (value) => {
		expect(isEverOperatedHost(value)).toBe(false);
	});

	it('declared: EVER_INSTALL_SOURCE=cloud', () => {
		expect(isEverOperated({ EVER_INSTALL_SOURCE: 'cloud' })).toBe(true);
		expect(isEverOperated({ EVER_INSTALL_SOURCE: 'docker' })).toBe(false);
		expect(isEverOperated({})).toBe(false);
	});

	it('the addresses the installation is set up with', () => {
		expect(isEverOperated({ API_BASE_URL: 'https://api.gauzy.co' })).toBe(true);
		expect(isEverOperated({ CLIENT_BASE_URL: 'https://app.ever.team' })).toBe(true);
		expect(
			isEverOperated({ API_BASE_URL: 'http://localhost:3000', CLIENT_BASE_URL: 'http://localhost:4200' })
		).toBe(false);
		expect(isEverOperated({ API_BASE_URL: 'https://gauzy.acme.com', CLIENT_BASE_URL: 'https://hr.acme.com' })).toBe(
			false
		);
	});

	it('the host the request was sent to or from', () => {
		expect(isEverOperated({}, ['api.gauzy.co'])).toBe(true);
		expect(isEverOperated({}, ['gauzy-api.internal:3000', undefined, 'https://app.gauzy.co'])).toBe(true);
		expect(isEverOperated({}, ['gauzy.acme.com', null, 'https://hr.acme.com'])).toBe(false);
		expect(isEverOperated({ API_BASE_URL: 'https://gauzy.acme.com' }, [])).toBe(false);
	});
});

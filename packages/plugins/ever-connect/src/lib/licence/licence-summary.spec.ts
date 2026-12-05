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
	it('names the numbers once: a licence includes 25 members, each additional one is $5 a month', () => {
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

	describe('not connected', () => {
		it('without the connection module: not connected, the connection is not available, no notice at 25', () => {
			const answer = summary(20, 5, null);
			expect(answer.selfHosted).toBe(true);
			expect(answer.connectAvailable).toBe(false);
			expect(answer.connected).toBe(false);
			expect(answer.state).toBe('not_connected');
			expect(answer.licence).toBeNull();
			expect(answer.members).toEqual({ used: 25, employees: 20, agents: 5, covered: null });
			expect(answer.notice).toBeNull();
		});

		it('above 25 members: the "no licence" suggestion, with the gap', () => {
			const answer = summary(28, 3, null);
			expect(answer.state).toBe('not_connected');
			expect(answer.notice).toEqual({ kind: 'no_licence', members: 31, covered: 25, extra: 6 });
			// What a licence would cover is not "covered": nothing says the installation is over a licence.
			expect(answer.members.covered).toBeNull();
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
			const at = summary(25, 0, connection);
			expect(at.state).toBe('no_licence');
			expect(at.connected).toBe(true);
			expect(at.members.covered).toBeNull();
			expect(at.notice).toBeNull();
			const above = summary(25, 1, connection);
			expect(above.state).toBe('no_licence');
			expect(above.notice).toEqual({ kind: 'no_licence', members: 26, covered: 25, extra: 1 });
		});

		it('shows what the free document names', () => {
			const answer = summary(3, 0, connected({ tier: 'free', planCode: 'community', licenceIds: [] }));
			expect(answer.licence).toEqual({ ids: [], planCode: 'community', tier: 'free', status: 'valid' });
		});
	});

	describe('a licence', () => {
		it('covered: at or under what the document covers, no notice', () => {
			const answer = summary(20, 5, connected({ membersLimit: 25 }));
			expect(answer.state).toBe('covered');
			expect(answer.members).toEqual({ used: 25, employees: 20, agents: 5, covered: 25 });
			expect(answer.licence).toEqual({
				ids: ['EVER-GAUZY-LT-1A2B3C4D'],
				planCode: 'lifetime',
				tier: 'paid',
				status: 'valid'
			});
			expect(answer.notice).toBeNull();
		});

		it('over: more members than the document covers, "add members" with the gap', () => {
			const answer = summary(24, 3, connected({ membersLimit: 25 }));
			expect(answer.state).toBe('over');
			expect(answer.notice).toEqual({ kind: 'over_licence', members: 27, covered: 25, extra: 2 });
		});

		it('agents count as members', () => {
			expect(summary(25, 0, connected({ membersLimit: 25 })).state).toBe('covered');
			expect(summary(25, 1, connected({ membersLimit: 25 })).state).toBe('over');
		});

		it('the document decides the number, not the constant', () => {
			expect(summary(100, 0, connected({ planCode: 'small_business', membersLimit: 100 })).state).toBe('covered');
			expect(summary(101, 0, connected({ planCode: 'small_business', membersLimit: 100 })).notice).toEqual({
				kind: 'over_licence',
				members: 101,
				covered: 100,
				extra: 1
			});
			expect(summary(40, 0, connected({ membersLimit: 45 })).state).toBe('covered');
		});

		it.each([
			['unlimited (-1)', -1],
			['no members limit', null],
			['a limit that is not a whole number', 25.5],
			['a limit that is not a number', Number.NaN]
		])('%s: covered is unknown and it never reads "over"', (_name, membersLimit) => {
			const answer = summary(5000, 200, connected({ planCode: 'enterprise', membersLimit }));
			expect(answer.state).toBe('covered');
			expect(answer.members.covered).toBeNull();
			expect(answer.notice).toBeNull();
		});

		it('in its grace the document still applies', () => {
			const answer = summary(30, 0, connected({ ladder: 'grace', membersLimit: 25 }));
			expect(answer.state).toBe('over');
			expect(answer.licence?.status).toBe('grace');
		});

		it('an expired document: the licence is named as expired, nothing is covered and nothing is suggested', () => {
			const answer = summary(60, 0, connected({ ladder: 'paused', membersLimit: 25 }));
			expect(answer.state).toBe('covered');
			expect(answer.members.covered).toBeNull();
			expect(answer.licence?.status).toBe('expired');
			expect(answer.notice).toBeNull();
		});

		it('zero covered members is a number, not "unknown"', () => {
			const answer = summary(1, 0, connected({ membersLimit: 0 }));
			expect(answer.members.covered).toBe(0);
			expect(answer.state).toBe('over');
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

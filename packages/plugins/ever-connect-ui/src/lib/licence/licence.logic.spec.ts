// cspell:ignore Showable licen notgauzy
// A namespace import: this project's spec build has no `esModuleInterop`.
import * as en from '../../i18n/en.json';
import {
	answerConnectCard,
	CONNECT_BENEFITS,
	CONNECT_CARD_STORAGE_KEY,
	connectCardAnswered,
	connectionLine,
	DEFAULT_LICENCE_LINKS,
	isEverCloudClient,
	isEverOperatedHost,
	isLicenceAudience,
	isShowable,
	KeyValueStore,
	licenceActions,
	licenceLinks,
	LicenceSummary,
	membersLine,
	roleNameOf,
	safeLink
} from './licence.logic';

const NOW = Date.UTC(2026, 11, 5, 12);

function memoryStorage(): KeyValueStore & { data: Map<string, string> } {
	const data = new Map<string, string>();
	return { data, getItem: (key) => data.get(key) ?? null, setItem: (key, value) => void data.set(key, value) };
}

function summary(overrides: Partial<LicenceSummary> = {}): LicenceSummary {
	return {
		selfHosted: true,
		connectAvailable: true,
		connected: false,
		licence: null,
		members: { used: 12, employees: 10, agents: 2, covered: null },
		state: 'not_connected',
		pricing: { includedMembers: 25, additionalMemberMonthlyUsd: 5 },
		links: {
			connect: 'https://app.ever.co/connect/new?product=gauzy',
			addMembers: 'https://app.ever.co/o/acme/billing',
			pricing: 'https://gauzy.co/pricing'
		},
		...overrides
	};
}

/** A value of the English catalogue by its key (`EVER_CONNECT.A.B` is `A.B` in the file). */
function english(key: string): unknown {
	return key
		.replace(/^EVER_CONNECT\./, '')
		.split('.')
		.reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], en);
}

describe('licence suggestions: where they are never shown (Ever-operated installations)', () => {
	it.each([
		'app.gauzy.co',
		'api.gauzy.co:443',
		'https://app.gauzy.co/#/pages/dashboard',
		'demo.gauzy.co',
		'gauzy.co',
		'app.ever.team',
		'https://api.ever.team',
		'app.ever.works',
		'demo.ever.co',
		'APP.GAUZY.CO',
		'app.gauzy.co.'
	])("%s is one of Ever's own hosts", (host) => {
		expect(isEverOperatedHost(host)).toBe(true);
	});

	it.each([
		'gauzy.example.com',
		'gauzy.co.example.com',
		'notgauzy.co',
		'my-ever.team.internal',
		'localhost:4200',
		'192.168.1.20:3000',
		'https://erp.acme.example/api',
		'',
		null,
		undefined,
		'::::'
	])('%s is not', (host) => {
		expect(isEverOperatedHost(host)).toBe(false);
	});

	it('the page, the API it talks to, the configured web address or billing being on: any one is enough', () => {
		const selfHosted = {
			pageHost: 'erp.acme.example',
			apiBaseUrl: 'https://erp.acme.example/api',
			clientBaseUrl: 'https://erp.acme.example',
			billingEnabled: false
		};
		expect(isEverCloudClient(selfHosted)).toBe(false);
		expect(isEverCloudClient({ ...selfHosted, pageHost: 'app.gauzy.co' })).toBe(true);
		expect(isEverCloudClient({ ...selfHosted, apiBaseUrl: 'https://api.gauzy.co' })).toBe(true);
		expect(isEverCloudClient({ ...selfHosted, clientBaseUrl: 'https://app.ever.team' })).toBe(true);
		expect(isEverCloudClient({ ...selfHosted, billingEnabled: true })).toBe(true);
		expect(isEverCloudClient({})).toBe(false);
	});

	it('an answer that says "cloud" (or is not a self-hosted summary) is never shown', () => {
		expect(isShowable(summary())).toBe(true);
		expect(isShowable(summary({ state: 'cloud', selfHosted: false }))).toBe(false);
		expect(isShowable(summary({ selfHosted: false }))).toBe(false);
		expect(isShowable(summary({ state: 'cloud' }))).toBe(false);
		expect(isShowable(null)).toBe(false);
		expect(isShowable(undefined)).toBe(false);
		expect(isShowable({} as LicenceSummary)).toBe(false);
	});
});

describe('licence suggestions: who they are for', () => {
	it.each(['SUPER_ADMIN', 'ADMIN'])('%s: yes', (role) => {
		expect(isLicenceAudience(role)).toBe(true);
	});

	it.each(['EMPLOYEE', 'MANAGER', 'VIEWER', 'CANDIDATE', 'DATA_ENTRY', 'admin', '', null, undefined])(
		'%s: never',
		(role) => {
			expect(isLicenceAudience(role)).toBe(false);
		}
	);

	it('reads the role of a person whether the record carries the role or only its name', () => {
		expect(roleNameOf({ role: { name: 'ADMIN' } })).toBe('ADMIN');
		expect(roleNameOf({ role: 'SUPER_ADMIN' })).toBe('SUPER_ADMIN');
		for (const user of [null, undefined, {}, { role: null }, { role: {} }, { role: { name: 7 } }, { role: 7 }]) {
			expect(roleNameOf(user)).toBeNull();
		}
	});
});

describe('licence suggestions: links', () => {
	it("keeps an https link to one of Ever's pages, replaces anything else", () => {
		expect(safeLink('https://app.ever.co/o/acme/billing', 'https://app.ever.co/billing')).toBe(
			'https://app.ever.co/o/acme/billing'
		);
		for (const bad of [
			'http://app.ever.co/billing',
			'https://app.ever.co.example.com/billing',
			'https://example.com/?next=app.ever.co',
			'javascript:alert(1)',
			'//app.ever.co/billing',
			'',
			null,
			undefined
		]) {
			expect(safeLink(bad, 'https://app.ever.co/billing')).toBe('https://app.ever.co/billing');
		}
	});

	it('an answer with unusable links falls back to the known ones', () => {
		expect(
			licenceLinks({
				links: { connect: 'https://example.com', addMembers: '', pricing: 'http://gauzy.co/pricing' }
			})
		).toEqual(DEFAULT_LICENCE_LINKS);
		expect(licenceLinks(null)).toEqual(DEFAULT_LICENCE_LINKS);
		expect(
			licenceLinks(summary({ links: { ...summary().links, pricing: 'https://ever.team/pricing' } })).pricing
		).toBe('https://ever.team/pricing');
	});
});

describe('Licence section: what each state offers', () => {
	it('not connected: "Connect to Ever Platform" (filled) and "See licences"', () => {
		expect(licenceActions(summary())).toEqual([
			{
				id: 'connect',
				label: 'EVER_CONNECT.LICENCE.CONNECT',
				url: 'https://app.ever.co/connect/new?product=gauzy',
				primary: true
			},
			{
				id: 'see_licences',
				label: 'EVER_CONNECT.LICENCE.SEE_LICENCES',
				url: 'https://gauzy.co/pricing',
				primary: false
			}
		]);
	});

	it('connected without a licence: "See licences"', () => {
		expect(licenceActions(summary({ state: 'no_licence', connected: true })).map((a) => [a.id, a.primary])).toEqual(
			[['see_licences', true]]
		);
	});

	it.each([
		['covered', null],
		['covered', 25],
		// An API of an earlier version still compares the members with the licence.
		['over', 25]
	] as const)(
		'a licence (%s, covers %s) and 40 members: "Manage on Ever Platform", never filled',
		(state, covered) => {
			const members = { used: 40, employees: 37, agents: 3, covered };
			expect(licenceActions(summary({ state, connected: true, members }))).toEqual([
				{
					id: 'manage',
					label: 'EVER_CONNECT.LICENCE.MANAGE',
					url: 'https://app.ever.co/o/acme/billing',
					primary: false
				}
			]);
		}
	);

	it('cloud, or no answer: nothing', () => {
		expect(licenceActions(summary({ state: 'cloud', selfHosted: false }))).toEqual([]);
		expect(licenceActions(null)).toEqual([]);
	});

	it('"N members", and never what a licence covers', () => {
		expect(membersLine(summary({ members: { used: 40, employees: 37, agents: 3, covered: 25 } }))).toEqual({
			key: 'EVER_CONNECT.LICENCE.MEMBERS',
			params: { used: 40 }
		});
		expect(membersLine(summary())).toEqual({ key: 'EVER_CONNECT.LICENCE.MEMBERS', params: { used: 12 } });
		expect(membersLine(summary({ members: { used: 1, employees: 1, agents: 0, covered: null } })).key).toBe(
			'EVER_CONNECT.LICENCE.MEMBERS_ONE'
		);
	});

	it('the connection line', () => {
		expect(connectionLine(summary()).key).toBe('EVER_CONNECT.LICENCE.NOT_CONNECTED');
		expect(connectionLine(summary({ connected: true })).key).toBe('EVER_CONNECT.LICENCE.CONNECTED');
	});
});

describe('the optional "Connect to Ever Platform" card: shown once', () => {
	it.each(['connect', 'not_now'] as const)('"%s" is remembered', (choice) => {
		const storage = memoryStorage();
		expect(connectCardAnswered(storage)).toBe(false);
		answerConnectCard(storage, choice, NOW);
		expect(connectCardAnswered(storage)).toBe(true);
		expect(JSON.parse(storage.data.get(CONNECT_CARD_STORAGE_KEY) ?? '{}')).toEqual({ choice, at: NOW });
	});

	it('works without storage', () => {
		expect(connectCardAnswered(null)).toBe(false);
		expect(() => answerConnectCard(null, 'not_now', NOW)).not.toThrow();
	});

	it('lists the five benefits', () => {
		expect(CONNECT_BENEFITS.map((key) => english(key))).toEqual([
			'Work with other organizations',
			'A public profile and handle',
			'Free credits',
			'Sign in with Ever ID',
			'Licences and members in one place'
		]);
	});
});

describe('English strings', () => {
	it('every key the rules name is in the catalogue', () => {
		const keys = [
			...licenceActions(summary()).map((a) => a.label),
			...licenceActions(
				summary({ state: 'covered', members: { used: 40, employees: 40, agents: 0, covered: null } })
			).map((a) => a.label),
			membersLine(summary()).key,
			membersLine(summary({ members: { used: 1, employees: 1, agents: 0, covered: null } })).key,
			connectionLine(summary()).key,
			connectionLine(summary({ connected: true })).key,
			...CONNECT_BENEFITS,
			'EVER_CONNECT.LICENCE.TITLE',
			'EVER_CONNECT.LICENCE.CONNECTION',
			'EVER_CONNECT.LICENCE.LICENCE',
			'EVER_CONNECT.LICENCE.NONE',
			'EVER_CONNECT.LICENCE.NOT_KNOWN',
			'EVER_CONNECT.LICENCE.PLAN',
			'EVER_CONNECT.LICENCE.STATUS.grace',
			'EVER_CONNECT.LICENCE.STATUS.expired',
			'EVER_CONNECT.LICENCE.MEMBERS_LABEL',
			'EVER_CONNECT.LICENCE.COUNTED',
			'EVER_CONNECT.LICENCE.HINT_CONNECT',
			'EVER_CONNECT.LICENCE.OPTIONAL',
			'EVER_CONNECT.CONNECT_CARD.TITLE',
			'EVER_CONNECT.CONNECT_CARD.OPTIONAL',
			'EVER_CONNECT.CONNECT_CARD.LEAD',
			'EVER_CONNECT.CONNECT_CARD.CONNECT',
			'EVER_CONNECT.CONNECT_CARD.NOT_NOW',
			'EVER_CONNECT.CONNECT_CARD.OPENED'
		];
		for (const key of keys) {
			expect([key, typeof english(key)]).toEqual([key, 'string']);
		}
	});

	it('no text names a price or asks for more members', () => {
		const texts = JSON.stringify([
			(en as Record<string, unknown>)['LICENCE'],
			(en as Record<string, unknown>)['CONNECT_CARD']
		]);
		expect(en).not.toHaveProperty('MEMBERS_NOTICE');
		expect(texts).not.toMatch(/[$€]|per month|add (\S+ )?members|licence covers/i);
	});

	it('no text of the suggestions threatens, limits or asks for a key', () => {
		const texts = JSON.stringify([
			(en as Record<string, unknown>)['LICENCE'],
			(en as Record<string, unknown>)['CONNECT_CARD']
		]);
		expect(texts).not.toMatch(
			/must|required|blocked|disabled|limit(ed)? to|upgrade now|expire soon|licen[cs]e key|!/i
		);
	});
});

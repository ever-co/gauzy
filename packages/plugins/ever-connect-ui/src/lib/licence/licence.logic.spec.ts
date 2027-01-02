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
	dismissNotice,
	isEverCloudClient,
	isEverOperatedHost,
	isLicenceAudience,
	isShowable,
	KeyValueStore,
	licenceActions,
	licenceLinks,
	LicenceNotice,
	LicenceSummary,
	membersLine,
	NOTICE_DISMISSAL_DAYS,
	noticeAction,
	noticeStorageKey,
	noticeText,
	readDismissals,
	roleNameOf,
	safeLink,
	shouldShowNotice
} from './licence.logic';

const DAY = 24 * 60 * 60 * 1000;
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
		notice: null,
		pricing: { includedMembers: 25, additionalMemberMonthlyUsd: 5 },
		links: {
			connect: 'https://app.ever.co/connect/new?product=gauzy',
			addMembers: 'https://app.ever.co/o/acme/billing',
			pricing: 'https://gauzy.co/pricing'
		},
		...overrides
	};
}

const over = (extra: number, covered = 25): LicenceNotice => ({
	kind: 'over_licence',
	members: covered + extra,
	covered,
	extra
});
const noLicence = (extra: number): LicenceNotice => ({ kind: 'no_licence', members: 25 + extra, covered: 25, extra });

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
	it('not connected: "Connect to Ever Platform" (filled) and "See memberships"', () => {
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

	it('connected without a licence: "See memberships"', () => {
		expect(licenceActions(summary({ state: 'no_licence', connected: true })).map((a) => [a.id, a.primary])).toEqual(
			[['see_licences', true]]
		);
	});

	it('a licence that covers the members: "Add members", not filled', () => {
		const covered = summary({
			state: 'covered',
			connected: true,
			members: { used: 12, employees: 10, agents: 2, covered: 25 }
		});
		expect(licenceActions(covered)).toEqual([
			{
				id: 'add_members',
				label: 'EVER_CONNECT.LICENCE.ADD_MEMBERS',
				url: 'https://app.ever.co/o/acme/billing',
				primary: false
			}
		]);
	});

	it('a licence whose cover is not a number (unlimited, or expired): no button', () => {
		expect(licenceActions(summary({ state: 'covered', connected: true }))).toEqual([]);
	});

	it('more members than the licence covers: "Add members", filled', () => {
		const state = summary({
			state: 'over',
			connected: true,
			members: { used: 27, employees: 25, agents: 2, covered: 25 }
		});
		expect(licenceActions(state).map((a) => [a.id, a.primary])).toEqual([['add_members', true]]);
	});

	it('cloud, or no answer: nothing', () => {
		expect(licenceActions(summary({ state: 'cloud', selfHosted: false }))).toEqual([]);
		expect(licenceActions(null)).toEqual([]);
	});

	it('"N of M members" when the cover is known, "N members" otherwise', () => {
		expect(membersLine(summary({ members: { used: 27, employees: 25, agents: 2, covered: 25 } }))).toEqual({
			key: 'EVER_CONNECT.LICENCE.MEMBERS_OF',
			params: { used: 27, covered: 25 }
		});
		expect(membersLine(summary())).toEqual({ key: 'EVER_CONNECT.LICENCE.MEMBERS', params: { used: 12 } });
		expect(membersLine(summary({ members: { used: 1, employees: 1, agents: 0, covered: null } })).key).toBe(
			'EVER_CONNECT.LICENCE.MEMBERS_ONE'
		);
		// A cover of 0 is a number: it is said, never dropped.
		expect(membersLine(summary({ members: { used: 3, employees: 3, agents: 0, covered: 0 } })).key).toBe(
			'EVER_CONNECT.LICENCE.MEMBERS_OF'
		);
	});

	it('the connection line', () => {
		expect(connectionLine(summary()).key).toBe('EVER_CONNECT.LICENCE.NOT_CONNECTED');
		expect(connectionLine(summary({ connected: true })).key).toBe('EVER_CONNECT.LICENCE.CONNECTED');
	});
});

describe('members notice: its text and its one action', () => {
	it('over a licence: the members, what it covers, how many to add and the price', () => {
		expect(noticeText(over(2), summary().pricing)).toEqual({
			key: 'EVER_CONNECT.MEMBERS_NOTICE.OVER',
			params: { members: 27, covered: 25, extra: 2, price: 5 }
		});
		expect(noticeText(over(1), summary().pricing).key).toBe('EVER_CONNECT.MEMBERS_NOTICE.OVER_ONE');
	});

	it('no licence: free and open source, and what a licence covers', () => {
		expect(noticeText(noLicence(6), null)).toEqual({
			key: 'EVER_CONNECT.MEMBERS_NOTICE.NO_LICENCE',
			params: { members: 31, covered: 25, extra: 6, price: 5 }
		});
	});

	it('the English texts say exactly that', () => {
		const fill = (key: string, params: Record<string, string | number>) =>
			String(english(key)).replace(/{{\s*(\w+)\s*}}/g, (_, name: string) => String(params[name]));
		const overText = noticeText(over(2), summary().pricing);
		expect(fill(overText.key, overText.params)).toBe(
			'You have 27 members. Your membership covers 25. Add 2 members: $5 per member per month.'
		);
		const one = noticeText(over(1), summary().pricing);
		expect(fill(one.key, one.params)).toBe(
			'You have 26 members. Your membership covers 25. Add 1 member: $5 per month.'
		);
		const none = noticeText(noLicence(6), summary().pricing);
		expect(fill(none.key, none.params)).toBe(
			'You have 31 members. Free and open source. Running it for your business? Membership of Ever Platform covers 25 members, and $5 per additional member per month.'
		);
	});

	it('"Add members" over a licence, "See memberships" without one, nothing without a notice', () => {
		expect(noticeAction(summary({ state: 'over', connected: true, notice: over(2) }))).toEqual({
			id: 'add_members',
			label: 'EVER_CONNECT.LICENCE.ADD_MEMBERS',
			url: 'https://app.ever.co/o/acme/billing',
			primary: true
		});
		expect(noticeAction(summary({ notice: noLicence(6) }))?.id).toBe('see_licences');
		expect(noticeAction(summary({ notice: noLicence(6) }))?.url).toBe('https://gauzy.co/pricing');
		expect(noticeAction(summary())).toBeNull();
		expect(noticeAction(summary({ state: 'cloud', selfHosted: false, notice: noLicence(6) }))).toBeNull();
	});
});

describe('members notice: dismissing it (30 days, and back only if the gap has grown)', () => {
	it('never dismissed: shown; no gap: nothing to show', () => {
		expect(shouldShowNotice(over(2), {}, NOW)).toBe(true);
		expect(shouldShowNotice(null, {}, NOW)).toBe(false);
		expect(shouldShowNotice(over(0), {}, NOW)).toBe(false);
		expect(shouldShowNotice(over(-3), {}, NOW)).toBe(false);
	});

	it('dismissed: hidden for 30 days whatever happens to the gap', () => {
		const storage = memoryStorage();
		dismissNotice(storage, 'u1', over(2), NOW);
		const dismissals = readDismissals(storage, 'u1');
		expect(dismissals).toEqual({ over_licence: { at: NOW, extra: 2 } });
		expect(shouldShowNotice(over(2), dismissals, NOW)).toBe(false);
		expect(shouldShowNotice(over(40), dismissals, NOW + DAY)).toBe(false);
		expect(shouldShowNotice(over(40), dismissals, NOW + NOTICE_DISMISSAL_DAYS * DAY - 1)).toBe(false);
	});

	it('after 30 days it comes back only if the gap is larger than when it was dismissed', () => {
		const dismissals = { over_licence: { at: NOW, extra: 2 } };
		const later = NOW + NOTICE_DISMISSAL_DAYS * DAY;
		expect(shouldShowNotice(over(3), dismissals, later)).toBe(true);
		// The same gap, or a smaller one, never brings it back, however long ago it was dismissed.
		expect(shouldShowNotice(over(2), dismissals, later)).toBe(false);
		expect(shouldShowNotice(over(1), dismissals, later)).toBe(false);
		expect(shouldShowNotice(over(2), dismissals, NOW + 400 * DAY)).toBe(false);
	});

	it('dismissing again records the new gap: the next return needs a larger one still', () => {
		const storage = memoryStorage();
		dismissNotice(storage, 'u1', over(2), NOW);
		const later = NOW + NOTICE_DISMISSAL_DAYS * DAY;
		dismissNotice(storage, 'u1', over(5), later);
		const dismissals = readDismissals(storage, 'u1');
		expect(dismissals.over_licence).toEqual({ at: later, extra: 5 });
		expect(shouldShowNotice(over(5), dismissals, later + NOTICE_DISMISSAL_DAYS * DAY)).toBe(false);
		expect(shouldShowNotice(over(6), dismissals, later + NOTICE_DISMISSAL_DAYS * DAY)).toBe(true);
	});

	it('is kept per person', () => {
		const storage = memoryStorage();
		dismissNotice(storage, 'u1', over(2), NOW);
		expect(noticeStorageKey('u1')).not.toBe(noticeStorageKey('u2'));
		expect(shouldShowNotice(over(2), readDismissals(storage, 'u1'), NOW)).toBe(false);
		expect(shouldShowNotice(over(2), readDismissals(storage, 'u2'), NOW)).toBe(true);
	});

	it('is kept per kind: dismissing "no licence" says nothing about "over your licence"', () => {
		const storage = memoryStorage();
		dismissNotice(storage, 'u1', noLicence(6), NOW);
		const dismissals = readDismissals(storage, 'u1');
		expect(shouldShowNotice(noLicence(6), dismissals, NOW)).toBe(false);
		expect(shouldShowNotice(over(2), dismissals, NOW)).toBe(true);
		// And one does not erase the other.
		dismissNotice(storage, 'u1', over(2), NOW + DAY);
		expect(readDismissals(storage, 'u1')).toEqual({
			no_licence: { at: NOW, extra: 6 },
			over_licence: { at: NOW + DAY, extra: 2 }
		});
	});

	it('unusable stored values count as "never dismissed"', () => {
		const storage = memoryStorage();
		for (const value of [
			'not json',
			'[]',
			'"text"',
			'{"over_licence":{"at":"yesterday","extra":2}}',
			'{"over_licence":5}'
		]) {
			storage.data.set(noticeStorageKey('u1'), value);
			expect(readDismissals(storage, 'u1')).toEqual({});
		}
	});

	it('works without storage, and with storage that refuses', () => {
		expect(readDismissals(null, 'u1')).toEqual({});
		expect(dismissNotice(null, 'u1', over(2), NOW)).toEqual({ over_licence: { at: NOW, extra: 2 } });
		const refusing: KeyValueStore = {
			getItem: () => {
				throw new Error('denied');
			},
			setItem: () => {
				throw new Error('denied');
			}
		};
		expect(readDismissals(refusing, 'u1')).toEqual({});
		expect(() => dismissNotice(refusing, 'u1', over(2), NOW)).not.toThrow();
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
			'Your membership and members in one place'
		]);
	});
});

describe('English strings', () => {
	it('every key the rules name is in the catalogue', () => {
		const keys = [
			...licenceActions(summary()).map((a) => a.label),
			...licenceActions(
				summary({ state: 'over', members: { used: 27, employees: 27, agents: 0, covered: 25 } })
			).map((a) => a.label),
			membersLine(summary()).key,
			membersLine(summary({ members: { used: 1, employees: 1, agents: 0, covered: null } })).key,
			membersLine(summary({ members: { used: 27, employees: 27, agents: 0, covered: 25 } })).key,
			connectionLine(summary()).key,
			connectionLine(summary({ connected: true })).key,
			noticeText(over(2), null).key,
			noticeText(over(1), null).key,
			noticeText(noLicence(6), null).key,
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
			'EVER_CONNECT.MEMBERS_NOTICE.DISMISS',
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

	it('no text of the suggestions threatens, limits or asks for a key', () => {
		const texts = JSON.stringify([
			(en as Record<string, unknown>)['LICENCE'],
			(en as Record<string, unknown>)['MEMBERS_NOTICE'],
			(en as Record<string, unknown>)['CONNECT_CARD']
		]);
		expect(texts).not.toMatch(
			/must|required|blocked|disabled|limit(ed)? to|upgrade now|expire soon|licen[cs]e key|!/i
		);
	});
});

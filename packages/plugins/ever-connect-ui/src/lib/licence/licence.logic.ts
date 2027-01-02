// cspell:ignore Showable
/**
 * The rules of the licence suggestions, as plain functions (no Angular): who sees them, where they are
 * never shown, when a dismissed notice may come back, and what each state offers.
 *
 * They only ever suggest. Nothing here, and nothing that reads it, disables, hides or limits a feature:
 * an installation works in full with no account, no licence and no connection.
 */

/** `GET /api/ever-connect/licence-summary` (see `@gauzy/plugin-ever-connect`, `licence/licence-summary.ts`). */
export type LicenceState = 'cloud' | 'not_connected' | 'no_licence' | 'covered' | 'over';

export interface LicenceNotice {
	kind: 'over_licence' | 'no_licence';
	members: number;
	covered: number;
	/** `members - covered`: a dismissed notice comes back only once this has grown. */
	extra: number;
}

export interface LicenceSummary {
	selfHosted: boolean;
	connectAvailable: boolean;
	connected: boolean;
	licence: { ids: string[]; planCode: string; tier: string; status: 'valid' | 'grace' | 'expired' } | null;
	members: { used: number; employees: number; agents: number; covered: number | null };
	state: LicenceState;
	notice: LicenceNotice | null;
	pricing: { includedMembers: number; additionalMemberMonthlyUsd: number };
	links: { connect: string; addMembers: string; pricing: string };
}

/** The domains Ever runs its own installations on: nothing is suggested there (Ever's cloud bills its own seats). */
export const EVER_OPERATED_DOMAINS: ReadonlyArray<string> = Object.freeze([
	'gauzy.co',
	'ever.team',
	'ever.works',
	'ever.co'
]);

/** The roles the suggestions are for: the people who run the installation, never a regular member. */
export const LICENCE_AUDIENCE_ROLES: ReadonlyArray<string> = Object.freeze(['SUPER_ADMIN', 'ADMIN']);

/** A dismissed notice stays away at least this long. */
export const NOTICE_DISMISSAL_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Where the buttons lead when the API named no usable link. */
export const DEFAULT_LICENCE_LINKS: Readonly<LicenceSummary['links']> = Object.freeze({
	connect: 'https://app.ever.co/connect/new?product=gauzy',
	addMembers: 'https://app.ever.co/billing',
	pricing: 'https://gauzy.co/pricing'
});

/** The host name of a URL, a `host:port` or a bare host (lower case, no trailing dot), or `null`. */
function hostNameOf(value: string | null | undefined): string | null {
	const text = String(value ?? '')
		.trim()
		.toLowerCase();
	if (!text) {
		return null;
	}
	try {
		const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//.test(text) ? text : `http://${text}`);
		return url.hostname.replace(/\.$/, '') || null;
	} catch {
		return null;
	}
}

/** Whether `value` (a URL or a host) is on one of Ever's own domains. */
export function isEverOperatedHost(value: string | null | undefined): boolean {
	const host = hostNameOf(value);
	return !!host && EVER_OPERATED_DOMAINS.some((domain) => host === domain || host.endsWith(`.${domain}`));
}

/**
 * Whether this web app is one Ever operates, as far as the browser can tell: the page or the API it
 * talks to is on one of Ever's domains, or the installation sells subscriptions itself (billing is on).
 * Then no suggestion is shown and the summary is not even asked for. The API decides the same on its
 * side (`state: 'cloud'`); this is the second lock on the same door.
 */
export function isEverCloudClient(input: {
	pageHost?: string | null;
	apiBaseUrl?: string | null;
	clientBaseUrl?: string | null;
	billingEnabled?: boolean | null;
}): boolean {
	return (
		input.billingEnabled === true ||
		isEverOperatedHost(input.pageHost) ||
		isEverOperatedHost(input.apiBaseUrl) ||
		isEverOperatedHost(input.clientBaseUrl)
	);
}

/** The name of a person's role, whether their record carries the role itself or only its name. */
export function roleNameOf(user: { role?: unknown } | null | undefined): string | null {
	const role = user?.role;
	if (typeof role === 'string') {
		return role;
	}
	const name = (role as { name?: unknown } | null | undefined)?.name;
	return typeof name === 'string' ? name : null;
}

/** Whether a person with this role is shown the suggestions (owners and administrators only). */
export function isLicenceAudience(roleName: string | null | undefined): boolean {
	return typeof roleName === 'string' && LICENCE_AUDIENCE_ROLES.includes(roleName);
}

/** Whether anything of the licence may be shown for this answer: a self-hosted installation's summary. */
export function isShowable(summary: LicenceSummary | null | undefined): summary is LicenceSummary {
	return !!summary && summary.selfHosted === true && summary.state !== 'cloud' && !!summary.members;
}

/** An `https` link to one of Ever's own pages, or the fallback: a link from an answer is never trusted as it is. */
export function safeLink(url: string | null | undefined, fallback: string): string {
	return typeof url === 'string' && url.startsWith('https://') && isEverOperatedHost(url) ? url : fallback;
}

/** The three links of a summary, each checked. */
export function licenceLinks(summary: Pick<LicenceSummary, 'links'> | null | undefined): LicenceSummary['links'] {
	return {
		connect: safeLink(summary?.links?.connect, DEFAULT_LICENCE_LINKS.connect),
		addMembers: safeLink(summary?.links?.addMembers, DEFAULT_LICENCE_LINKS.addMembers),
		pricing: safeLink(summary?.links?.pricing, DEFAULT_LICENCE_LINKS.pricing)
	};
}

/**
 * Opens one of Ever's pages in a new tab, from a button. The module renders no link (`href`) to an Ever
 * host: a page of the installation names none until its owner presses the button (the browser leg of
 * `tools/egress-audit` fails on a rendered link, with the module switched on or off).
 */
export function openEverPage(url: string): void {
	if (typeof window !== 'undefined') {
		window.open(url, '_blank', 'noopener,noreferrer');
	}
}

// ── What each state offers ────────────────────────────────────────────────────

export type LicenceActionId = 'connect' | 'add_members' | 'see_licences';

export interface LicenceAction {
	id: LicenceActionId;
	/** Translation key of the button. */
	label: string;
	url: string;
	/** The one filled button of the section; the others are outlined. */
	primary: boolean;
}

const ACTION_LABELS: Readonly<Record<LicenceActionId, string>> = Object.freeze({
	connect: 'EVER_CONNECT.LICENCE.CONNECT',
	add_members: 'EVER_CONNECT.LICENCE.ADD_MEMBERS',
	see_licences: 'EVER_CONNECT.LICENCE.SEE_LICENCES'
});

/**
 * The buttons of the Licence section, by state:
 * not connected: "Connect to Ever Platform" and "See memberships"; connected without a licence: "See
 * memberships"; a licence that covers a number of members: "Add members" (filled only when there are more
 * members than it covers).
 */
export function licenceActions(summary: LicenceSummary | null | undefined): LicenceAction[] {
	if (!isShowable(summary)) {
		return [];
	}
	const links = licenceLinks(summary);
	const action = (id: LicenceActionId, url: string, primary: boolean): LicenceAction => ({
		id,
		label: ACTION_LABELS[id],
		url,
		primary
	});
	switch (summary.state) {
		case 'not_connected':
			return [action('connect', links.connect, true), action('see_licences', links.pricing, false)];
		case 'no_licence':
			return [action('see_licences', links.pricing, true)];
		case 'over':
			return [action('add_members', links.addMembers, true)];
		case 'covered':
			// An unlimited plan, or a document that no longer says what it covers: nothing to add to.
			return typeof summary.members.covered === 'number' ? [action('add_members', links.addMembers, false)] : [];
		default:
			return [];
	}
}

/** A translation key with its parameters. */
export interface LicenceText {
	key: string;
	params: Record<string, string | number>;
}

/** "27 of 25 members" when what the licence covers is known, "27 members" otherwise. */
export function membersLine(summary: LicenceSummary): LicenceText {
	const used = summary.members.used;
	const covered = summary.members.covered;
	if (typeof covered === 'number') {
		return { key: 'EVER_CONNECT.LICENCE.MEMBERS_OF', params: { used, covered } };
	}
	return { key: used === 1 ? 'EVER_CONNECT.LICENCE.MEMBERS_ONE' : 'EVER_CONNECT.LICENCE.MEMBERS', params: { used } };
}

/** The connection line of the Licence section. */
export function connectionLine(summary: LicenceSummary): LicenceText {
	return {
		key: summary.connected ? 'EVER_CONNECT.LICENCE.CONNECTED' : 'EVER_CONNECT.LICENCE.NOT_CONNECTED',
		params: {}
	};
}

/**
 * The text of the notice.
 * Over a licence: "You have 27 members. Your membership covers 25. Add 2 members: $5 per member per month."
 * Without one: "You have 31 members. Free and open source. Running it for your business? Membership of Ever Platform covers 25
 * members, and $5 per additional member per month."
 */
export function noticeText(notice: LicenceNotice, pricing: LicenceSummary['pricing'] | null | undefined): LicenceText {
	const price = pricing?.additionalMemberMonthlyUsd ?? 5;
	const params = { members: notice.members, covered: notice.covered, extra: notice.extra, price };
	if (notice.kind === 'over_licence') {
		return {
			key: notice.extra === 1 ? 'EVER_CONNECT.MEMBERS_NOTICE.OVER_ONE' : 'EVER_CONNECT.MEMBERS_NOTICE.OVER',
			params
		};
	}
	return { key: 'EVER_CONNECT.MEMBERS_NOTICE.NO_LICENCE', params };
}

/** The one action of the notice: "Add members" over a licence, "See memberships" without one. */
export function noticeAction(summary: LicenceSummary): LicenceAction | null {
	if (!isShowable(summary) || !summary.notice) {
		return null;
	}
	const links = licenceLinks(summary);
	return summary.notice.kind === 'over_licence'
		? { id: 'add_members', label: ACTION_LABELS.add_members, url: links.addMembers, primary: true }
		: { id: 'see_licences', label: ACTION_LABELS.see_licences, url: links.pricing, primary: true };
}

// ── Dismissing the notice ─────────────────────────────────────────────────────

/** The part of `Storage` the rules use (`localStorage`, or a stand-in). */
export interface KeyValueStore {
	getItem(key: string): string | null;
	setItem(key: string, value: string): void;
}

/** When a notice was dismissed and how large the gap was then. */
export interface NoticeDismissal {
	at: number;
	extra: number;
}

/** One dismissal for each kind of notice: dismissing "no licence" says nothing about "over your licence". */
export type NoticeDismissals = Partial<Record<LicenceNotice['kind'], NoticeDismissal>>;

/** Where a person's dismissals are kept in this browser. */
export const noticeStorageKey = (userId: string): string => `ever-connect.members-notice.${userId}`;

const isDismissal = (value: unknown): value is NoticeDismissal =>
	!!value &&
	typeof value === 'object' &&
	Number.isFinite((value as NoticeDismissal).at) &&
	Number.isFinite((value as NoticeDismissal).extra);

/** The dismissals stored for `userId` (none when nothing usable is stored, or storage is not available). */
export function readDismissals(storage: KeyValueStore | null | undefined, userId: string): NoticeDismissals {
	try {
		const parsed: unknown = JSON.parse(storage?.getItem(noticeStorageKey(userId)) ?? 'null');
		if (!parsed || typeof parsed !== 'object') {
			return {};
		}
		const out: NoticeDismissals = {};
		for (const kind of ['over_licence', 'no_licence'] as const) {
			const value = (parsed as Record<string, unknown>)[kind];
			if (isDismissal(value)) {
				out[kind] = { at: value.at, extra: value.extra };
			}
		}
		return out;
	} catch {
		return {};
	}
}

/**
 * Whether the notice is shown now. Never dismissed: yes. Dismissed: only once
 * {@link NOTICE_DISMISSAL_DAYS} days have passed **and** the gap is larger than it was when it was
 * dismissed; a gap that stayed the same or shrank never brings it back.
 */
export function shouldShowNotice(
	notice: LicenceNotice | null | undefined,
	dismissals: NoticeDismissals,
	now: number
): boolean {
	if (!notice || !(notice.extra > 0)) {
		return false;
	}
	const dismissed = dismissals[notice.kind];
	if (!dismissed) {
		return true;
	}
	const waited = now - dismissed.at >= NOTICE_DISMISSAL_DAYS * DAY_MS;
	return waited && notice.extra > dismissed.extra;
}

/** Remembers that `userId` dismissed `notice` now, in this browser. Storage that refuses is ignored. */
export function dismissNotice(
	storage: KeyValueStore | null | undefined,
	userId: string,
	notice: LicenceNotice,
	now: number
): NoticeDismissals {
	const next: NoticeDismissals = {
		...readDismissals(storage, userId),
		[notice.kind]: { at: now, extra: notice.extra }
	};
	try {
		storage?.setItem(noticeStorageKey(userId), JSON.stringify(next));
	} catch {
		// A browser that keeps nothing (private mode, storage full): the notice is hidden for this page only.
	}
	return next;
}

// ── The optional "Connect to Ever Platform" card ──────────────────────────────

/** Where this browser remembers that the card was shown and answered (once, whatever the answer). */
export const CONNECT_CARD_STORAGE_KEY = 'ever-connect.connect-card';

export type ConnectCardChoice = 'connect' | 'not_now';

/** Whether the card was answered in this browser already. */
export function connectCardAnswered(storage: KeyValueStore | null | undefined): boolean {
	try {
		return !!storage?.getItem(CONNECT_CARD_STORAGE_KEY);
	} catch {
		return false;
	}
}

/** Remembers the answer, so the card is not shown again. */
export function answerConnectCard(
	storage: KeyValueStore | null | undefined,
	choice: ConnectCardChoice,
	now: number
): void {
	try {
		storage?.setItem(CONNECT_CARD_STORAGE_KEY, JSON.stringify({ choice, at: now }));
	} catch {
		// Nothing kept: the card is hidden for this page only.
	}
}

/** What connecting brings, in the order the card lists it (translation keys). */
export const CONNECT_BENEFITS: ReadonlyArray<string> = Object.freeze([
	'EVER_CONNECT.CONNECT_CARD.BENEFIT_ORGANIZATIONS',
	'EVER_CONNECT.CONNECT_CARD.BENEFIT_PROFILE',
	'EVER_CONNECT.CONNECT_CARD.BENEFIT_CREDITS',
	'EVER_CONNECT.CONNECT_CARD.BENEFIT_EVER_ID',
	'EVER_CONNECT.CONNECT_CARD.BENEFIT_LICENCES'
]);

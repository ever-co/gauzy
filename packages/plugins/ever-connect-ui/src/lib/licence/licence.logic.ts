// cspell:ignore Showable
/**
 * The rules of the Licence section and the connect card, as plain functions (no Angular): who sees them,
 * where they are never shown, and what each state offers.
 *
 * The members of a self-hosted installation are unlimited: their number is shown, and never compared with
 * what a licence covers, whatever the API answers. They only ever suggest. Nothing here, and nothing that reads it, disables, hides or limits a feature:
 * an installation works in full with no account, no licence and no connection.
 */

/**
 * `GET /api/ever-connect/licence-summary` (see `@gauzy/plugin-ever-connect`, `licence/licence-summary.ts`).
 * `over` comes from an API of an earlier version only, and reads as `covered`.
 */
export type LicenceState = 'cloud' | 'not_connected' | 'no_licence' | 'covered' | 'over';

export interface LicenceSummary {
	selfHosted: boolean;
	connectAvailable: boolean;
	connected: boolean;
	licence: { ids: string[]; planCode: string; tier: string; status: 'valid' | 'grace' | 'expired' } | null;
	members: { used: number; employees: number; agents: number; covered: number | null };
	state: LicenceState;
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

export type LicenceActionId = 'connect' | 'manage' | 'see_licences';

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
	manage: 'EVER_CONNECT.LICENCE.MANAGE',
	see_licences: 'EVER_CONNECT.LICENCE.SEE_LICENCES'
});

/**
 * The buttons of the Licence section, by state:
 * not connected: "Connect to Ever Platform" and "See licences"; connected without a licence: "See
 * licences"; a licence: "Manage on Ever Platform", never filled, for any number of members.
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
		case 'covered':
		case 'over':
			return [action('manage', links.addMembers, false)];
		default:
			return [];
	}
}

/** A translation key with its parameters. */
export interface LicenceText {
	key: string;
	params: Record<string, string | number>;
}

/** "27 members": how many there are, and never how many a licence covers. */
export function membersLine(summary: LicenceSummary): LicenceText {
	const used = summary.members.used;
	return { key: used === 1 ? 'EVER_CONNECT.LICENCE.MEMBERS_ONE' : 'EVER_CONNECT.LICENCE.MEMBERS', params: { used } };
}

/** The connection line of the Licence section. */
export function connectionLine(summary: LicenceSummary): LicenceText {
	return {
		key: summary.connected ? 'EVER_CONNECT.LICENCE.CONNECTED' : 'EVER_CONNECT.LICENCE.NOT_CONNECTED',
		params: {}
	};
}

/** The part of `Storage` the rules use (`localStorage`, or a stand-in). */
export interface KeyValueStore {
	getItem(key: string): string | null;
	setItem(key: string, value: string): void;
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

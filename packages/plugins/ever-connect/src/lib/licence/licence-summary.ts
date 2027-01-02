import { isCloud } from '@gauzy/plugin-ever-instance';

/**
 * The licence summary of a self-hosted installation: how many members it has, whether it is connected to
 * Ever Platform and which licence it holds. Pure functions only: nothing here reads the database or sends
 * a request.
 *
 * The members of a self-hosted installation are unlimited: their number is shown, and never compared with
 * what a licence covers. What a licence counts is the members of Ever Platform, which this installation
 * does not know. Nothing reads this summary to refuse, hold or limit anything: an installation works in
 * full with no account, no licence and no connection, with any number of employees and agents.
 */

/** The Ever Platform members a licence includes. Never compared with the members of the installation. */
export const LICENCE_INCLUDED_MEMBERS = 25;

/** The price of each additional Ever Platform member, US dollars a month. */
export const ADDITIONAL_MEMBER_MONTHLY_USD = 5;

/** Ever Platform's web app: where a connect code is created and members are added. No setting names another one. */
export const EVER_PLATFORM_APP_URL = 'https://app.ever.co';

/** The licences of each product this API serves. */
export const PRICING_URLS: Readonly<Record<'gauzy' | 'teams', string>> = Object.freeze({
	gauzy: 'https://gauzy.co/pricing',
	teams: 'https://ever.team/pricing'
});

/**
 * The domains Ever runs its own installations on (app.gauzy.co, app.ever.team, app.ever.works and
 * their stage, demo and API hosts). Nobody else can answer on them.
 */
export const EVER_OPERATED_DOMAINS: ReadonlyArray<string> = Object.freeze([
	'gauzy.co',
	'ever.team',
	'ever.works',
	'ever.co'
]);

/** An Ever Platform handle, as it may be put in a link. */
const HANDLE = /^[a-z0-9][a-z0-9-]{0,62}$/i;

/** The tier of a document that carries no licence: the free floor every connected installation has. */
const FREE_TIER = 'free';

export type LicenceState = 'cloud' | 'not_connected' | 'no_licence' | 'covered';

/** `GET /api/ever-connect/licence-summary`. */
export interface LicenceSummary {
	/** `false` where Ever operates the installation: nothing is counted, nothing is shown. */
	selfHosted: boolean;
	/** The Ever Platform connection is loaded here (`EVER_CONNECT_ENABLED=true`), so a connect code can be used. */
	connectAvailable: boolean;
	connected: boolean;
	/**
	 * What the installation's verified entitlement document names: the licence certificate ids, the plan
	 * and the tier (`free` for an installation that is connected without a licence). `status` is where the
	 * document stands: `expired` once it could not be refreshed for longer than its grace.
	 */
	licence: { ids: string[]; planCode: string; tier: string; status: 'valid' | 'grace' | 'expired' } | null;
	/**
	 * `used`: active people and active agents of the caller's tenant. `covered`: always `null`, no number
	 * limits them. Web apps of earlier versions read it, and ask to add members when it is a number.
	 */
	members: { used: number; employees: number; agents: number; covered: null };
	state: LicenceState;
	/** Always `null`. Web apps of earlier versions read it, and show nothing for `null`. */
	notice: null;
	/** For Ever Platform members. Earlier versions of Ever Teams show no summary without it. */
	pricing: { includedMembers: number; additionalMemberMonthlyUsd: number };
	links: { connect: string; addMembers: string; pricing: string };
}

/** What the stored document of a connected installation says (read by the connection module, no request made). */
export interface LicenceDocument {
	ladder: 'valid' | 'grace' | 'paused';
	tier: string | null;
	planCode: string | null;
	licenceIds: string[];
	/** `limits.members` as the document carries it: `-1` is unlimited. */
	membersLimit: number | null;
}

/** The connection as the summary needs it. */
export interface LicenceConnection {
	connected: boolean;
	/** The handle of the connecting Ever organization (for the "Manage on Ever Platform" link only). */
	handle: string | null;
	document: LicenceDocument | null;
	/**
	 * A document is stored and could not be read (the secret that protects it changed, or it is damaged).
	 * What it says about a licence is then not known, which is not "no licence": the summary answers as
	 * for a connection that cannot be read.
	 */
	unreadable?: boolean;
}

/** The connection module's side of the summary: provided only where that module is loaded. */
export interface LicenceSource {
	/** `null` when the connection is switched off; never a request to Ever Platform. */
	read(): Promise<LicenceConnection | null>;
}

/** Injection token of {@link LicenceSource}: exported by the connection module, asked for optionally. */
export const EVER_CONNECT_LICENCE_SOURCE = 'EVER_CONNECT_LICENCE_SOURCE';

/** The host name of a URL, a `host:port` or a bare host (lower case, no trailing dot), or `null`. */
function hostOf(value: string): string | null {
	const text = value.trim().toLowerCase();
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

/** Whether `value` (a URL, a `Host` header, or a list of them separated by commas) names one of Ever's own hosts. */
export function isEverOperatedHost(value: string | null | undefined): boolean {
	return String(value ?? '')
		.split(',')
		.map((part) => hostOf(part))
		.some(
			(host) => !!host && EVER_OPERATED_DOMAINS.some((domain) => host === domain || host.endsWith(`.${domain}`))
		);
}

/**
 * Whether Ever operates this installation, for the one purpose of never showing a licence suggestion
 * there (Ever's cloud bills its own seats). True when either holds:
 *
 * 1. the operator declared it: `EVER_INSTALL_SOURCE=cloud`;
 * 2. the installation answers on one of Ever's own domains: the host of `API_BASE_URL` or
 *    `CLIENT_BASE_URL`, or of the request itself (`hosts`: its `Host`, `X-Forwarded-Host` and `Origin`).
 *
 * The second is a safety net for an Ever deployment that does not declare its install source. It only
 * ever hides the suggestions: it does not change the install source the installation reports, which
 * stays the declared one, and no self-hosted installation can be reached on these domains.
 */
export function isEverOperated(
	env: Record<string, string | undefined> = process.env,
	hosts: ReadonlyArray<string | null | undefined> = []
): boolean {
	if (isCloud(env)) {
		return true;
	}
	return [env['API_BASE_URL'], env['CLIENT_BASE_URL'], ...hosts].some((value) => isEverOperatedHost(value));
}

/** Where the buttons of the summary lead. `handle` is the connecting Ever organization's, when it is known. */
export function licenceLinks(product: 'gauzy' | 'teams', handle: string | null | undefined): LicenceSummary['links'] {
	return {
		// A connect code is always created for Ever Gauzy: it is the product this API is.
		connect: `${EVER_PLATFORM_APP_URL}/connect/new?product=gauzy`,
		addMembers:
			handle && HANDLE.test(handle)
				? `${EVER_PLATFORM_APP_URL}/o/${encodeURIComponent(handle)}/billing`
				: `${EVER_PLATFORM_APP_URL}/billing`,
		pricing: PRICING_URLS[product]
	};
}

const whole = (value: unknown): number =>
	typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;

/**
 * The summary.
 *
 * - `cloud`: Ever operates the installation; nothing else is filled in.
 * - `not_connected`: no connection to Ever Platform (or the connection is switched off).
 * - `no_licence`: connected, and the document names no licence (the free tier, or no document yet).
 * - `covered`: a licence, for any number of members.
 */
export function buildLicenceSummary(input: {
	cloud: boolean;
	connectAvailable: boolean;
	product: 'gauzy' | 'teams';
	members: { employees: number; agents: number } | null;
	connection: LicenceConnection | null;
}): LicenceSummary {
	const pricing = {
		includedMembers: LICENCE_INCLUDED_MEMBERS,
		additionalMemberMonthlyUsd: ADDITIONAL_MEMBER_MONTHLY_USD
	};
	if (input.cloud) {
		return {
			selfHosted: false,
			connectAvailable: false,
			connected: false,
			licence: null,
			members: { used: 0, employees: 0, agents: 0, covered: null },
			state: 'cloud',
			notice: null,
			pricing,
			links: licenceLinks(input.product, null)
		};
	}
	const employees = whole(input.members?.employees);
	const agents = whole(input.members?.agents);
	const used = employees + agents;
	const connected = input.connection?.connected === true;
	const document = connected ? (input.connection?.document ?? null) : null;
	const licensed =
		!!document && typeof document.tier === 'string' && document.tier !== '' && document.tier !== FREE_TIER;
	let state: LicenceState = 'not_connected';
	if (connected && licensed) {
		state = 'covered';
	} else if (connected) {
		state = 'no_licence';
	}
	return {
		selfHosted: true,
		connectAvailable: input.connectAvailable,
		connected,
		licence: document
			? {
					ids: [...document.licenceIds],
					planCode: document.planCode ?? '',
					tier: document.tier ?? '',
					status: document.ladder === 'paused' ? 'expired' : document.ladder
				}
			: null,
		members: { used, employees, agents, covered: null },
		state,
		notice: null,
		pricing,
		links: licenceLinks(input.product, connected ? input.connection?.handle : null)
	};
}

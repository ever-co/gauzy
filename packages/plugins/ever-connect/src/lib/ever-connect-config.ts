import { InstallSource, parseInstallSource } from '@gauzy/plugin-ever-instance';
import { DEFAULT_PLATFORM_API_URL, isInstanceWideKey } from './ever-connect.constants';
import { CONSTANTS, isLocalHost } from './sdk';

export { isEverConnectEnabled } from './ever-connect-enabled';

type Env = Record<string, string | undefined>;
type Warn = (message: string) => void;

/** How the installation reads its Ever Platform events: a long poll, or one read every 15 minutes. */
export type FeedMode = 'longpoll' | 'interval';

/** The settings of the Ever Platform connection, read once from the environment. */
export interface EverConnectConfig {
	/**
	 * `EVER_PLATFORM_API_URL` (default `https://api.ever.co`), or `null` when it is set to something
	 * that cannot be used (not https, credentials, a query or a fragment): then nothing is sent at all,
	 * never to another address than the one the operator chose.
	 */
	apiUrl: string | null;
	/** Declared by `EVER_INSTALL_SOURCE`, never inferred. */
	installSource: InstallSource;
	/**
	 * `EVER_INSTALL_SOURCE=cloud`: Ever operates this installation; no tenant's super admin is its
	 * operator, only the users of `cloudOperatorUserIds`.
	 */
	cloud: boolean;
	/**
	 * `EVER_CONNECT_CLOUD_OPERATOR_USER_IDS`: on Ever's cloud only, the user ids (lower-cased) of the
	 * super admins who manage the connection of the installation (its state, check again, replace key,
	 * disconnect, connect again, the installation address). Empty by default and everywhere else: then
	 * nobody on the cloud does, as before.
	 */
	cloudOperatorUserIds: string[];
	/** `EVER_CONNECT_FEED_MODE`. */
	feedMode: FeedMode;
	/** `EVER_CONNECT_INTEGRATIONS_DENY`: integration keys denied for every organization (`*`: all). */
	deny: string[];
	/** `EVER_CONNECT_CODE`: a connect code used once at start, or `null`. */
	connectCode: string | null;
	/** The products this API serves (`EVER_STATS_SERVES`: `gauzy`, `teams`). */
	serves: Array<'gauzy' | 'teams'>;
	/** The Gauzy release (`GAUZY_APP_VERSION`, `major.minor.patch`; `0.0.0` for a source build). */
	version: string;
	/**
	 * The origin of the web app (`CLIENT_BASE_URL`) that app.ever.co may send an administrator back
	 * to after a consent, or `null`: https only, or plain http on `localhost`, `127.0.0.1` or `[::1]`
	 * (as the contract allows). An address on a private network is never sent. Ever Platform keeps
	 * only a digest of it.
	 */
	returnOrigin: string | null;
	/** The web app page app.ever.co sends an administrator back to (the Ever Platform page, in the fragment), or `null`. */
	returnUrl: string | null;
	/** `CLIENT_BASE_URL` is set but is not one that may be sent (plain http on another host). */
	returnUnusable: boolean;
	/**
	 * `EVER_PLATFORM_ISSUER`: the issuer Ever Platform's documents name, when it differs from the
	 * origin of `EVER_PLATFORM_API_URL` (a mock platform in tests). Honoured only when
	 * `EVER_PLATFORM_API_URL` is a local address (see `localPlatform`).
	 */
	issuer: string | null;
	/**
	 * `EVER_PLATFORM_API_URL` is a local address, one of the contract's `root_keys_file_hosts`
	 * (`localhost`, `*.localhost`, `127.0.0.0/8`, `::1`, `10.0.0.0/8`, `172.16.0.0/12`,
	 * `192.168.0.0/16`): only then are `EVER_PLATFORM_ISSUER` and `EVER_PLATFORM_ROOT_KEYS_FILE`
	 * (test keys) honoured, as the SDK honours them. A public address never is.
	 */
	localPlatform: boolean;
	/**
	 * The sign-in endpoints of this installation that Sign in with Ever ID registers with its sign-in
	 * client: the Ever ID callback (`ZITADEL_CALLBACK_URL`, else `${API_BASE_URL}/api/auth/zitadel/callback`)
	 * and the back-channel logout next to it. `null` when they cannot be registered: not https (plain
	 * http only on `localhost`, `127.0.0.1` or `[::1]`), not on one origin, or with credentials, a
	 * query or a fragment.
	 */
	signIn: { redirectUri: string; logoutUri: string } | null;
	/**
	 * Creating a workspace a person confirmed from Ever (`EVER_CONNECT_PROVISION_ENABLED`, off unless
	 * exactly `true`; while off every route of it answers 404). `appUrl` and `apiUrl` are this
	 * installation's web app and API (`CLIENT_BASE_URL`, `API_BASE_URL`), sent back to Ever Platform as
	 * the new workspace's addresses.
	 */
	provision: { enabled: boolean; appUrl: string; apiUrl: string };
}

/** `localhost` (and `*.localhost`), `127.0.0.0/8` and `::1`. */
export function isLoopbackHost(hostname: string): boolean {
	const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
	return (
		host === 'localhost' ||
		host.endsWith('.localhost') ||
		host === '::1' ||
		/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)
	);
}

const KEY = /^[a-z0-9_]{2,64}$/;

/**
 * The Ever Platform address. Unset: `https://api.ever.co`. Set but unusable: `null`, so nothing is
 * sent; the operator's choice is never replaced by another address.
 */
function parseApiUrl(env: Env, warn: Warn): string | null {
	const configured = env['EVER_PLATFORM_API_URL']?.trim();
	if (!configured) {
		return DEFAULT_PLATFORM_API_URL;
	}
	let url: URL;
	try {
		url = new URL(configured);
	} catch {
		warn('EVER_PLATFORM_API_URL is not a URL; the Ever Platform connection sends nothing until it is corrected.');
		return null;
	}
	const okProtocol = url.protocol === 'https:' || (url.protocol === 'http:' && isLocalHost(url.hostname));
	if (!okProtocol || url.username || url.password || url.search || url.hash) {
		warn(
			'EVER_PLATFORM_API_URL must be https (plain http only for a local or private address) and carry no credential, query or fragment; the Ever Platform connection sends nothing until it is corrected.'
		);
		return null;
	}
	if (url.protocol === 'http:') {
		warn(
			'EVER_PLATFORM_API_URL is plain http: the connect code and the instance token cross the network in clear. Use it for a local test platform only.'
		);
	}
	return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}

function parseFeedMode(raw: string | undefined, warn: Warn): FeedMode {
	if (raw === undefined || raw.trim() === '' || raw.trim() === 'longpoll') {
		return 'longpoll';
	}
	if (raw.trim() === 'interval') {
		return 'interval';
	}
	warn('EVER_CONNECT_FEED_MODE is neither "longpoll" nor "interval"; using longpoll.');
	return 'longpoll';
}

function parseDeny(raw: string | undefined, warn: Warn): string[] {
	if (raw === undefined || raw.trim() === '') {
		return [];
	}
	const parts = raw
		.split(',')
		.map((part) => part.trim().toLowerCase())
		.filter((part) => part.length > 0);
	const keys = parts.filter((part) => part === '*' || KEY.test(part));
	if (keys.length !== parts.length) {
		warn('EVER_CONNECT_INTEGRATIONS_DENY holds a value that is not an integration key; it is ignored.');
	}
	return [...new Set(keys)];
}

const USER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * `EVER_CONNECT_CLOUD_OPERATOR_USER_IDS`: user ids (UUIDs, comma separated), read only on Ever's cloud.
 * Never an e-mail address: anyone can register an account with any address on the cloud. A value
 * that is not a user id is ignored with one warning (which never repeats it); set on another
 * installation, the list is ignored with one warning (its operator is `EVER_OPERATOR_USER_IDS`).
 */
function parseCloudOperators(raw: string | undefined, cloud: boolean, warn: Warn): string[] {
	if (raw === undefined || raw.trim() === '') {
		return [];
	}
	if (!cloud) {
		warn(
			'EVER_CONNECT_CLOUD_OPERATOR_USER_IDS is read only with EVER_INSTALL_SOURCE=cloud; it is ignored (the operator of this installation is set with EVER_OPERATOR_USER_IDS or EVER_OPERATOR_EMAILS).'
		);
		return [];
	}
	const parts = raw
		.split(',')
		.map((part) => part.trim().toLowerCase())
		.filter((part) => part.length > 0);
	const ids = parts.filter((part) => USER_ID.test(part));
	if (ids.length !== parts.length) {
		warn('EVER_CONNECT_CLOUD_OPERATOR_USER_IDS holds a value that is not a user id; it is ignored.');
	}
	return [...new Set(ids)];
}

function parseCode(raw: string | undefined): string | null {
	const value = raw?.trim();
	return value ? value : null;
}

/** `EVER_STATS_SERVES`: the products this API serves (`gauzy` when it is unset or names anything else). */
export function parseServes(raw: string | undefined): Array<'gauzy' | 'teams'> {
	if (raw === undefined || raw.trim() === '') {
		return ['gauzy'];
	}
	const parts = raw.split(',').map((part) => part.trim());
	const known = parts.every((part) => part === 'gauzy' || part === 'teams') && new Set(parts).size === parts.length;
	return known ? (['gauzy', 'teams'] as const).filter((product) => parts.includes(product)) : ['gauzy'];
}

/** The release from `GAUZY_APP_VERSION` (`v111.47.0`, `v111.47.0-4-gbb20466`): `major.minor.patch` only. */
export function releaseVersion(raw: string | undefined): string {
	const match = /^(\d{1,4})\.(\d{1,4})\.(\d{1,4})/.exec((raw ?? '').trim().replace(/^v/i, ''));
	return match ? `${Number(match[1])}.${Number(match[2])}.${Number(match[3])}` : '0.0.0';
}

/** The page of the web app a consent given in app.ever.co returns to (the web app routes in its fragment). */
export const CONSENT_RETURN_FRAGMENT = '#/pages/integrations/ever-connect';

/** The hosts plain http may return to (the contract's `return_origins`). */
const HTTP_RETURN_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * The web app origin a consent may return to: https, or plain http on `localhost`, `127.0.0.1` or
 * `[::1]`. Any other address (plain http on a private network) is never sent.
 */
function parseReturn(raw: string | undefined): { origin: string; url: string } | null {
	const value = raw?.trim();
	if (!value) {
		return null;
	}
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		return null;
	}
	const httpOk = url.protocol === 'http:' && HTTP_RETURN_HOSTS.has(url.hostname.toLowerCase());
	if (!(url.protocol === 'https:' || httpOk) || url.username || url.password) {
		return null;
	}
	const base = `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
	// The web app routes in its fragment, and a return address may name a page there: the consent
	// screen returns to the Ever Platform page, which reads the result.
	return { origin: url.origin, url: `${base}/${CONSENT_RETURN_FRAGMENT}` };
}

/** The longest sign-in endpoint Ever Platform takes. */
const MAX_URI_LENGTH = 2048;

/** A URL without its trailing slashes, in one pass (`/\/+$/` is quadratic on a long run of slashes). */
function withoutTrailingSlashes(value: string): string {
	let end = value.length;
	while (end > 0 && value.charCodeAt(end - 1) === 47) end--;
	return value.slice(0, end);
}

/**
 * The Ever ID sign-in endpoints of this API, as the sign-in plugin serves them (see
 * {@link EverConnectConfig.signIn}).
 */
function parseSignIn(env: Env): EverConnectConfig['signIn'] {
	const apiBase = withoutTrailingSlashes(env['API_BASE_URL']?.trim() || 'http://localhost:3000');
	const redirectUri = env['ZITADEL_CALLBACK_URL']?.trim() || `${apiBase}/api/auth/zitadel/callback`;
	const logoutUri = redirectUri.endsWith('/callback')
		? `${redirectUri.slice(0, -'/callback'.length)}/backchannel-logout`
		: `${apiBase}/api/auth/zitadel/backchannel-logout`;
	const origins = [redirectUri, logoutUri].map((raw) => {
		let url: URL;
		try {
			url = new URL(raw);
		} catch {
			return null;
		}
		const httpOk = url.protocol === 'http:' && HTTP_RETURN_HOSTS.has(url.hostname.toLowerCase());
		const clean = !url.username && !url.password && !raw.includes('?') && !raw.includes('#') && !url.hostname.includes('*');
		return (url.protocol === 'https:' || httpOk) && clean && raw.length <= MAX_URI_LENGTH ? url.origin : null;
	});
	return origins[0] && origins[0] === origins[1] ? { redirectUri, logoutUri } : null;
}

/**
 * `EVER_CONNECT_PROVISION_ENABLED`: only the exact value `true` turns it on; unset, empty and `false`
 * keep it off silently, anything else keeps it off with one warning that never repeats the value.
 */
export function isProvisionEnabled(env: Env, warn: Warn = () => undefined): boolean {
	const raw = env['EVER_CONNECT_PROVISION_ENABLED'];
	if (raw === undefined || raw === '' || raw === 'false') {
		return false;
	}
	if (raw === 'true') {
		return true;
	}
	warn('EVER_CONNECT_PROVISION_ENABLED is neither "true" nor "false"; creating workspaces from Ever stays off (the default).');
	return false;
}

/**
 * An address of this installation sent to Ever Platform (`CLIENT_BASE_URL`, `API_BASE_URL`): https (plain
 * http only on a loopback address: the sign-in link it carries must not cross a network in clear), no
 * credentials, query or fragment, without trailing slashes; `null` when it is not one.
 */
function baseUrlOf(raw: string | undefined, fallback: string): string | null {
	let url: URL;
	try {
		url = new URL(raw?.trim() || fallback);
	} catch {
		return null;
	}
	const secure = url.protocol === 'https:' || (url.protocol === 'http:' && isLoopbackHost(url.hostname));
	if (!secure || url.username || url.password || url.search || url.hash) {
		return null;
	}
	return `${url.origin}${withoutTrailingSlashes(url.pathname)}`;
}

/** The settings of creating a workspace from Ever (off, with a warning, when an address is unusable). */
function parseProvision(env: Env, warn: Warn): EverConnectConfig['provision'] {
	const enabled = isProvisionEnabled(env, warn);
	const appUrl = baseUrlOf(env['CLIENT_BASE_URL'], 'http://localhost:4200');
	const apiUrl = baseUrlOf(env['API_BASE_URL'], 'http://localhost:3000');
	if (enabled && (!appUrl || !apiUrl)) {
		warn(
			'CLIENT_BASE_URL and API_BASE_URL must be https addresses (plain http on a loopback address only) without credentials, a query or a fragment; creating workspaces from Ever stays off until they are.'
		);
	}
	return { enabled: enabled && !!appUrl && !!apiUrl, appUrl: appUrl ?? '', apiUrl: apiUrl ?? '' };
}

/**
 * Reads the settings once. A malformed value falls back to its default with one `warn` line (which
 * never repeats the value), except an unusable Ever Platform address, which sends nothing.
 */
export function readEverConnectConfig(env: Env = process.env, warn: Warn = () => undefined): EverConnectConfig {
	const installSource = parseInstallSource(env, warn);
	const ret = parseReturn(env['CLIENT_BASE_URL']);
	const apiUrl = parseApiUrl(env, warn);
	const localPlatform = apiUrl !== null && isLocalHost(new URL(apiUrl).hostname);
	const issuer = env['EVER_PLATFORM_ISSUER']?.trim() || null;
	if (!localPlatform && (issuer || env['EVER_PLATFORM_ROOT_KEYS_FILE']?.trim())) {
		warn(
			'EVER_PLATFORM_ISSUER and EVER_PLATFORM_ROOT_KEYS_FILE are for a test platform on a local or private address only; they are ignored.'
		);
	}
	return {
		apiUrl,
		installSource,
		cloud: installSource === 'cloud',
		cloudOperatorUserIds: parseCloudOperators(
			env['EVER_CONNECT_CLOUD_OPERATOR_USER_IDS'],
			installSource === 'cloud',
			warn
		),
		feedMode: parseFeedMode(env['EVER_CONNECT_FEED_MODE'], warn),
		deny: parseDeny(env['EVER_CONNECT_INTEGRATIONS_DENY'], warn),
		connectCode: parseCode(env['EVER_CONNECT_CODE']),
		serves: parseServes(env['EVER_STATS_SERVES']),
		version: releaseVersion(env['GAUZY_APP_VERSION']),
		returnOrigin: ret?.origin ?? null,
		returnUrl: ret?.url ?? null,
		returnUnusable: Boolean(env['CLIENT_BASE_URL']?.trim()) && !ret,
		issuer: localPlatform ? issuer : null,
		localPlatform,
		signIn: parseSignIn(env),
		provision: parseProvision(env, warn)
	};
}

/** Whether `EVER_CONNECT_INTEGRATIONS_DENY` denies `key` for every organization. */
export function deniedByEnv(config: Pick<EverConnectConfig, 'deny'>, key: string): boolean {
	return config.deny.includes('*') || config.deny.includes(key);
}

/** The integration keys of the contract, installation-wide ones first. */
export function integrationKeys(): string[] {
	const keys = [...CONSTANTS.integration_keys] as string[];
	return [...keys.filter(isInstanceWideKey), ...keys.filter((key) => !isInstanceWideKey(key))];
}

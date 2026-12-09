// Ever Gauzy's adapter for the Ever Platform egress audit (see README.md).
//
// The audit's driver runs the API hooks inside the sealed audit network, so they reach the API by
// its compose service name. The browser hooks (uiLogin, routeParams) run in the audit's browser,
// which reaches the web app and the API by their service names too.
//
// - off modes: what anyone could do without an account: call every route of the anonymous usage
//   statistics with its own method, and require 404 from each.
// - every mode: sign in as the seeded Super Admin and hand the browser the ids it needs for the
//   routes that carry one (never a token).
// - loaded_off: the Super Admin (the instance operator) switches the statistics off in Settings.
// - every_trigger: every trigger of every call this release makes, against the mock platform
//   (connect, link, entitlement refresh, a consent and the operator's accept, the statistics link,
//   Sign in with Ever ID's sign-in client, an Ever ID linked in Settings and a sign-in with it at the
//   mock platform's Ever ID issuer, the answer to a person's deletion request, switching off, unlink,
//   disconnect); the call log must be exactly the generated rows.
// - connect_off_sign_in_on: the connection off and the Ever ID sign-in plugin on with an issuer on
//   an Ever host: the plugin must not use it (no lookup, no request, no redirect to it).
// - entitlement_ladder: entitlement documents dated so the stored one is in grace, then paused, one
//   issued in the future (refused, the stored one kept) and one slightly ahead (accepted): the
//   ladder follows, and Gauzy's own routes answer the same at every step.
// - browser leg: sign in through the real sign-in page (the harness checks that the sign-in holds:
//   a route that ends on the sign-in page faults the walk).

import { randomBytes } from 'node:crypto';

/** The seeded Super Admin of the audit's throw-away database (compose.egress-audit.yml). */
const SEED_EMAIL = 'admin@example.com';

/**
 * Its password, made for this run where the harness reads the adapter's `env` (the runner) and
 * handed to the API (which seeds it) and to the hooks as `ctx.env.DEMO_SUPER_ADMIN_PASSWORD`. The
 * driver and the browser import this file too; there the value below is unused.
 */
const RUN_SEED = { DEMO_SUPER_ADMIN_PASSWORD: `audit-${randomBytes(18).toString('hex')}` };
const seedPassword = (ctx) => {
	const value = ctx.env?.DEMO_SUPER_ADMIN_PASSWORD;
	if (!value) throw new Error('no seed password in the mode environment (DEMO_SUPER_ADMIN_PASSWORD)');
	return value;
};

/**
 * The pages a person sees before signing in. Signed in, their guard sends the walk to the dashboard,
 * so the browser opens them first, signed out: each as a full page load (a query of its own before
 * the fragment), so the harness records its requests and dumps its links (under the path `/`).
 */
const SIGNED_OUT_ROUTES = [
	'/auth/login',
	'/auth/register',
	'/auth/request-password',
	'/auth/reset-password',
	'/auth/confirm-email',
	'/auth/accept-invite',
	'/auth/accept-client-invite',
	'/auth/estimate',
	'/auth/login-workspace',
	'/auth/login-magic',
	'/auth/magic-sign-in',
	'/auth/ever-id',
	'/auth/ever-id/confirm',
	'/auth/ever-id/signup',
	'/share/workspace/create',
	'/share/workspace/find',
	'/share/workspace/signin',
	'/legal/terms',
	'/legal/privacy',
	'/legal/cookies'
];

/** The route of a web app URL: its fragment without the query (`#/pages/settings`). */
const routeOf = (url) => new URL(url).hash.split('?')[0] || '/';

/**
 * A value for a route parameter that names something the seed does not have: the page still
 * renders around a "not found", which is all the walk needs (what it renders and what it calls).
 */
const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';

/** Every statistics route, with the method the settings page (or the paired Ever Teams) uses. */
const STATS_ROUTES = [
	['GET', '/api/ever-stats/status'],
	['GET', '/api/ever-stats/last'],
	['POST', '/api/ever-stats/preview'],
	['PUT', '/api/ever-stats/enabled'],
	['POST', '/api/ever-stats/send-now'],
	['POST', '/api/ever-stats/reset-identity'],
	['GET', '/api/ever-stats/state']
];

/** The modes in which the module is switched off by configuration. */
const OFF_MODES = new Set(['off', 'off_env_file', 'connect_off_sign_in_on']);

/** The mock platform, by its alias on the sealed network (the driver runs the API hooks). */
// The mock platform serves plain http on the sealed audit network only (no route out). NOSONAR
const MOCK = 'http://mock-platform:8080'; // NOSONAR

/** The mock's link code: an organization of Ever Platform the operator's organization links to. */
const MOCK_LINK_CODE = 'EVL-TEST-0000-0002';

/**
 * connect_off_sign_in_on: the Ever ID sign-in plugin on, with an issuer on an Ever host and the
 * connection off. On a self-hosted installation only the connection can enable such an issuer, so
 * the plugin must leave it unused.
 */
const SIGN_IN_ON = {
	ZITADEL_ISSUERS: 'https://auth.ever.co',
	ZITADEL_CLIENT_ID: 'gauzy-egress-audit',
	ZITADEL_CLIENT_SECRET: 'egress-audit-not-a-secret'
};

/**
 * every_trigger: Sign in with Ever ID on the connected installation.
 *
 * - `ZITADEL_CALLBACK_URL`: the Ever ID sign-in addresses the connection sends when it asks Ever
 *   Platform for this installation's sign-in client (row 14). Ever Platform takes only exact https
 *   addresses on one origin, and the audit's API answers on http://api:3000, so the callback is set
 *   the way an operator behind a proxy sets it. Nothing looks that name up: the driver, as the
 *   browser, opens the callback on the API's own address (see `throughApi`).
 * - `ZITADEL_ENABLED`: the Ever ID sign-in plugin is loaded. It has no issuer or client of its own
 *   (no `ZITADEL_ISSUERS`, `ZITADEL_CLIENT_ID` or `ZITADEL_CLIENT_SECRET`), so it uses the ones the
 *   connection hands it once the sign-in client of row 14 is ready: the mock platform's Ever ID
 *   issuer, `https://<subnet>.252:8443/idp`, and the client `inst-<installation>`.
 * - `NODE_EXTRA_CA_CERTS`: that issuer is served over https under the mock platform's TEST CA, which
 *   the harness puts beside the TEST root file. Only the API trusts it (and the driver, in its image);
 *   the CA signs for local and private addresses only.
 */
const EVER_ID_CLIENT = {
	ZITADEL_CALLBACK_URL: 'https://gauzy.example.com/api/auth/zitadel/callback',
	ZITADEL_ENABLED: 'true',
	NODE_EXTRA_CA_CERTS: '/ever-audit/mock-platform-ca.pem'
};

/** The Ever ID sign-in plugin's transaction cookie (state, nonce and PKCE verifier, from the start to the callback). */
export const EVER_ID_TRANSACTION_COOKIE = 'ever_zitadel_txn';

/**
 * The address the driver opens for a redirect: the product's own callback, named on the public
 * address of `ZITADEL_CALLBACK_URL`, on the API's address (same path and query); any other address
 * as it is.
 */
export function throughApi(url, apiBaseUrl, publicOrigin = new URL(EVER_ID_CLIENT.ZITADEL_CALLBACK_URL).origin) {
	const target = new URL(url);
	if (target.origin !== publicOrigin) return target.href;
	return new URL(`${target.pathname}${target.search}`, new URL(apiBaseUrl).origin).href;
}

/**
 * A browser's cookie jar for the API after a response: the `name=value` of each `Set-Cookie`, a
 * cookie cleared (an empty value, `Max-Age=0` or an `Expires` in the past) removed. Answers a new jar.
 */
export function carryCookies(jar, setCookies, now = Date.now()) {
	const next = new Map(jar);
	for (const header of setCookies ?? []) {
		const [pair, ...attributes] = String(header).split(';');
		const at = pair.indexOf('=');
		if (at <= 0) continue;
		const name = pair.slice(0, at).trim();
		const value = pair.slice(at + 1).trim();
		const attribute = (wanted) => {
			const found = attributes.map((a) => a.trim()).find((a) => a.toLowerCase().startsWith(`${wanted}=`));
			return found === undefined ? undefined : found.slice(wanted.length + 1).trim();
		};
		const maxAge = attribute('max-age');
		const expires = attribute('expires');
		const cleared =
			!value ||
			(maxAge !== undefined && Number(maxAge) <= 0) ||
			(maxAge === undefined && expires !== undefined && Date.parse(expires) <= now);
		if (cleared) next.delete(name);
		else next.set(name, value);
	}
	return next;
}

/** The `Cookie` header of a jar (none when it is empty). */
export const cookieHeader = (jar) => [...jar].map(([name, value]) => `${name}=${value}`).join('; ');

/**
 * A query parameter of a web app address, which routes in its fragment
 * (`http://webapp:4200/#/pages/settings/connected-identities?linked=…`): `null` when absent.
 */
export function fragmentParam(location, name) {
	const hash = new URL(location).hash;
	const at = hash.indexOf('?');
	return at < 0 ? null : new URLSearchParams(hash.slice(at + 1)).get(name);
}

/** Whether a redirect leads to a page of the web app (a route in the fragment), where a browser flow ends. */
export const isWebAppRoute = (location) => new URL(location).hash.startsWith('#/');

/**
 * Follows a browser's redirects from `url` (each request with `redirect: 'manual'`) until one leads
 * to a page of the web app, and answers that address. The API's cookies are carried from one
 * request to the next, as a browser does, and sent to the API only; the issuer is opened at its own
 * address and the product's callback on the API's (`throughApi`).
 */
export async function browse(ctx, url, maxHops = 6) {
	const api = new URL(ctx.baseUrl).origin;
	let jar = new Map();
	let next = url;
	const hops = [];
	for (let hop = 0; hop < maxHops; hop++) {
		const target = new URL(throughApi(next, ctx.baseUrl));
		const toApi = target.origin === api;
		const response = await ctx.fetch(target.href, {
			redirect: 'manual',
			headers: toApi && jar.size ? { cookie: cookieHeader(jar) } : {}
		});
		if (toApi) jar = carryCookies(jar, response.headers.getSetCookie?.() ?? []);
		// The path only: the queries carry the flow's state and codes.
		hops.push(`${target.origin}${target.pathname} ${response.status}`);
		const location = response.headers.get('location');
		if (response.status < 300 || response.status >= 400 || !location) {
			throw new Error(`the browser flow stopped without a redirect: ${hops.join(' -> ')}`);
		}
		const resolved = new URL(location, target).href;
		if (isWebAppRoute(resolved)) {
			ctx.log(`adapter: browser flow: ${hops.join(' -> ')} -> the web app's ${routeOf(resolved)}`);
			return resolved;
		}
		next = resolved;
	}
	throw new Error(`the browser flow did not reach the web app in ${maxHops} redirects: ${hops.join(' -> ')}`);
}

/** entitlement_ladder: the operator connects with the mock's code and the statistics stay off. */
const LADDER = {
	EVER_CONNECT_FEED_MODE: 'interval'
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** A JSON request to the API with the operator's bearer; answers {status, body}. */
async function api(ctx, method, path, body) {
	const response = await ctx.fetch(`${ctx.baseUrl}${path}`, {
		method,
		redirect: 'manual',
		headers: { ...ctx.auth, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
		body: body === undefined ? undefined : JSON.stringify(body)
	});
	const text = await response.text();
	let parsed = null;
	try {
		parsed = text ? JSON.parse(text) : null;
	} catch {
		parsed = null;
	}
	return { status: response.status, body: parsed, location: response.headers.get('location') };
}

/**
 * positive_lookup: the body of the operator's save of the organization's tax id, as the organization
 * form sends it. PUT /api/organization/:id validates the whole organization (UpdateOrganizationDTO:
 * the name and the currency are required) and writes only what the body carries, so the stored name
 * and currency go with the new tax id. An organization read without them is a fault of the run.
 */
export function taxIdSave(organization, taxId) {
	const { name, currency } = organization ?? {};
	if (!name || !currency)
		throw new Error(`the organization was read without its name and currency: ${JSON.stringify(organization)}`);
	return { name, currency, taxId };
}

/** A control of the mock platform (`/__mock/<path>`): what app.ever.co or Ever would do. */
async function mock(ctx, path, body) {
	const response = await ctx.fetch(`${MOCK}/__mock/${path}`, {
		method: body === undefined ? 'GET' : 'POST',
		headers: body === undefined ? {} : { 'content-type': 'application/json' },
		body: body === undefined ? undefined : JSON.stringify(body)
	});
	const parsed = await response.json().catch(() => null);
	if (response.status >= 300) throw new Error(`mock ${path} answered ${response.status} ${JSON.stringify(parsed)}`);
	return parsed;
}

/** The rows the mock platform recorded so far. */
const recordedRows = async (ctx) => (await mock(ctx, 'requests')).map((entry) => entry.row);

/** Waits until `probe` answers truthy (checked every 2 s), else fails naming `what`. */
async function until(what, probe, seconds = 180) {
	const deadline = Date.now() + seconds * 1000;
	let last;
	while (Date.now() < deadline) {
		last = await probe().catch((error) => ({ error: error.message }));
		if (last && !last.error) return last;
		await sleep(2000);
	}
	throw new Error(`${what} did not happen within ${seconds} s (last: ${JSON.stringify(last)})`);
}

/**
 * How long the browser leg's own page loads may take. The harness gives its visits ui_page_timeout_s (90 s).
 * The signed-out pages and the sign-in page are the first loads of a cold browser, and Playwright's default
 * of 30 s is too short for them on the in-cluster runners.
 */
const UI_PAGE_TIMEOUT_MS = 120_000;

/**
 * Waits until the web app serves its page. The harness waits only for the API's health, and the web app
 * image rewrites its bundles with sed before nginx starts (about 2 minutes on a fast machine, 5 on the
 * in-cluster runners), so the browser leg can start while the port still refuses connections.
 */
async function webAppServing(page, origin, ctx, seconds = 600) {
	const started = Date.now();
	await until(
		'the web app serving its page',
		async () => {
			const response = await page.request.get(`${origin}/`, { timeout: 10_000, failOnStatusCode: false });
			return response.ok() ? true : { error: `HTTP ${response.status()}` };
		},
		seconds
	);
	ctx.log(`adapter: the web app serves its page (after ${Math.round((Date.now() - started) / 1000)} s)`);
}

/** Signs in and waits until the installation is connected (EVER_CONNECT_CODE at boot); answers the context. */
async function connected(ctx) {
	const { headers, token, user } = await apiLogin(ctx);
	let session = { ...ctx, auth: { ...headers, ...(user.tenantId ? { 'tenant-id': user.tenantId } : {}) } };
	// The organization: the one the sign-in names, else the first the Super Admin is an active member of.
	const memberships = await api(
		session,
		'GET',
		`/api/user-organization?where[userId]=${user.id}&where[isActive]=true&take=20`
	);
	const candidates = [
		user.lastOrganizationId,
		organizationOf(token),
		...((memberships.body?.items ?? []).map((m) => m.organizationId) ?? [])
	].filter((id, index, all) => typeof id === 'string' && all.indexOf(id) === index);
	if (!candidates.length)
		throw new Error(`the seeded Super Admin has no organization (memberships: ${memberships.status})`);
	await until('the connection with EVER_CONNECT_CODE', async () => {
		const answers = [];
		for (const organizationId of candidates) {
			const status = await api(session, 'GET', `/api/ever-connect/status?organizationId=${organizationId}`);
			answers.push(`${organizationId}: ${status.status} ${JSON.stringify(status.body?.message ?? '')}`);
			if (status.status !== 200) continue;
			if (!status.body?.operator) throw new Error('the seeded Super Admin is not the operator');
			session.organizationId = organizationId;
			return status.body.connected ? status.body : null;
		}
		throw new Error(`no organization of the Super Admin answers the status: ${answers.join('; ')}`);
	});
	const state = await mock(session, 'state');
	session.instanceId = state.instances?.[0]?.id;
	if (!session.instanceId) throw new Error('the mock platform has no installation after the connect');
	ctx.log(`adapter: connected (instance ${session.instanceId})`);
	return session;
}

/** Each of Gauzy's own routes the ladder must leave alone, with its status. */
async function coreRoutes(session) {
	const login = await session.fetch(`${session.baseUrl}/api/auth/login`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ email: SEED_EMAIL, password: seedPassword(session) })
	});
	let answers = {
		'GET /api/health': (await api(session, 'GET', '/api/health')).status,
		'POST /api/auth/login': login.status
	};
	for (const path of [
		'/api/user/me',
		`/api/organization/${session.organizationId}`,
		`/api/organization-projects?where[organizationId]=${session.organizationId}`,
		`/api/invoices?where[organizationId]=${session.organizationId}`,
		`/api/timesheet/time-log?organizationId=${session.organizationId}`,
		`/api/organization-contact?where[organizationId]=${session.organizationId}`
	])
		answers[`GET ${path.split('?')[0]}`] = (await api(session, 'GET', path)).status;
	return answers;
}

/**
 * In the off modes a module loaded by mistake must be SEEN: its routes would answer (the public
 * state route exists with `teams` served), and with a short day and an address on the audit
 * network it would try to send within the watched window and look up a name that is not a compose
 * service. (A public address would hold it to one report a day.)
 */
const LOADED_BY_MISTAKE_WOULD_SHOW = {
	EVER_STATS_API_URL: 'https://ever-audit-sink',
	EVER_STATS_SERVES: 'gauzy,teams'
};

/**
 * loaded_off: the module is loaded and on by configuration, and the operator switches it off in
 * Settings once the API is up. Its day is 5 minutes, so the first report would fall due inside the
 * watched window (a few minutes after the switch, during the browser walk): a switch that did not
 * hold would look up `ever-audit-sink`, which is not a compose service.
 */
const LOADED_OFF = {
	EVER_STATS_API_URL: 'https://ever-audit-sink',
	EVER_STATS_SEND_INTERVAL_S: '300',
	EVER_STATS_SERVES: 'gauzy,teams'
};

/** Signs in through the API as the seeded Super Admin; answers the bearer headers and the user. */
async function apiLogin(ctx) {
	const { baseUrl, fetch } = ctx;
	const response = await fetch(`${baseUrl}/api/auth/login`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ email: SEED_EMAIL, password: seedPassword(ctx) })
	});
	if (response.status !== 200 && response.status !== 201) {
		throw new Error(`the seeded Super Admin could not sign in through the API (${response.status})`);
	}
	const body = await response.json();
	if (!body?.token) throw new Error('the API sign-in answered no token');
	return { headers: { authorization: `Bearer ${body.token}` }, user: body.user ?? {}, token: body.token };
}

/** The organization a token is scoped to (its `organizationId` claim), read without verifying it. */
function organizationOf(token) {
	try {
		const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
		return typeof payload.organizationId === 'string' ? payload.organizationId : null;
	} catch {
		return null;
	}
}

export default {
	env: {
		off: { ...LOADED_BY_MISTAKE_WOULD_SHOW, ...RUN_SEED },
		off_env_file: { ...LOADED_BY_MISTAKE_WOULD_SHOW, ...RUN_SEED },
		loaded_off: { ...LOADED_OFF, ...RUN_SEED },
		positive_stats: RUN_SEED,
		positive_connect: RUN_SEED,
		every_trigger: { ...EVER_ID_CLIENT, ...RUN_SEED },
		positive_managed: RUN_SEED,
		connect_off_sign_in_on: { ...LOADED_BY_MISTAKE_WOULD_SHOW, ...SIGN_IN_ON, ...RUN_SEED },
		entitlement_ladder: { ...LADDER, ...RUN_SEED },
		positive_lookup: { ...LADDER, ...RUN_SEED }
	},

	/**
	 * every_trigger: each trigger of every call the modules make (the statistics report, row 17,
	 * goes out by itself every 5 s). The installation connected at boot with EVER_CONNECT_CODE
	 * (rows 1, 3, 4, then 6, 7, 8, 9).
	 */
	async triggerAll(ctx) {
		const session = await connected(ctx);
		const org = session.organizationId;
		const expect = (what, answer, statuses) => {
			if (!statuses.includes(answer.status))
				throw new Error(`${what} answered ${answer.status} ${JSON.stringify(answer.body)}`);
			ctx.log(`adapter: ${what}: ${answer.status}`);
			return answer.body;
		};

		// Row 5: the operator's organization links to an Ever organization with a link code.
		const link = expect(
			'link',
			await api(session, 'POST', `/api/ever-connect/links?organizationId=${org}`, { link_code: MOCK_LINK_CODE }),
			[200, 201]
		);

		// Row 8: an on-demand refresh (304: nothing new), then a new document on the platform (200).
		expect(
			'entitlement refresh (unchanged)',
			await api(session, 'POST', `/api/ever-connect/entitlement/refresh?organizationId=${org}`),
			[200]
		);
		await mock(session, 'entitlement/reissue', { instance_id: session.instanceId });
		const refreshed = expect(
			'entitlement refresh (new document)',
			await api(session, 'POST', `/api/ever-connect/entitlement/refresh?organizationId=${org}`),
			[200]
		);
		ctx.log(`adapter: the installation's document is now seq ${refreshed?.instance?.seq}`);

		// Rows 9, 31, 11: the organization consents to the statistics link in app.ever.co; it waits
		// for the operator (read from the event feed, row 7); the operator accepts; the link goes out.
		await mock(session, 'consent', {
			instance_id: session.instanceId,
			integration: 'stats_link',
			operator_accept: 'pending'
		});
		await until('the consent waiting for the operator', async () => {
			const status = await api(session, 'GET', `/api/ever-connect/status?organizationId=${org}`);
			return (status.body?.pending_approvals ?? []).some((p) => p.key === 'stats_link') || null;
		});
		expect(
			'operator accept',
			await api(session, 'POST', '/api/ever-connect/integrations/stats_link/accept', { accepted: true }),
			[200]
		);
		await until(
			'the statistics link (row 11)',
			async () => (await recordedRows(session)).includes(11) || null,
			120
		);

		// Row 14: Sign in with Ever ID is consented for the installation in app.ever.co and waits for the
		// operator, who accepts (row 31); the connection asks for this installation's sign-in client and
		// reads it until it is ready. Ever Platform still offers ever_id_login as "coming soon"; the mock
		// lets a consent enable it, so the calls of what comes next are audited now.
		await mock(session, 'consent', {
			instance_id: session.instanceId,
			integration: 'ever_id_login',
			operator_accept: 'pending'
		});
		await until('the Sign in with Ever ID consent waiting for the operator', async () => {
			const status = await api(session, 'GET', `/api/ever-connect/status?organizationId=${org}`);
			return (status.body?.pending_approvals ?? []).some((p) => p.key === 'ever_id_login') || null;
		});
		expect(
			'operator accept (Sign in with Ever ID)',
			await api(session, 'POST', '/api/ever-connect/integrations/ever_id_login/accept', { accepted: true }),
			[200]
		);
		// Both requests of the row: the POST goes out with the accept, the GET from the identity worker
		// (5 s later, on its next pass), and the disconnect below stops that worker.
		await until(
			'the sign-in client requested and read (row 14, POST and GET)',
			async () => {
				const methods = new Set(
					(await mock(session, 'requests')).filter((entry) => entry.row === 14).map((entry) => entry.method)
				);
				return (methods.has('POST') && methods.has('GET')) || null;
			},
			120
		);

		// Row 18: "Installation address" (instance_url) is consented for the installation in app.ever.co
		// and waits for the operator, who accepts (row 31); the operator reports the address they type,
		// then withdraws it. The address is the audit's own made-up one: nothing fetches it.
		await mock(session, 'consent', {
			instance_id: session.instanceId,
			integration: 'instance_url',
			operator_accept: 'pending'
		});
		await until('the installation address consent waiting for the operator', async () => {
			const status = await api(session, 'GET', `/api/ever-connect/status?organizationId=${org}`);
			return (status.body?.pending_approvals ?? []).some((p) => p.key === 'instance_url') || null;
		});
		expect(
			'operator accept (installation address)',
			await api(session, 'POST', '/api/ever-connect/integrations/instance_url/accept', { accepted: true }),
			[200]
		);
		expect(
			'installation address reported',
			await api(session, 'PUT', '/api/ever-connect/public-url', { url: 'https://gauzy.egress-audit.example' }),
			[200]
		);
		expect('installation address withdrawn', await api(session, 'DELETE', '/api/ever-connect/public-url'), [200]);
		await until(
			'the installation address reported and withdrawn (row 18, PUT and DELETE)',
			async () => {
				const methods = new Set(
					(await mock(session, 'requests')).filter((entry) => entry.row === 18).map((entry) => entry.method)
				);
				return (methods.has('PUT') && methods.has('DELETE')) || null;
			},
			120
		);

		// Row 20: a person's deletion request arrives on the event feed (row 7) and the installation
		// answers it. No call depends on Sign in with Ever ID for this one.
		await mock(session, 'person-request', { instance_id: session.instanceId, kind: 'deletion' });
		await until(
			"the answer to a person's request (row 20)",
			async () => (await recordedRows(session)).includes(20) || null,
			120
		);

		// Rows 19 and 22 follow a sign-in with Ever ID through this installation's own sign-in client
		// (row 14). The Ever ID sign-in plugin takes that client and its issuer from the connection once
		// the client is ready: the mock platform's issuer (https on its address, under its TEST CA),
		// where the mock's configured person consents at once. The driver plays the browser.
		const { ever_id: everId } = await mock(session, 'state');
		if (!everId?.issuer)
			throw new Error(
				'the mock platform serves no Ever ID issuer (@ever-co/connect-tools 1.0.0-rc.9 or later does)'
			);
		await until(
			"Sign in with Ever ID on, with the mock platform's issuer",
			async () => {
				const config = await api(session, 'GET', '/api/auth/zitadel/config');
				return config.status === 200 && config.body?.enabled && config.body.issuer === everId.issuer
					? config.body
					: { error: `${config.status} ${JSON.stringify(config.body)}` };
			},
			60
		);

		// Row 19: the operator links their Ever ID in Settings (Connected identities): the API hands out a
		// one-time start address; the browser opens it, signs in again at the issuer (a fresh login) and
		// comes back through the callback to the confirmation, which the operator confirms. The connection
		// reports the link (the tenant is linked to an Ever organization above).
		const linkStart = expect(
			'Ever ID link started',
			await api(session, 'POST', '/api/auth/zitadel/link', {}),
			[200]
		);
		if (typeof linkStart?.url !== 'string')
			throw new Error(`the Ever ID link answered no start address: ${JSON.stringify(linkStart)}`);
		const linkLanding = await browse(session, linkStart.url);
		const linkKey = fragmentParam(linkLanding, 'linked');
		if (!linkKey)
			throw new Error(
				`the Ever ID link landed on ${routeOf(linkLanding)} (error: ${fragmentParam(linkLanding, 'error')})`
			);
		expect(
			'Ever ID link preview',
			await api(session, 'POST', '/api/auth/zitadel/link/preview', { key: linkKey }),
			[200]
		);
		expect(
			'Ever ID link confirmed',
			await api(session, 'POST', '/api/auth/zitadel/link/confirm', { key: linkKey, rows: [] }),
			[200]
		);
		await until(
			'the person link reported (row 19)',
			async () => (await recordedRows(session)).includes(19) || null,
			120
		);

		// Row 22: the person signs in with that Ever ID (signed out, from the sign-in page). The ID token
		// carries none of the platform's claims, so the sign-in asks Ever Platform about the identity, then
		// leads to the linked account's workspaces (a one-time hand-off key, not redeemed here).
		const signInLanding = await browse(session, `${session.baseUrl}/api/auth/zitadel`);
		if (routeOf(signInLanding) !== '#/auth/ever-id' || !fragmentParam(signInLanding, 'handoff')) {
			const error = fragmentParam(signInLanding, 'error');
			throw new Error(`the Ever ID sign-in landed on ${routeOf(signInLanding)} (error: ${error})`);
		}
		ctx.log("adapter: signed in with Ever ID: the linked account's workspaces");
		await until(
			'the identity resolved at sign-in (row 22)',
			async () => (await recordedRows(session)).includes(22) || null,
			60
		);

		// Row 10: switched off here, Ever Platform told.
		expect(
			'switch off',
			await api(session, 'PUT', `/api/ever-connect/integrations/stats_link?organizationId=${org}`, {
				enabled: false
			}),
			[200]
		);

		// Row 6: the heartbeat (and the status read). The connection sends its first heartbeat a minute
		// after it starts, and the switch-off above asks for one a second later — but the disconnect below
		// stops the timer, so the heartbeat has to have gone out before it. Since the harness moved to SDK
		// 1.0.0-rc.6 the steps above finish well inside that minute, and the runs that disconnected first
		// recorded every row but 6 ("row 6 was required but never called").
		await until('the heartbeat (row 6)', async () => (await recordedRows(session)).includes(6) || null, 120);

		// Row 5 (removal): unlink.
		const linkId = link?.integration_tenant_id ?? link?.integrationTenantId ?? link?.id;
		if (!linkId) throw new Error(`the link answered no id: ${JSON.stringify(Object.keys(link ?? {}))}`);
		expect(
			'unlink',
			await api(session, 'DELETE', `/api/ever-connect/links/${linkId}?organizationId=${org}`),
			[200, 204]
		);

		// Row 16: the operator disconnects.
		expect('disconnect', await api(session, 'POST', '/api/ever-connect/disconnect', { confirm: true }), [200, 201]);
		ctx.log(`adapter: rows so far: ${[...new Set(await recordedRows(session))].sort((a, b) => a - b).join(', ')}`);
	},

	/**
	 * connect_off_sign_in_on: the sign-in plugin is loaded, but the Ever issuer is not used: its
	 * public config offers no Ever ID button and a sign-in start does not redirect to an Ever host.
	 */
	async probeSignIn(ctx) {
		const config = await ctx.fetch(`${ctx.baseUrl}/api/auth/zitadel/config`);
		const body = await config.json().catch(() => null);
		ctx.log(`adapter: sign-in plugin config: ${config.status} ${JSON.stringify(body)}`);
		if (config.status !== 200)
			throw new Error(
				`the sign-in plugin is not loaded (config answered ${config.status}); this mode needs it on`
			);
		const start = await ctx.fetch(`${ctx.baseUrl}/api/auth/zitadel`, { redirect: 'manual' });
		const location = start.headers.get('location') ?? '';
		ctx.log(
			`adapter: sign-in start: ${start.status}${location ? ` to ${new URL(location, ctx.baseUrl).host}` : ''}`
		);
		if (/^https?:\/\/([^/]*\.)?ever\.co(\/|:|$)/i.test(location)) {
			throw new Error('the sign-in plugin redirected to an Ever issuer with the connection off');
		}
	},

	/**
	 * entitlement_ladder: the mock platform's clock is moved so the documents it signs are dated in
	 * the past or the future of the installation's clock. At each step the installation refreshes
	 * on demand (a new document each time) and the ladder must follow; Gauzy's own routes must answer
	 * as they did before the first step.
	 */
	async entitlementLadder(ctx) {
		const session = await connected(ctx);
		const org = session.organizationId;
		const before = await coreRoutes(session);
		ctx.log(`adapter: Gauzy's routes before: ${JSON.stringify(before)}`);
		const failing = Object.entries(before).filter(([, status]) => status < 200 || status >= 300);
		if (failing.length) {
			throw new Error(
				`Gauzy's own routes must answer before the ladder starts: ${failing.map(([route, status]) => `${route} ${status}`).join('; ')}`
			);
		}
		const realNow = () => Math.floor(Date.now() / 1000);
		const day = 86_400;
		// The mock issues documents valid for 7 days (exp = iat + 7 d) with a 30-day grace: issued 8 days
		// ago it expired a day ago (grace), issued 38 days ago it expired 31 days ago (paused).
		const LIFETIME_DAYS = 7;
		const steps = [
			{
				name: 'issued 600 s in the future (refused, the stored one kept)',
				at: () => realNow() + 600,
				ladder: 'valid',
				newSeq: false
			},
			{
				name: `issued ${LIFETIME_DAYS + 1} days ago, expired a day ago (grace)`,
				at: () => realNow() - (LIFETIME_DAYS + 1) * day,
				ladder: 'grace',
				newSeq: true
			},
			{
				name: `issued ${LIFETIME_DAYS + 31} days ago, expired 31 days ago (paused)`,
				at: () => realNow() - (LIFETIME_DAYS + 31) * day,
				ladder: 'paused',
				newSeq: true
			},
			{ name: 'issued 200 s ahead (accepted)', at: () => realNow() + 200, ladder: 'valid', newSeq: true }
		];
		let seq =
			(await api(session, 'GET', `/api/ever-connect/entitlement?organizationId=${org}`)).body?.instance?.seq ??
			null;
		if (seq === null) throw new Error('no entitlement document was stored at connect');
		for (const step of steps) {
			let refreshed;
			await mock(session, 'clock', { set: step.at() });
			try {
				await mock(session, 'entitlement/reissue', { instance_id: session.instanceId });
				refreshed = await api(session, 'POST', `/api/ever-connect/entitlement/refresh?organizationId=${org}`);
			} finally {
				// Back to real time whatever happened, so the rest of the run is recorded on the real clock.
				await mock(session, 'clock', { set: realNow() });
			}
			if (refreshed.status !== 200)
				throw new Error(
					`${step.name}: the refresh answered ${refreshed.status} ${JSON.stringify(refreshed.body)}`
				);
			const instance = refreshed.body?.instance;
			const features = Object.values(instance?.features ?? {});
			ctx.log(
				`adapter: ${step.name}: ladder ${instance?.ladder}, seq ${instance?.seq}, features on ${features.filter(Boolean).length}`
			);
			if (instance?.ladder !== step.ladder)
				throw new Error(`${step.name}: the ladder is ${instance?.ladder}, expected ${step.ladder}`);
			if (step.newSeq === (instance?.seq === seq)) {
				throw new Error(
					`${step.name}: the stored document is seq ${instance?.seq} (was ${seq}); ${step.newSeq ? 'a new one' : 'the old one'} was expected`
				);
			}
			if (step.ladder === 'paused' && features.some(Boolean))
				throw new Error(`${step.name}: a feature is still on while paused`);
			seq = instance.seq;
			const after = await coreRoutes(session);
			if (JSON.stringify(after) !== JSON.stringify(before)) {
				throw new Error(
					`${step.name}: Gauzy's own routes changed: ${JSON.stringify(before)} then ${JSON.stringify(after)}`
				);
			}
		}
		ctx.log("adapter: the ladder followed every document and Gauzy's own routes answered the same at every step");
	},

	/**
	 * positive_lookup: the counterparty check and discoverability against the mock platform. The
	 * operator's organization links to an Ever organization (row 5); its owner enables both
	 * integrations in app.ever.co (the mock's consent; the states are read, row 9); the operator
	 * checks a contact (row 13: the salt, then the query, with hashes only), saves the organization's
	 * tax id (row 12: the upload, hashes only) and switches discoverability off (row 12: the removal,
	 * then row 10). The values typed are never in a call: the mock records rows, and the audit fails
	 * on any call outside the allowed rows.
	 */
	async lookupAndDiscoverable(ctx) {
		const session = await connected(ctx);
		const org = session.organizationId;
		const expect = (what, answer, statuses) => {
			if (!statuses.includes(answer.status))
				throw new Error(`${what} answered ${answer.status} ${JSON.stringify(answer.body)}`);
			ctx.log(`adapter: ${what}: ${answer.status}`);
			return answer.body;
		};
		const callsOf = async (row, method) =>
			(await mock(session, 'requests')).filter(
				(entry) => entry.row === row && (!method || entry.method === method)
			);

		// Row 5: the operator's organization links to an Ever organization with a link code.
		expect(
			'link',
			await api(session, 'POST', `/api/ever-connect/links?organizationId=${org}`, { link_code: MOCK_LINK_CODE }),
			[200, 201]
		);

		// Before any consent the check is refused and nothing is sent for it.
		expect(
			'check before the consent',
			await api(session, 'POST', `/api/ever-connect/lookup?organizationId=${org}`, {
				items: [{ kind: 'vat', value: 'BG 123 456 789' }]
			}),
			[403]
		);
		if ((await callsOf(13)).length) throw new Error('row 13 was called before the counterparty check was enabled');

		// Row 9: the organization's owner enables both in app.ever.co; the page re-reads the states.
		for (const integration of ['counterparty_lookup', 'counterparty_discoverable']) {
			await mock(session, 'consent', { instance_id: session.instanceId, integration });
		}
		await until('both integrations enabled here', async () => {
			const rows =
				(await api(session, 'POST', `/api/ever-connect/integrations/refresh?organizationId=${org}`)).body ?? [];
			const on = (key) => rows.some((row) => row.key === key && row.state === 'enabled');
			return (on('counterparty_lookup') && on('counterparty_discoverable')) || null;
		});

		// Row 13: a contact is checked (the mock's discoverable organization has this VAT number).
		const check = expect(
			'check a contact',
			await api(session, 'POST', `/api/ever-connect/lookup?organizationId=${org}`, {
				items: [
					{ kind: 'vat', value: 'BG 123 456 789' },
					{ kind: 'email', value: 'billing@client.example' },
					{ kind: 'vat', value: '123' }
				]
			}),
			[200]
		);
		const statuses = (check?.items ?? []).map((item) => item.status);
		if (
			JSON.stringify(statuses) !== JSON.stringify(['match', 'none', 'cannot_be_checked']) ||
			check.items[0].handle !== 'acme'
		)
			throw new Error(`the check answered ${JSON.stringify(check)}`);
		if ((await callsOf(13, 'POST')).length !== 1)
			throw new Error('the check did not query Ever Platform exactly once');

		// Row 12: the organization's tax id is saved after the opt-in: its salted hash is uploaded.
		const stored = expect('read the organization', await api(session, 'GET', `/api/organization/${org}`), [200]);
		expect(
			'save the tax id',
			await api(session, 'PUT', `/api/organization/${org}`, taxIdSave(stored, 'DE 123 456 789')),
			[200]
		);
		await until(
			'the identifiers uploaded (row 12, PUT)',
			async () => (await callsOf(12, 'PUT')).length > 0 || null,
			120
		);

		// Rows 12 and 10: discoverability switched off here: the upload removed, Ever Platform told.
		expect(
			'switch discoverability off',
			await api(
				session,
				'PUT',
				`/api/ever-connect/integrations/counterparty_discoverable?organizationId=${org}`,
				{
					enabled: false
				}
			),
			[200]
		);
		await until(
			'the identifiers removed (row 12, DELETE)',
			async () => (await callsOf(12, 'DELETE')).length > 0 || null,
			120
		);
		ctx.log(`adapter: rows so far: ${[...new Set(await recordedRows(session))].sort((a, b) => a - b).join(', ')}`);
	},

	/** Ids for the browser's routes (the user, the organization, the employee): never a token. */
	async createFixtures(ctx) {
		const { user, token } = await apiLogin(ctx);
		const fixtures = {
			userId: user.id ?? UNKNOWN_ID,
			organizationId: user.lastOrganizationId ?? organizationOf(token) ?? UNKNOWN_ID,
			employeeId: user.employee?.id ?? UNKNOWN_ID
		};
		ctx.log(`adapter: fixtures for the browser: ${Object.keys(fixtures).join(', ')}`);
		return fixtures;
	},

	/** Off modes only: each statistics route, with its own method, must answer 404. */
	async openSettings({ baseUrl, mode, fetch, log }) {
		if (!OFF_MODES.has(mode)) return;
		const answers = [];
		for (const [method, path] of STATS_ROUTES) {
			const response = await fetch(`${baseUrl}${path}`, {
				method,
				redirect: 'manual',
				headers: method === 'GET' ? {} : { 'content-type': 'application/json' },
				body:
					method === 'GET'
						? undefined
						: JSON.stringify(method === 'PUT' ? { enabled: true } : { confirm: true })
			});
			answers.push({ route: `${method} ${path}`, status: response.status });
		}
		log(`adapter: ${answers.map((a) => `${a.route} ${a.status}`).join('; ')}`);
		const answered = answers.filter((a) => a.status !== 404);
		if (answered.length > 0) {
			throw new Error(
				`with the statistics off every statistics route must answer 404: ${answered.map((a) => `${a.route} ${a.status}`).join('; ')}`
			);
		}
	},

	/** loaded_off: the instance operator switches the statistics off in Settings, as a person would. */
	async prepareLoadedOff(ctx) {
		const { headers } = await apiLogin(ctx);
		const response = await ctx.fetch(`${ctx.baseUrl}/api/ever-stats/enabled`, {
			method: 'PUT',
			headers: { ...headers, 'content-type': 'application/json' },
			body: JSON.stringify({ enabled: false })
		});
		if (response.status !== 200) throw new Error(`switching the statistics off answered ${response.status}`);
		const status = await (await ctx.fetch(`${ctx.baseUrl}/api/ever-stats/status`, { headers })).json();
		if (status?.enabled !== false)
			throw new Error('the statistics still read as on after the operator switched them off');
		ctx.log('adapter: the operator switched the statistics off in Settings');
	},

	/**
	 * Browser leg: the signed-out pages first (SIGNED_OUT_ROUTES), then the real sign-in page. The web
	 * app routes in the URL fragment (`/#/auth/login`): the config says `"ui_routing": "hash"`, so
	 * `ctx.baseUrl` is the web app's address with `/#` and `ctx.baseUrl + route` opens a route. The
	 * sign-in page is `ui_sign_in_route`, and the harness faults every route that ends on it, so a
	 * walk that lost its session never passes there.
	 */
	async uiLogin(page, ctx) {
		const origin = new URL(ctx.baseUrl).origin;
		await webAppServing(page, origin, ctx);
		for (const [index, route] of SIGNED_OUT_ROUTES.entries()) {
			await page.goto(`${origin}/?signed-out=${index}#${route}`, { waitUntil: 'load', timeout: UI_PAGE_TIMEOUT_MS });
			await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {});
			await page.waitForTimeout(500);
		}
		ctx.log(`adapter: opened ${SIGNED_OUT_ROUTES.length} signed-out pages`);
		await page.goto(`${ctx.baseUrl}/auth/login`, { timeout: UI_PAGE_TIMEOUT_MS });
		try {
			await page.fill('#input-email', SEED_EMAIL, { timeout: 120_000 });
			await page.fill('#input-password', seedPassword(ctx));
			await Promise.all([
				page.waitForURL((url) => /^#\/(pages|onboarding)(\/|$)/.test(new URL(url).hash), { timeout: 120_000 }),
				page.click('form button[type=submit]')
			]);
		} catch (error) {
			// Evidence of what the browser showed instead (seed data only): a screenshot and the
			// page's route and visible text.
			await page.screenshot({ path: '/out/sign-in-failed.png', fullPage: true }).catch(() => {});
			const text = await page.evaluate(() => document.body?.innerText ?? '').catch(() => '');
			ctx.log(
				`adapter: the sign-in did not complete at ${routeOf(page.url())}; the page reads: ${text.split(/\s/).filter(Boolean).join(' ').slice(0, 300)}`
			);
			throw error;
		}
		ctx.log(`adapter: signed in, landed on ${routeOf(page.url())}`);
	},

	/** Route parameters: the seeded ids where the seed has one, an unknown id elsewhere. */
	async routeParams(ctx) {
		const f = ctx.fixtures ?? {};
		return {
			id: UNKNOWN_ID,
			employeeId: f.employeeId ?? UNKNOWN_ID,
			appointmentId: UNKNOWN_ID,
			eventId: UNKNOWN_ID,
			itemId: UNKNOWN_ID,
			itemVariantId: UNKNOWN_ID,
			pipelineId: UNKNOWN_ID,
			dealId: UNKNOWN_ID,
			integrationTenantId: UNKNOWN_ID,
			// The Asana, Linear and Trello pages of one connection (/pages/integrations/<name>/:integrationId).
			integrationId: UNKNOWN_ID,
			organizationId: f.organizationId ?? UNKNOWN_ID,
			'/pages/users/edit/:id': { id: f.userId ?? UNKNOWN_ID },
			'/pages/users/edit/:id/location': { id: f.userId ?? UNKNOWN_ID },
			'/pages/users/edit/:id/main': { id: f.userId ?? UNKNOWN_ID },
			'/pages/users/edit/:id/organizations': { id: f.userId ?? UNKNOWN_ID },
			'/pages/users/edit/:id/settings': { id: f.userId ?? UNKNOWN_ID },
			'/pages/organizations/edit/:id': { id: f.organizationId ?? UNKNOWN_ID },
			'/pages/organizations/edit/:id/main': { id: f.organizationId ?? UNKNOWN_ID },
			'/pages/organizations/edit/:id/location': { id: f.organizationId ?? UNKNOWN_ID },
			'/pages/organizations/edit/:id/settings': { id: f.organizationId ?? UNKNOWN_ID },
			'/pages/employees/edit/:id': { id: f.employeeId ?? UNKNOWN_ID },
			'/pages/employees/view/:id': { id: f.employeeId ?? UNKNOWN_ID }
		};
	}
};

// The adapter's requests are the ones Gauzy's own UI makes, so Gauzy's validation takes them (node --test).
import assert from 'node:assert/strict';
import test from 'node:test';
import {
	browse,
	carryCookies,
	cookieHeader,
	EVER_ID_TRANSACTION_COOKIE,
	fragmentParam,
	isWebAppRoute,
	taxIdSave,
	throughApi
} from './adapter.mjs';

test('positive_lookup saves the tax id as the organization form does: with the stored name and currency', () => {
	// PUT /api/organization/:id validates the whole organization (UpdateOrganizationDTO): a body with the
	// tax id alone answers 400 "currency should not be empty", "name should not be empty".
	const stored = { id: 'org-1', name: 'Acme', currency: 'EUR', taxId: null, website: 'https://acme.example' };

	assert.deepEqual(taxIdSave(stored, 'DE 123 456 789'), { name: 'Acme', currency: 'EUR', taxId: 'DE 123 456 789' });
});

test('an organization read without its name or currency is a fault of the run, not a save that answers 400', () => {
	assert.throws(() => taxIdSave({ id: 'org-1', name: 'Acme' }, 'DE 123 456 789'), /name and currency/);
	assert.throws(() => taxIdSave({ id: 'org-1', currency: 'EUR' }, 'DE 123 456 789'), /name and currency/);
	assert.throws(() => taxIdSave(null, 'DE 123 456 789'), /name and currency/);
});

// every_trigger, rows 19 and 22: the driver plays the browser of an Ever ID sign-in (adapter.mjs, browse).
const API = 'http://api:3000';
const ISSUER = 'https://10.231.7.252:8443/idp';
const CALLBACK = 'https://gauzy.example.com/api/auth/zitadel/callback';
const SETTINGS_LANDING = 'http://webapp:4200/#/pages/settings/connected-identities?linked=opaque-key-1';
const CLEARED = 'Path=/api/auth; Expires=Thu, 01 Jan 1970 00:00:00 GMT';

test("the product's callback, named on its public address, is opened on the API's; any other address as it is", () => {
	assert.equal(
		throughApi(`${CALLBACK}?code=c-1&state=s-1`, API),
		`${API}/api/auth/zitadel/callback?code=c-1&state=s-1`
	);
	const authorize = `${ISSUER}/oauth/v2/authorize?client_id=inst-1`;
	assert.equal(throughApi(authorize, API), authorize);
	const start = `${API}/api/auth/zitadel/link/start?ticket=t-1`;
	assert.equal(throughApi(start, API), start);
	// Another port, or another host under the same name, is not the callback's address.
	const otherPort = 'https://gauzy.example.com:8443/api/auth/zitadel/callback';
	assert.equal(throughApi(otherPort, API), otherPort);
	assert.equal(throughApi('https://evil.gauzy.example.com/x', API), 'https://evil.gauzy.example.com/x');
});

test('the cookie jar keeps what a response sets and drops what it clears', () => {
	const set = carryCookies(new Map(), [
		`${EVER_ID_TRANSACTION_COOKIE}=signed-txn-1; Max-Age=600; Path=/api/auth; HttpOnly; SameSite=Lax`,
		'other=1; Path=/'
	]);
	assert.equal(cookieHeader(set), `${EVER_ID_TRANSACTION_COOKIE}=signed-txn-1; other=1`);
	// Express's clearCookie: an empty value and an Expires in the past.
	const cleared = carryCookies(set, [`${EVER_ID_TRANSACTION_COOKIE}=; ${CLEARED}; HttpOnly`]);
	assert.equal(cookieHeader(cleared), 'other=1');
	assert.equal(cookieHeader(carryCookies(set, ['other=2; Max-Age=0'])), `${EVER_ID_TRANSACTION_COOKIE}=signed-txn-1`);
	assert.equal(cookieHeader(carryCookies(set, [`stale=1; ${CLEARED}`])), cookieHeader(set));
	assert.equal(cookieHeader(carryCookies(set, ['no-value-pair', '=nameless'])), cookieHeader(set));
	// A Max-Age decides over an Expires (here in the past).
	assert.equal(cookieHeader(carryCookies(new Map(), [`kept=1; Max-Age=60; ${CLEARED}`])), 'kept=1');
	// The jar passed in is left as it was.
	assert.equal(set.size, 2);
	assert.equal(cookieHeader(new Map()), '');
});

test("the web app's address names its route and parameters in the fragment", () => {
	assert.equal(fragmentParam(SETTINGS_LANDING, 'linked'), 'opaque-key-1');
	assert.equal(fragmentParam(SETTINGS_LANDING, 'error'), null);
	assert.equal(fragmentParam('http://webapp:4200/#/auth/ever-id?error=sign_in_failed', 'error'), 'sign_in_failed');
	assert.equal(fragmentParam('http://webapp:4200/?linked=not-this#/auth/ever-id', 'linked'), null);
	assert.equal(isWebAppRoute(SETTINGS_LANDING), true);
	assert.equal(isWebAppRoute(`${ISSUER}/oauth/v2/authorize?state=s-1`), false);
	assert.equal(isWebAppRoute(`${CALLBACK}?code=c-1#frag`), false);
});

/** A fetch that answers each request with the next of `answers` ({status, location?, setCookies?}) and records it. */
function scriptedFetch(answers) {
	const requests = [];
	const fetch = async (url, init = {}) => {
		requests.push({ url, cookie: init.headers?.cookie ?? null, redirect: init.redirect });
		const answer = answers.shift();
		if (!answer) throw new Error(`no answer scripted for ${url}`);
		const headers = new Headers(answer.location ? { location: answer.location } : {});
		for (const cookie of answer.setCookies ?? []) headers.append('set-cookie', cookie);
		return new Response(null, { status: answer.status, headers });
	};
	return { fetch, requests };
}

test('a browser flow follows the redirects to the web app, the transaction cookie sent back to the API only', async () => {
	const { fetch, requests } = scriptedFetch([
		{
			status: 302,
			location: `${ISSUER}/oauth/v2/authorize?client_id=inst-1&state=s-1`,
			setCookies: [`${EVER_ID_TRANSACTION_COOKIE}=txn-1; Max-Age=600; Path=/api/auth; HttpOnly; SameSite=Lax`]
		},
		{ status: 302, location: `${CALLBACK}?code=c-1&state=s-1` },
		{ status: 302, location: SETTINGS_LANDING, setCookies: [`${EVER_ID_TRANSACTION_COOKIE}=; ${CLEARED}`] }
	]);
	const logs = [];
	const ctx = { baseUrl: API, fetch, log: (line) => logs.push(line) };
	const landing = await browse(ctx, `${API}/api/auth/zitadel/link/start?ticket=t-1`);
	assert.equal(landing, SETTINGS_LANDING);
	assert.deepEqual(
		requests.map((r) => [r.url, r.cookie, r.redirect]),
		[
			[`${API}/api/auth/zitadel/link/start?ticket=t-1`, null, 'manual'],
			[`${ISSUER}/oauth/v2/authorize?client_id=inst-1&state=s-1`, null, 'manual'],
			[`${API}/api/auth/zitadel/callback?code=c-1&state=s-1`, `${EVER_ID_TRANSACTION_COOKIE}=txn-1`, 'manual']
		]
	);
	// The log names the hops by path, never the ticket, the state, the code, the cookie or the key.
	assert.equal(logs.length, 1);
	assert.doesNotMatch(logs[0], /t-1|s-1|c-1|txn-1|opaque-key-1/);
	assert.match(logs[0], /#\/pages\/settings\/connected-identities$/);
});

test('a browser flow that stops without a redirect, or never reaches the web app, fails naming its hops', async () => {
	const stopped = scriptedFetch([
		{ status: 302, location: `${ISSUER}/oauth/v2/authorize?state=s-1` },
		{ status: 400 }
	]);
	await assert.rejects(
		browse({ baseUrl: API, fetch: stopped.fetch, log: () => {} }, `${API}/api/auth/zitadel`),
		new RegExp(
			'stopped without a redirect: http://api:3000/api/auth/zitadel 302 -> ' +
				'https://10\\.231\\.7\\.252:8443/idp/oauth/v2/authorize 400$'
		)
	);
	const loop = scriptedFetch(Array.from({ length: 3 }, () => ({ status: 302, location: `${API}/api/auth/zitadel` })));
	await assert.rejects(
		browse({ baseUrl: API, fetch: loop.fetch, log: () => {} }, `${API}/api/auth/zitadel`, 3),
		/did not reach the web app in 3 redirects/
	);
});

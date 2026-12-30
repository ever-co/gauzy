/**
 * This project's Jest setup compiles without `esModuleInterop`, so the server's default import of `escape-html` would
 * be undefined here: a stand-in escapes the same characters.
 */
jest.mock('escape-html', () => ({
	__esModule: true,
	default: (value: unknown) =>
		String(value).replace(
			/[&<>"']/g,
			(character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]
		)
}));

import { BaseErrorHandler } from '../utils/base-error-handler';
import { OAuth2AuthorizationServer } from './oauth-authorization-server';
import { oAuth2ClientManager } from './oauth-client-manager';

/**
 * The consent page asks the user to allow only what a consent grants: the requested scopes the client is registered
 * for, since the consent submission keeps no other. A request naming none of them is refused before any page.
 *
 * The server is built without its constructor (which mounts the whole Express app); only the collaborators the consent
 * page and the authorization endpoint touch are provided.
 */
describe('OAuth2AuthorizationServer consent — the scopes it asks the user to allow', () => {
	const client = {
		clientId: 'acme-assistant',
		clientName: 'Acme assistant',
		clientType: 'confidential',
		scopes: ['mcp.read', 'admin-console:read'],
		redirectUris: ['https://assistant.acme.example/callback']
	};
	const params = {
		response_type: 'code',
		client_id: 'acme-assistant',
		redirect_uri: 'https://assistant.acme.example/callback',
		state: 'state-42'
	};

	function build() {
		const server = Object.create(OAuth2AuthorizationServer.prototype) as any;
		Object.assign(server, {
			config: { loginEndpoint: '/oauth2/login', authorizationEndpoint: '/oauth2/authorize' },
			errorHandler: { handleStandardError: jest.fn(), handleOAuthRedirectError: jest.fn() },
			securityLogger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }
		});
		return server;
	}

	afterEach(() => jest.restoreAllMocks());

	it('lists the requested scopes the client is registered for, and no other', () => {
		const page: string = build().generateConsentForm(
			{ ...params, scope: 'mcp.read admin-console:read admin-console:write' },
			client,
			undefined,
			'csrf-token'
		);

		const listed = [...page.matchAll(/<div class="scope-name">([^<]*)<\/div>/g)].map((match) => match[1]);

		expect(listed).toEqual(['mcp.read', 'admin-console:read']);
		expect(page).toContain(
			'Read the jobs, dead letters, workers, queues, plugins, deployment switches and settings of the installation ' +
				'you operate, and the settings hub'
		);
		expect(page).not.toContain('Run, pause and reschedule jobs');
	});

	it('says what the Hubstaff sync scopes allow, the start of runs that import time among them', () => {
		const hubstaffClient = { ...client, scopes: ['mcp.read', 'hubstaff-sync:read', 'hubstaff-sync:write'] };
		const page: string = build().generateConsentForm(
			{ ...params, scope: 'hubstaff-sync:read hubstaff-sync:write' },
			hubstaffClient,
			undefined,
			'csrf-token'
		);

		const listed = [...page.matchAll(/<div class="scope-name">([^<]*)<\/div>/g)].map((match) => match[1]);

		expect(listed).toEqual(['hubstaff-sync:read', 'hubstaff-sync:write']);
		expect(page).toContain('Read the sync runs of your Hubstaff connections');
		expect(page).toContain('Start Hubstaff sync runs, which import time into your organization, in your name');
	});

	it('says that the payroll scope reads what each employee is paid', () => {
		const payrollClient = { ...client, scopes: ['mcp.read', 'payroll:read'] };
		const page: string = build().generateConsentForm(
			{ ...params, scope: 'payroll:read' },
			payrollClient,
			undefined,
			'csrf-token'
		);

		expect(page).toContain('<div class="scope-name">payroll:read</div>');
		expect(page).toContain('Read the pay runs of your organization, with what each employee is paid');
	});

	it('says what the stock scope allows', () => {
		const page: string = build().generateConsentForm(
			{ ...params, scope: 'stock:read' },
			{ ...client, scopes: ['mcp.read', 'stock:read'] },
			undefined,
			'csrf-token'
		);

		const listed = [...page.matchAll(/<div class="scope-name">([^<]*)<\/div>/g)].map((match) => match[1]);

		expect(listed).toEqual(['stock:read']);
		expect(page).toContain(
			'Read stock levels, movements, transfers, adjustments, reservations, alert rules and counts'
		);
	});

	it('refuses with invalid_scope, before any page, a request naming no scope the client is registered for', () => {
		const server = build();
		jest.spyOn(oAuth2ClientManager, 'getClient').mockReturnValue(client as never);
		jest.spyOn(oAuth2ClientManager, 'isValidRedirectUri').mockReturnValue(true);
		const res = { send: jest.fn(), redirect: jest.fn() };

		server.handleAuthorize({ query: { ...params, scope: 'admin-console:write' }, session: {} }, res);

		expect(server.errorHandler.handleOAuthRedirectError).toHaveBeenCalledWith(
			res,
			params.redirect_uri,
			'invalid_scope',
			'No permitted scopes requested',
			undefined,
			params.state,
			params.client_id
		);
		expect(res.send).not.toHaveBeenCalled();
		expect(res.redirect).not.toHaveBeenCalled();
	});

	it('sends the refusal back to the client with its own state, and no error_uri', () => {
		// The real handler, so the redirect the client receives is checked, not the arguments: the state has to come
		// back as `state` (RFC 6749 §4.1.2.1), or a client that checks it drops the answer as a forgery.
		const server = build();
		server.errorHandler = new BaseErrorHandler({ warn: jest.fn(), error: jest.fn() } as never);
		jest.spyOn(oAuth2ClientManager, 'getClient').mockReturnValue(client as never);
		jest.spyOn(oAuth2ClientManager, 'isValidRedirectUri').mockReturnValue(true);
		const res = { send: jest.fn(), redirect: jest.fn(), setHeader: jest.fn() };

		server.handleAuthorize({ query: { ...params, scope: 'admin-console:write' }, session: {} }, res);

		expect(res.redirect).toHaveBeenCalledTimes(1);
		const [status, location] = res.redirect.mock.calls[0];
		const url = new URL(location);
		expect(status).toBe(303);
		expect(`${url.origin}${url.pathname}`).toBe(params.redirect_uri);
		expect(url.searchParams.get('error')).toBe('invalid_scope');
		expect(url.searchParams.get('state')).toBe(params.state);
		expect(url.searchParams.has('error_uri')).toBe(false);
	});
});

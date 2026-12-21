import { inspect } from 'util';
import { BadRequestException, HttpException, Logger } from '@nestjs/common';
import { AxiosError, AxiosHeaders } from 'axios';
import { throwError, of } from 'rxjs';
import { RequestContext } from '@gauzy/core';
import { HubstaffAuthorizationState, HubstaffErrorCode } from '@gauzy/contracts';
import { HubstaffService } from './hubstaff.service';
import { HubstaffBearerAccess, HubstaffCredentialService } from './hubstaff-credential.service';
import { HubstaffApiClient } from './hubstaff-api.client';
import { HubstaffWaitBudget } from './hubstaff-request-pacer';
import { describeHubstaffFailure, HubstaffRequestException } from './hubstaff-error';

/**
 * A failed call to Hubstaff carries its whole request: the bearer token in its headers, and for the token endpoint a
 * form body with the client secret, the refresh token or the authorization code. None of them may reach a log line
 * or an exception the service throws, whatever the client is finally sent.
 */
const SECRETS = {
	token: 'tok-ACCESS-0001',
	clientSecret: 'sec-CLIENT-0002',
	refreshToken: 'ref-REFRESH-0003',
	code: 'code-AUTH-0004',
	issuedAccess: 'tok-ISSUED-0005',
	issuedRefresh: 'ref-ISSUED-0006'
};

const SECRET_VALUES = Object.values(SECRETS);

/** A transport error as the HTTP client raises it: the request, its headers and its body included. */
function transportError({
	status,
	method = 'get',
	url = 'organizations?status=all',
	data
}: {
	status?: number;
	method?: string;
	url?: string;
	data?: string;
}): AxiosError {
	const headers = new AxiosHeaders({ Authorization: `Bearer ${SECRETS.token}` });
	const config = { method, url, headers, data } as never;
	const request = { _header: `${method.toUpperCase()} /${url} HTTP/1.1\r\nAuthorization: Bearer ${SECRETS.token}\r\n` };
	const response =
		status === undefined
			? undefined
			: ({
					status,
					statusText: 'Failed',
					headers: {},
					config,
					data: { error: 'invalid_grant', echoed: data }
			  } as never);

	return new AxiosError(
		status === undefined ? 'connect ECONNREFUSED' : `Request failed with status code ${status}`,
		status === undefined ? 'ECONNREFUSED' : 'ERR_BAD_REQUEST',
		config,
		request,
		response
	);
}

/** The token endpoint's form body, as the service sends it. */
const TOKEN_BODY = `grant_type=refresh_token&refresh_token=${SECRETS.refreshToken}&client_id=cid&client_secret=${SECRETS.clientSecret}&code=${SECRETS.code}`;

/** A database error the way a failed save raises it: the values it was writing in its parameters. */
function saveError(): Error {
	return Object.assign(new Error('insert into "integration_setting" failed'), {
		name: 'QueryFailedError',
		parameters: [SECRETS.issuedAccess, SECRETS.issuedRefresh, SECRETS.clientSecret]
	});
}

describe('HubstaffService — credentials never reach a log line or an exception', () => {
	let logged: unknown[][];

	beforeEach(() => {
		logged = [];
		const record = (...args: unknown[]) => {
			logged.push(args);
		};

		for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
			jest.spyOn(console, level).mockImplementation(record);
		}
		for (const level of ['log', 'warn', 'error', 'debug', 'verbose', 'fatal'] as const) {
			jest.spyOn(Logger.prototype, level).mockImplementation(record);
		}
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue('tenant-1');
	});

	afterEach(() => {
		jest.restoreAllMocks();
	});

	/** Everything that was logged, and everything the exception holds, as one searchable text. */
	function exposed(thrown: unknown): string {
		const exception =
			thrown instanceof HttpException ? [inspect(thrown.getResponse(), { depth: 12 }), String(thrown.message)] : [];

		return [
			inspect(thrown, { depth: 12, showHidden: true }),
			JSON.stringify(thrown, Object.getOwnPropertyNames(thrown ?? {})),
			...exception,
			...logged.map((args) => inspect(args, { depth: 12, showHidden: true }))
		].join('\n');
	}

	function expectNoSecret(thrown: unknown) {
		const text = exposed(thrown);

		for (const secret of SECRET_VALUES) {
			expect(text).not.toContain(secret);
		}
		expect(text).not.toMatch(/Bearer /);
		expect(text).not.toMatch(/client_secret=/);
	}

	/** A service with the collaborators each route reaches. */
	function service({
		get,
		post,
		save,
		execute,
		states = { recordAuthorization: jest.fn(async () => undefined) }
	}: {
		get?: () => unknown;
		post?: () => unknown;
		save?: () => Promise<unknown>;
		execute?: () => Promise<unknown>;
		states?: { recordAuthorization: jest.Mock };
	}) {
		const settings = [
			{ settingsName: 'client_id', settingsValue: 'cid' },
			{ settingsName: 'client_secret', settingsValue: SECRETS.clientSecret },
			{ settingsName: 'access_token', settingsValue: SECRETS.token },
			{ settingsName: 'refresh_token', settingsValue: SECRETS.refreshToken }
		].map((setting, index) => ({ ...setting, id: `setting-${index}`, tenantId: 'tenant-1', integrationId: 'integration-1' }));
		const http = { get: jest.fn(get), post: jest.fn(post) };
		const repository = {
			find: jest.fn(async () => settings.map((setting) => ({ ...setting }))),
			update: jest.fn(save ?? (async () => ({ affected: 1 }))),
			target: 'IntegrationSetting',
			manager: {
				connection: { options: { type: 'sqlite' } },
				transaction: jest.fn(async (work: (manager: object) => Promise<unknown>) => work({ getRepository: () => repository }))
			}
		};
		const integrationSettings = { typeOrmIntegrationSettingRepository: repository };
		// Waits are not slept: a retried or paced call answers at once, on a clock that moves by what it waited
		let clock = 0;

		return new HubstaffService(
			http as never,
			{ execute: jest.fn(execute) } as never,
			{} as never,
			integrationSettings as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{ findOneByOptions: jest.fn(async () => ({ id: 'integration-1' })) } as never,
			{} as never,
			new HubstaffCredentialService(http as never, integrationSettings as never),
			HubstaffApiClient.withClock(
				http as never,
				async (ms: number) => void (clock += ms),
				() => clock
			),
			{} as never,
			states as never
		);
	}

	async function failure(run: () => Promise<unknown>): Promise<unknown> {
		try {
			await run();
		} catch (error) {
			return error;
		}
		throw new Error('expected the call to fail');
	}

	it.each([401, 500])('answers a %s from the API with its status, and names only the call', async (status) => {
		const hubstaff = service({ get: () => throwError(() => transportError({ status, data: TOKEN_BODY })) });

		const thrown = await failure(() => hubstaff.fetchIntegration('organizations?status=all', SECRETS.token));

		expect(thrown).toBeInstanceOf(HubstaffRequestException);
		expect((thrown as HttpException).getStatus()).toBe(status);
		expect((thrown as HttpException).getResponse()).toMatchObject({
			hubstaff: { status, method: 'GET', path: 'organizations' }
		});
		expectNoSecret(thrown);
		expect(logged.length).toBeGreaterThan(0);
	});

	it('answers a limit that outlasts what the caller may wait with 429 and the rate-limited code, without the request', async () => {
		const hubstaff = service({ get: () => throwError(() => transportError({ status: 429, data: TOKEN_BODY })) });

		const thrown = await failure(() =>
			hubstaff.fetchIntegration('organizations?status=all', new HubstaffBearerAccess(SECRETS.token, HubstaffWaitBudget.forPage()))
		);

		expect((thrown as HttpException).getStatus()).toBe(429);
		expect((thrown as HttpException).getResponse()).toMatchObject({ code: HubstaffErrorCode.RATE_LIMITED });
		expectNoSecret(thrown);
	});

	it('answers a call that got no answer with 502, without the request', async () => {
		const hubstaff = service({ get: () => throwError(() => transportError({})) });

		const thrown = await failure(() => hubstaff.fetchIntegration('organizations', SECRETS.token));

		expect((thrown as HttpException).getStatus()).toBe(502);
		expect((thrown as HttpException).getResponse()).toMatchObject({ hubstaff: { status: 502, code: 'ECONNREFUSED' } });
		expectNoSecret(thrown);
	});

	it('keeps the credentials out of a failed list of organizations and of projects', async () => {
		const hubstaff = service({ get: () => throwError(() => transportError({ status: 401 })) });

		expectNoSecret(await failure(() => hubstaff.fetchOrganizations(SECRETS.token)));
		expectNoSecret(await failure(() => hubstaff.fetchOrganizationProjects({ organizationId: '7', token: SECRETS.token })));
	});

	it('answers a refused token refresh with 401 and the authorization-expired code, without the client secret or the refresh token', async () => {
		const hubstaff = service({
			post: () => throwError(() => transportError({ status: 401, method: 'post', url: 'https://account.example/access_tokens', data: TOKEN_BODY }))
		});

		const thrown = await failure(() => hubstaff.refreshToken('integration-1'));

		expect(thrown).toBeInstanceOf(HttpException);
		expect((thrown as HttpException).getStatus()).toBe(401);
		expect((thrown as HttpException).getResponse()).toMatchObject({ code: HubstaffErrorCode.AUTHORIZATION_EXPIRED });
		expectNoSecret(thrown);
	});

	it('answers a token refresh that got no answer with 502, naming only the call', async () => {
		const hubstaff = service({
			post: () => throwError(() => transportError({ method: 'post', url: 'https://account.example/access_tokens', data: TOKEN_BODY }))
		});

		const thrown = await failure(() => hubstaff.refreshToken('integration-1'));

		expect((thrown as HttpException).getStatus()).toBe(502);
		expect((thrown as HttpException).getResponse()).toMatchObject({
			message: 'Could not refresh the Hubstaff access token',
			hubstaff: { status: 502, method: 'POST', path: 'https://account.example/access_tokens' }
		});
		expectNoSecret(thrown);
	});

	it('answers a refresh whose save failed with 400, without the tokens it was saving', async () => {
		const hubstaff = service({
			post: () => of({ data: { access_token: SECRETS.issuedAccess, refresh_token: SECRETS.issuedRefresh } }),
			save: async () => {
				throw saveError();
			}
		});

		const thrown = await failure(() => hubstaff.refreshToken('integration-1'));

		expect((thrown as HttpException).getStatus()).toBe(400);
		expectNoSecret(thrown);
	});

	it('keeps its own message for an access token the refresh did not return', async () => {
		const hubstaff = service({ post: () => of({ data: { token_type: 'bearer' } }) });

		const thrown = await failure(() => hubstaff.refreshToken('integration-1'));

		expect(thrown).toBeInstanceOf(BadRequestException);
		expect((thrown as HttpException).message).toBe('Hubstaff did not return a valid access token');
	});

	it('answers a refused authorization-code exchange with 400, without the client secret or the code', async () => {
		const hubstaff = service({
			post: () => throwError(() => transportError({ status: 400, method: 'post', url: 'https://account.example/access_tokens', data: TOKEN_BODY }))
		});

		const thrown = await failure(() =>
			hubstaff.addIntegration({
				client_id: 'cid',
				client_secret: SECRETS.clientSecret,
				code: SECRETS.code,
				redirect_uri: 'https://app.example/hubstaff',
				organizationId: 'org-1'
			} as never)
		);

		expect((thrown as HttpException).getStatus()).toBe(400);
		expect((thrown as HttpException).getResponse()).toMatchObject({ message: 'Could not connect the Hubstaff integration' });
		expectNoSecret(thrown);
	});

	it.each([
		['wraps the database error', () => new BadRequestException(saveError())],
		// The way the integration-tenant handler reports a failed insert: the driver's message, which on some
		// dialects quotes the value of a duplicate key.
		[
			'repeats the driver’s message',
			() => new HttpException(`Failed to create integration tenant: Duplicate entry '${SECRETS.clientSecret}' for key`, 400)
		]
	])('passes on a failed save of a new connection that %s by its status only', async (_case, raise) => {
		const hubstaff = service({
			post: () => of({ data: { access_token: SECRETS.issuedAccess, refresh_token: SECRETS.issuedRefresh } }),
			execute: async () => {
				throw raise();
			}
		});

		const thrown = await failure(() =>
			hubstaff.addIntegration({
				client_id: 'cid',
				client_secret: SECRETS.clientSecret,
				code: SECRETS.code,
				redirect_uri: 'https://app.example/hubstaff',
				organizationId: 'org-1'
			} as never)
		);

		expect((thrown as HttpException).getStatus()).toBe(400);
		expect((thrown as HttpException).message).toBe('Could not connect the Hubstaff integration');
		expectNoSecret(thrown);
	});

	it('marks a connection authorized again once its new tokens are saved, and connects it if that fails', async () => {
		const connection = { id: 'connection-1', tenantId: 'tenant-1', organizationId: 'org-1' };
		const states = { recordAuthorization: jest.fn(async () => undefined) };
		const connect = () =>
			service({
				post: () => of({ data: { access_token: SECRETS.issuedAccess, refresh_token: SECRETS.issuedRefresh } }),
				execute: async () => connection,
				states
			}).addIntegration({
				client_id: 'cid',
				client_secret: SECRETS.clientSecret,
				code: SECRETS.code,
				redirect_uri: 'https://app.example/hubstaff',
				organizationId: 'org-1'
			} as never);

		expect(await connect()).toBe(connection);
		expect(states.recordAuthorization).toHaveBeenCalledWith(connection, HubstaffAuthorizationState.OK);

		states.recordAuthorization.mockRejectedValueOnce(new Error('connection lost'));
		expect(await connect()).toBe(connection);
	});

	it('describes a failure by status, method, path and code, and nothing else', () => {
		const failureOf = describeHubstaffFailure(transportError({ status: 429, url: 'projects/9?page_start_id=3' }));

		expect(failureOf).toEqual({ status: 429, method: 'GET', path: 'projects/9', code: 'ERR_BAD_REQUEST' });
		expect(describeHubstaffFailure(new Error('not a transport error'))).toEqual({ status: 502 });
		// A URL given user information keeps it out of the path.
		expect(
			describeHubstaffFailure(transportError({ status: 401, url: `https://cid:${SECRETS.clientSecret}@account.example/access_tokens?x=1` }))
				.path
		).toBe('https://account.example/access_tokens');
	});
});

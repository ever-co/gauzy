import { inspect } from 'util';
import { BadRequestException, HttpException, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { AxiosError, AxiosHeaders } from 'axios';
import { of, Subject, throwError } from 'rxjs';
import { HubstaffErrorCode, IntegrationEnum } from '@gauzy/contracts';
import { isWithinOrganizationBoundary, RequestContext } from '@gauzy/core';

// The service needs four helpers of core, not the whole of it: loading every core module made this spec take minutes.
jest.mock('@gauzy/core', () => ({
	...jest.requireActual('../../../../core/src/lib/database/lock-connection-slots'),
	IntegrationSettingService: class IntegrationSettingService {},
	isWithinOrganizationBoundary: jest.fn(() => true),
	RequestContext: { currentTenantId: () => undefined }
}));
import {
	HubstaffConnectionAccess,
	HubstaffCredentialService,
	HUBSTAFF_RENEW_BEFORE_EXPIRY_MS,
	hubstaffTokenExpiry
} from './hubstaff-credential.service';
import { HubstaffAuthorizationExpiredException, HubstaffRequestException } from './hubstaff-error';

const TENANT = 'tenant-1';
const CONNECTION = '11111111-1111-4111-8111-111111111111';

const SECRETS = {
	access: 'tok-STORED-0001',
	refresh: 'ref-STORED-0002',
	clientSecret: 'sec-CLIENT-0003',
	issuedAccess: 'tok-ISSUED-0004',
	issuedRefresh: 'ref-ISSUED-0005'
};

/** A JSON Web Token whose `exp` claim is `secondsFromNow` ahead. */
function jwtExpiringIn(secondsFromNow: number, marker = 'x'): string {
	const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
	return `${encode({ alg: 'none' })}.${encode({ exp: Math.floor(Date.now() / 1000) + secondsFromNow, marker })}.sig`;
}

/** A refused or failed call to the token endpoint, carrying its form body the way the HTTP client raises it. */
function tokenEndpointError(status?: number): AxiosError {
	const config = {
		method: 'post',
		url: 'https://account.hubstaff.com/access_tokens',
		headers: new AxiosHeaders({ 'Content-Type': 'application/x-www-form-urlencoded' }),
		data: `grant_type=refresh_token&refresh_token=${SECRETS.refresh}&client_id=cid&client_secret=${SECRETS.clientSecret}`
	} as never;
	const response =
		status === undefined
			? undefined
			: ({ status, statusText: 'Refused', headers: {}, config, data: { error: 'invalid_grant' } } as never);
	return new AxiosError(
		status === undefined ? 'connect ETIMEDOUT' : `Request failed with status code ${status}`,
		status === undefined ? 'ETIMEDOUT' : 'ERR_BAD_REQUEST',
		config,
		{},
		response
	);
}

/** The stored settings of one connection, kept in memory, with the repository calls the service makes on them. */
function storedSettings(
	values: Partial<Record<string, string>> = {},
	options: { dialect?: string; provider?: IntegrationEnum } = {}
) {
	// The provider of the connection the settings belong to
	const provider = options.provider ?? IntegrationEnum.HUBSTAFF;
	const rows = Object.entries({
		client_id: 'cid',
		client_secret: SECRETS.clientSecret,
		access_token: SECRETS.access,
		refresh_token: SECRETS.refresh,
		...values
	})
		.filter(([, value]) => value !== undefined)
		.map(([settingsName, settingsValue], index) => ({
			id: `setting-${index}`,
			integrationId: CONNECTION,
			tenantId: TENANT,
			organizationId: 'org-1',
			settingsName,
			settingsValue
		}));

	const queries: Array<[string, unknown[]]> = [];
	const runner = {
		isTransactionActive: false,
		connect: jest.fn(async () => undefined),
		startTransaction: jest.fn(async () => {
			runner.isTransactionActive = true;
		}),
		commitTransaction: jest.fn(async () => {
			runner.isTransactionActive = false;
		}),
		rollbackTransaction: jest.fn(async () => {
			runner.isTransactionActive = false;
		}),
		query: jest.fn(async (sql: string, parameters: unknown[] = []) => {
			queries.push([sql, parameters]);
			return [{ acquired: 1 }];
		}),
		release: jest.fn(async () => undefined)
	};

	const repository = {
		find: jest.fn(
			async ({ where }: { where: { integrationId: string; tenantId: string; integration?: { name: string } } }) =>
				rows
					.filter((row) => row.integrationId === where.integrationId && row.tenantId === where.tenantId)
					.filter(() => !where.integration || where.integration.name === provider)
					.map((row) => ({ ...row }))
		),
		update: jest.fn(async ({ id, tenantId }: { id: string; tenantId: string }, { settingsValue }: { settingsValue: string }) => {
			const row = rows.find((candidate) => candidate.id === id && candidate.tenantId === tenantId);
			if (row) {
				row.settingsValue = settingsValue;
			}
			return { affected: row ? 1 : 0 };
		}),
		create: jest.fn((entity: object) => entity),
		save: jest.fn(async (entity: { settingsName: string; settingsValue: string }) => {
			rows.push({ id: `setting-${rows.length}`, integrationId: CONNECTION, tenantId: TENANT, organizationId: 'org-1', ...entity });
			return entity;
		}),
		target: 'IntegrationSetting',
		manager: {
			connection: {
				options: { type: options.dialect ?? 'sqlite', poolSize: 10 },
				createQueryRunner: jest.fn(() => runner)
			},
			// A transaction over the rows in memory: a failure puts every row back as it was.
			transaction: jest.fn(async (work: (manager: object) => Promise<unknown>) => {
				const before = rows.map((row) => ({ ...row }));
				try {
					return await work({ getRepository: () => repository });
				} catch (error) {
					rows.splice(0, rows.length, ...before);
					throw error;
				}
			})
		}
	};

	const value = (name: string) => rows.find((row) => row.settingsName === name)?.settingsValue;

	return { rows, repository, runner, queries, value };
}

describe('HubstaffCredentialService', () => {
	let logged: unknown[][];

	beforeEach(() => {
		logged = [];
		const record = (...args: unknown[]) => {
			logged.push(args);
		};
		for (const level of ['log', 'warn', 'error', 'debug', 'verbose', 'fatal'] as const) {
			jest.spyOn(Logger.prototype, level).mockImplementation(record);
		}
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(TENANT);
	});

	afterEach(() => {
		jest.restoreAllMocks();
	});

	function credentials(store: ReturnType<typeof storedSettings>, post?: jest.Mock) {
		const http = { post: post ?? jest.fn(() => of({ data: { access_token: SECRETS.issuedAccess, refresh_token: SECRETS.issuedRefresh } })) };
		const service = new HubstaffCredentialService(http as never, { typeOrmIntegrationSettingRepository: store.repository } as never);
		return { service, http };
	}

	const access = () => new HubstaffConnectionAccess(CONNECTION, TENANT);

	/** A call Hubstaff refuses for `refusedToken`, and answers for any other. */
	function hubstaffCall(refusedToken?: string) {
		return jest.fn(async (token: string) => {
			if (token === refusedToken) {
				throw new HubstaffRequestException({ status: 401, method: 'GET', path: 'organizations' });
			}
			return { calledWith: token };
		});
	}

	describe('connection', () => {
		it('answers the access of a connection of the caller’s tenant', async () => {
			const { service } = credentials(storedSettings());

			await expect(service.connection(CONNECTION)).resolves.toEqual(access());
		});

		it('answers 404 for a connection of another tenant', async () => {
			const { service } = credentials(storedSettings());
			jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue('tenant-2');

			await expect(service.connection(CONNECTION)).rejects.toBeInstanceOf(NotFoundException);
		});

		it('answers 404 for a connection of another provider, and sends its token nowhere', async () => {
			const { service } = credentials(storedSettings({}, { provider: IntegrationEnum.MakeCom }));
			const call = hubstaffCall();

			await expect(service.connection(CONNECTION)).rejects.toBeInstanceOf(NotFoundException);
			await expect(service.withAccessToken(access(), call)).rejects.toBeDefined();
			expect(call).not.toHaveBeenCalled();
		});

		it('answers 404 for a connection without a stored access token', async () => {
			const { service } = credentials(storedSettings({ access_token: undefined }));

			await expect(service.connection(CONNECTION)).rejects.toBeInstanceOf(NotFoundException);
		});

		it('answers 404 for a connection of an organization outside the caller’s reach', async () => {
			const { service } = credentials(storedSettings());
			jest.mocked(isWithinOrganizationBoundary).mockReturnValueOnce(false);

			await expect(service.connection(CONNECTION)).rejects.toBeInstanceOf(NotFoundException);
			expect(isWithinOrganizationBoundary).toHaveBeenLastCalledWith('org-1');
		});
	});

	describe('withAccessToken', () => {
		it('calls Hubstaff with the stored token, and renews nothing while Hubstaff accepts it', async () => {
			const store = storedSettings();
			const { service, http } = credentials(store);
			const call = hubstaffCall();

			await expect(service.withAccessToken(access(), call)).resolves.toEqual({ calledWith: SECRETS.access });
			expect(http.post).not.toHaveBeenCalled();
		});

		it('renews a refused token, stores both rotated tokens, and calls once more with the new one', async () => {
			const store = storedSettings();
			const { service, http } = credentials(store);
			const call = hubstaffCall(SECRETS.access);

			await expect(service.withAccessToken(access(), call)).resolves.toEqual({ calledWith: SECRETS.issuedAccess });

			expect(http.post).toHaveBeenCalledTimes(1);
			expect(call).toHaveBeenCalledTimes(2);
			expect(store.value('access_token')).toBe(SECRETS.issuedAccess);
			expect(store.value('refresh_token')).toBe(SECRETS.issuedRefresh);
			// Row by row, each in its own stored setting, never the whole set written again.
			expect(store.repository.update).toHaveBeenCalledTimes(2);
			expect(store.repository.save).not.toHaveBeenCalled();
		});

		it('answers a renewed token Hubstaff refuses too with the expired code, after one more call', async () => {
			const store = storedSettings();
			const { service, http } = credentials(store);
			const call = jest.fn(async (_token: string): Promise<unknown> => {
				throw new HubstaffRequestException({ status: 401, method: 'GET', path: 'organizations' });
			});

			const thrown = await service.withAccessToken(access(), call).catch((error: unknown) => error);

			expect(thrown).toBeInstanceOf(HubstaffAuthorizationExpiredException);
			expect((thrown as HttpException).getResponse()).toMatchObject({
				code: HubstaffErrorCode.AUTHORIZATION_EXPIRED
			});
			expect(http.post).toHaveBeenCalledTimes(1);
			expect(call.mock.calls.map(([token]) => token)).toEqual([SECRETS.access, SECRETS.issuedAccess]);
			expect(JSON.stringify(logged)).not.toContain(SECRETS.issuedAccess);
		});

		it('keeps the stored refresh token when Hubstaff does not send a new one', async () => {
			const store = storedSettings();
			const { service } = credentials(store, jest.fn(() => of({ data: { access_token: SECRETS.issuedAccess } })));

			await service.withAccessToken(access(), hubstaffCall(SECRETS.access));

			expect(store.value('access_token')).toBe(SECRETS.issuedAccess);
			expect(store.value('refresh_token')).toBe(SECRETS.refresh);
		});

		it('renews a token that ends within five minutes before calling', async () => {
			const ending = jwtExpiringIn(HUBSTAFF_RENEW_BEFORE_EXPIRY_MS / 1000 - 60);
			const store = storedSettings({ access_token: ending });
			const { service, http } = credentials(store);
			const call = hubstaffCall();

			await expect(service.withAccessToken(access(), call)).resolves.toEqual({ calledWith: SECRETS.issuedAccess });
			expect(http.post).toHaveBeenCalledTimes(1);
			expect(call).toHaveBeenCalledTimes(1);
		});

		it('uses a token that ends later as it is', async () => {
			const lasting = jwtExpiringIn(3600);
			const { service, http } = credentials(storedSettings({ access_token: lasting }));

			await expect(service.withAccessToken(access(), hubstaffCall())).resolves.toEqual({ calledWith: lasting });
			expect(http.post).not.toHaveBeenCalled();
		});

		it('passes on a failure that is not a refused token, without renewing', async () => {
			const { service, http } = credentials(storedSettings());
			const failure = new HubstaffRequestException({ status: 503 });

			await expect(
				service.withAccessToken(access(), async () => {
					throw failure;
				})
			).rejects.toBe(failure);
			expect(http.post).not.toHaveBeenCalled();
		});

		it('makes one renewal for callers refused at the same moment', async () => {
			const store = storedSettings();
			const answer = new Subject<{ data: object }>();
			const { service, http } = credentials(store, jest.fn(() => answer));

			const first = service.withAccessToken(access(), hubstaffCall(SECRETS.access));
			const second = service.withAccessToken(access(), hubstaffCall(SECRETS.access));
			// Both are refused and waiting for the renewal before Hubstaff answers it.
			await new Promise((resolve) => setImmediate(resolve));
			answer.next({ data: { access_token: SECRETS.issuedAccess, refresh_token: SECRETS.issuedRefresh } });
			answer.complete();

			await expect(Promise.all([first, second])).resolves.toEqual([
				{ calledWith: SECRETS.issuedAccess },
				{ calledWith: SECRETS.issuedAccess }
			]);
			expect(http.post).toHaveBeenCalledTimes(1);
		});

		it('uses the tokens another process stored meanwhile instead of renewing again', async () => {
			// The stored token is already the renewed one when this caller, refused with the old one, gets the lock.
			const store = storedSettings({ access_token: SECRETS.issuedAccess });
			const { service, http } = credentials(store);
			let first = true;
			const call = jest.fn(async (token: string) => {
				if (first) {
					first = false;
					throw new HubstaffRequestException({ status: 401 });
				}
				return { calledWith: token };
			});
			// The caller read the old token before the other process stored the new one.
			store.repository.find.mockImplementationOnce(async () => [
				{ id: 'setting-2', integrationId: CONNECTION, tenantId: TENANT, organizationId: 'org-1', settingsName: 'access_token', settingsValue: SECRETS.access }
			]);

			await expect(service.withAccessToken(access(), call)).resolves.toEqual({ calledWith: SECRETS.issuedAccess });
			expect(http.post).not.toHaveBeenCalled();
		});

		it('takes the connection’s advisory lock on PostgreSQL while it renews', async () => {
			const store = storedSettings({}, { dialect: 'postgres' });
			const { service } = credentials(store);

			await service.withAccessToken(access(), hubstaffCall(SECRETS.access));

			expect(store.queries).toContainEqual([
				'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
				[`hubstaff-refresh:${CONNECTION}`]
			]);
			expect(store.runner.commitTransaction).toHaveBeenCalled();
			expect(store.runner.release).toHaveBeenCalled();
		});

		it('does not renew while another process holds the lock, and uses the token that process stored', async () => {
			const store = storedSettings({}, { dialect: 'postgres' });
			store.runner.query.mockImplementation(async (sql: string) => {
				if (sql.startsWith('SELECT pg_advisory_xact_lock')) {
					// The other process stores its renewed token, then this wait times out.
					store.rows.find((row) => row.settingsName === 'access_token').settingsValue = 'tok-OTHER-0006';
					throw Object.assign(new Error('canceling statement due to lock timeout'), { name: 'QueryFailedError' });
				}
				return [];
			});
			const { service, http } = credentials(store);
			const call = hubstaffCall(SECRETS.access);

			await expect(service.withAccessToken(access(), call)).resolves.toEqual({ calledWith: 'tok-OTHER-0006' });
			expect(http.post).not.toHaveBeenCalled();
			expect(store.runner.rollbackTransaction).toHaveBeenCalled();
		});

		it('answers 503 rather than renew without the lock while nothing new is stored', async () => {
			const store = storedSettings({}, { dialect: 'mysql' });
			store.runner.query.mockImplementation(async () => [{ acquired: 0 }]);
			const { service, http } = credentials(store);

			await expect(service.withAccessToken(access(), hubstaffCall(SECRETS.access))).rejects.toBeInstanceOf(
				ServiceUnavailableException
			);
			expect(http.post).not.toHaveBeenCalled();
			expect(store.value('refresh_token')).toBe(SECRETS.refresh);
			expect(store.queries.some(([sql]) => sql.startsWith('SELECT RELEASE_LOCK'))).toBe(false);
		});

		it('takes and releases the connection’s named lock on MySQL while it renews', async () => {
			const store = storedSettings({}, { dialect: 'mysql' });
			const { service } = credentials(store);

			await service.withAccessToken(access(), hubstaffCall(SECRETS.access));

			const statements = store.queries.map(([sql]) => sql);
			expect(statements.some((sql) => sql.startsWith('SELECT GET_LOCK('))).toBe(true);
			expect(store.queries).toContainEqual(['SELECT RELEASE_LOCK(?)', [`gauzy:hubstaff-refresh:${CONNECTION}`]]);
			expect(store.runner.release).toHaveBeenCalled();
		});
	});

	describe('a renewal Hubstaff refuses or cannot answer', () => {
		function exposed(thrown: unknown): string {
			return [
				inspect(thrown, { depth: 12, showHidden: true }),
				thrown instanceof HttpException ? inspect(thrown.getResponse(), { depth: 12 }) : '',
				...logged.map((args) => inspect(args, { depth: 12, showHidden: true }))
			].join('\n');
		}

		async function failure(run: () => Promise<unknown>): Promise<unknown> {
			try {
				await run();
			} catch (error) {
				return error;
			}
			throw new Error('expected the call to fail');
		}

		it.each([400, 401])('answers a refusal (%s) with 401 and the authorization-expired code, and stores nothing', async (status) => {
			const store = storedSettings();
			const { service } = credentials(store, jest.fn(() => throwError(() => tokenEndpointError(status))));

			const thrown = await failure(() => service.withAccessToken(access(), hubstaffCall(SECRETS.access)));

			expect(thrown).toBeInstanceOf(HubstaffAuthorizationExpiredException);
			expect((thrown as HttpException).getStatus()).toBe(401);
			expect((thrown as HttpException).getResponse()).toMatchObject({ code: HubstaffErrorCode.AUTHORIZATION_EXPIRED });
			expect(store.repository.update).not.toHaveBeenCalled();

			const text = exposed(thrown);
			for (const secret of Object.values(SECRETS)) {
				expect(text).not.toContain(secret);
			}
			expect(text).not.toMatch(/client_secret=/);
		});

		it('answers a connection without a refresh token with the authorization-expired code', async () => {
			const { service, http } = credentials(storedSettings({ refresh_token: undefined }));

			await expect(service.refresh(access())).rejects.toBeInstanceOf(HubstaffAuthorizationExpiredException);
			expect(http.post).not.toHaveBeenCalled();
		});

		it('answers no answer from Hubstaff with 502, not as an expired authorization', async () => {
			const { service } = credentials(storedSettings(), jest.fn(() => throwError(() => tokenEndpointError())));

			const thrown = await failure(() => service.refresh(access()));

			expect(thrown).toBeInstanceOf(HubstaffRequestException);
			expect((thrown as HttpException).getStatus()).toBe(502);
			expect(exposed(thrown)).not.toContain(SECRETS.refresh);
		});

		it('changes nothing stored when Hubstaff answers without an access token', async () => {
			const store = storedSettings();
			const { service } = credentials(store, jest.fn(() => of({ data: { token_type: 'bearer', refresh_token: SECRETS.issuedRefresh } })));

			await expect(service.refresh(access())).rejects.toBeInstanceOf(BadRequestException);
			expect(store.value('access_token')).toBe(SECRETS.access);
			expect(store.value('refresh_token')).toBe(SECRETS.refresh);
		});

		it('stores both renewed tokens together: when the second write fails, neither is changed', async () => {
			const store = storedSettings();
			const refreshRow = store.rows.find((row) => row.settingsName === 'refresh_token');
			const update = store.repository.update.getMockImplementation();
			store.repository.update.mockImplementation(async (where: { id: string; tenantId: string }, values: { settingsValue: string }) => {
				if (where.id === refreshRow.id) {
					throw Object.assign(new Error('update failed'), { name: 'QueryFailedError' });
				}
				return update(where, values);
			});
			const { service } = credentials(store);

			await expect(service.refresh(access())).rejects.toBeInstanceOf(BadRequestException);
			expect(store.repository.manager.transaction).toHaveBeenCalledTimes(1);
			expect(store.value('access_token')).toBe(SECRETS.access);
			expect(store.value('refresh_token')).toBe(SECRETS.refresh);
		});

		it('stores nothing over a connection authorized again while Hubstaff answered, using its token', async () => {
			const store = storedSettings();
			// The authorization given again replaces the settings while the renewal waits for Hubstaff
			const post = jest.fn(() => {
				const kept = store.rows.filter((row) => row.integrationId !== CONNECTION);
				const replaced = store.rows
					.filter((row) => row.integrationId === CONNECTION)
					.map((row) => ({ ...row, id: `again-${row.id}` }));
				for (const row of replaced) {
					if (row.settingsName === 'access_token') row.settingsValue = 'authorized-again-access';
					if (row.settingsName === 'refresh_token') row.settingsValue = 'authorized-again-refresh';
				}
				store.rows.splice(0, store.rows.length, ...kept, ...replaced);
				return of({ data: { access_token: SECRETS.issuedAccess, refresh_token: SECRETS.issuedRefresh } });
			});
			const { service } = credentials(store, post);
			const call = hubstaffCall(SECRETS.access);

			await expect(service.withAccessToken(access(), call)).resolves.toEqual({
				calledWith: 'authorized-again-access'
			});
			expect(store.value('access_token')).toBe('authorized-again-access');
			expect(store.value('refresh_token')).toBe('authorized-again-refresh');
			expect(store.repository.save).not.toHaveBeenCalled();
		});

		it('answers a failed save with 400, without the tokens it was saving', async () => {
			const store = storedSettings();
			store.repository.update.mockImplementation(async () => {
				throw Object.assign(new Error('update failed'), { name: 'QueryFailedError', parameters: [SECRETS.issuedAccess] });
			});
			const { service } = credentials(store);

			const thrown = await failure(() => service.refresh(access()));

			expect((thrown as HttpException).getStatus()).toBe(400);
			expect(exposed(thrown)).not.toContain(SECRETS.issuedAccess);
		});
	});

	describe('refresh', () => {
		it('renews now and answers the access token and its metadata, never the refresh token', async () => {
			const { service } = credentials(
				storedSettings(),
				jest.fn(() =>
					of({ data: { access_token: SECRETS.issuedAccess, refresh_token: SECRETS.issuedRefresh, token_type: 'bearer', expires_in: 86400 } })
				)
			);

			await expect(service.refresh(access())).resolves.toEqual({
				access_token: SECRETS.issuedAccess,
				token_type: 'bearer',
				expires_in: 86400
			});
		});
	});

	describe('hubstaffTokenExpiry', () => {
		it('reads the expiry of a JSON Web Token', () => {
			const token = jwtExpiringIn(120);
			const expiry = hubstaffTokenExpiry(token);

			expect(expiry).toBeInstanceOf(Date);
			expect(Math.abs((expiry as Date).getTime() - (Date.now() + 120_000))).toBeLessThan(2_000);
		});

		it.each(['opaque-token', 'a.b', 'a.!!!.c', ''])('says nothing for %p', (token) => {
			expect(hubstaffTokenExpiry(token)).toBeUndefined();
		});
	});
});

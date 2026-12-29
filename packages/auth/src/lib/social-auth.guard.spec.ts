import { AddressInfo } from 'node:net';
import { Controller, Get, INestApplication, Type, UseGuards } from '@nestjs/common';
import { HttpModule } from '@nestjs/axios';
import { AuthGuard } from '@nestjs/passport';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { FeatureFlagEnabledGuard } from '@gauzy/common';
import { ConfigModule, environment } from '@gauzy/config';
import { Auth0Controller, Auth0Strategy } from './auth0';
import { FacebookController, FacebookStrategy } from './facebook';
import { GithubController, GithubStrategy } from './github';
import { GoogleController, GoogleStrategy } from './google';
import { LinkedinController, LinkedinStrategy } from './linkedin';
import { MicrosoftController, MicrosoftStrategy } from './microsoft';
import { OidcTransactionService } from './oidc/oidc-transaction.service';
import { SocialAuthService } from './social-auth.service';
import { TwitterController, TwitterStrategy } from './twitter';

// The first use of `jose` (an ES module that ts-jest compiles on load) can take longer than Jest's 5 s default.
jest.setTimeout(60_000);

const CHECKED: Array<[string, Type]> = [
	['google', GoogleStrategy],
	['github', GithubStrategy],
	['facebook', FacebookStrategy],
	['linkedin', LinkedinStrategy],
	['microsoft', MicrosoftStrategy]
];
const PROVIDERS = CHECKED.map(([provider]) => provider);

/** The same start route behind Passport's own guard: what `/auth/<provider>` answered before the option existed. */
function plainStart(provider: string): Type {
	@UseGuards(AuthGuard(provider))
	@Controller('/plain')
	class PlainController {
		@Get(`/${provider}`)
		start() {}
	}
	return PlainController;
}

class SignInService extends SocialAuthService {
	override validateOAuthLoginEmail(emails: any): any {
		const success = emails.length > 0;
		return { success, authData: { jwt: success ? 'the-jwt' : null, userId: success ? 'user-1' : null } };
	}
}

const SIGNED_IN = expect.stringMatching(/#\/sign-in\/success\?jwt=the-jwt&userId=user-1$/);
const SENT_BACK = expect.stringMatching(/#\/auth\/register$/);

describe('SocialAuthGuard', () => {
	let app: INestApplication;
	let api: string;
	/** The code exchange of every provider: reached only when Passport takes the callback. */
	const exchange = jest.fn();

	const { API_BASE_URL } = process.env;

	beforeAll(async () => {
		// The strategies build their callback URL from it
		process.env.API_BASE_URL = 'http://localhost:3000';
		const module = await Test.createTestingModule({
			imports: [ConfigModule, HttpModule],
			controllers: [
				GoogleController,
				GithubController,
				FacebookController,
				LinkedinController,
				MicrosoftController,
				Auth0Controller,
				TwitterController,
				...PROVIDERS.map(plainStart)
			],
			providers: [
				...CHECKED.map(([, strategy]) => strategy),
				Auth0Strategy,
				TwitterStrategy,
				{ provide: SocialAuthService, useClass: SignInService }
			]
		})
			.overrideGuard(FeatureFlagEnabledGuard)
			.useValue({ canActivate: () => true })
			.compile();

		for (const strategy of [...CHECKED.map(([, type]) => type), Auth0Strategy, TwitterStrategy]) {
			const instance: any = module.get(strategy);
			const client = instance._oauth2 ?? instance._oauth;
			client.getOAuthAccessToken = (...args: any[]) => {
				exchange();
				args[args.length - 1](null, 'access-token', 'refresh-token', {});
			};
			instance._loadUserProfile = (...args: any[]) => args[args.length - 1](null, {});
			instance.validate = async () => ({ emails: [{ value: 'marie@example.com', verified: true }] });
		}

		const express = module.createNestApplication<NestExpressApplication>();
		// As the API reads a query string
		express.set('query parser', 'extended');
		app = express;
		app.setGlobalPrefix('api');
		// A browser the API holds no session of
		app.use((request: any, _response: unknown, next: () => void) => {
			request.session = {};
			next();
		});
		await app.listen(0, '127.0.0.1');
		api = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}/api`;
	});

	afterAll(async () => {
		if (API_BASE_URL === undefined) {
			delete process.env.API_BASE_URL;
		} else {
			process.env.API_BASE_URL = API_BASE_URL;
		}
		await app?.close();
	});

	beforeEach(() => exchange.mockClear());

	afterEach(() => jest.restoreAllMocks());

	function switchCheck(on: boolean) {
		(environment as { socialAuthStateCheck?: boolean }).socialAuthStateCheck = on;
	}

	afterAll(() => switchCheck(false));

	async function get(path: string, cookie = '') {
		const response = await fetch(`${api}${path}`, { redirect: 'manual', headers: cookie ? { cookie } : {} });
		const { date, etag, ...headers } = Object.fromEntries(response.headers);
		return { status: response.status, headers, body: await response.text(), cookies: response.headers.getSetCookie() };
	}

	/** Starts a sign-in as a browser does: the cookie it keeps, and the state the provider sends back. */
	async function start(provider: string) {
		const answer = await get(`/auth/${provider}`);
		const [setCookie = ''] = answer.cookies;
		const state = new URL(answer.headers['location']).searchParams.get('state') ?? '';
		return { answer, setCookie, cookie: setCookie.split(';')[0], state };
	}

	describe.each(PROVIDERS)('%s, with the check off', (provider) => {
		beforeEach(() => switchCheck(false));

		it('starts exactly as the plain guard does: no state, no cookie', async () => {
			const answer = await get(`/auth/${provider}`);

			expect(answer).toEqual(await get(`/plain/${provider}`));
			expect(answer.status).toBe(302);
			expect(answer.cookies).toEqual([]);
			expect(new URL(answer.headers['location']).searchParams.has('state')).toBe(false);
		});

		it.each(['?code=a-code', '?code=a-code&state=anything'])('completes a callback with %s', async (query) => {
			const answer = await get(`/auth/${provider}/callback${query}`);

			expect(answer).toMatchObject({ status: 302, headers: { location: SIGNED_IN }, cookies: [] });
		});

		it('refuses a sign-in the person cancelled as before', async () => {
			expect((await get(`/auth/${provider}/callback?error=access_denied`)).status).toBe(401);
		});
	});

	describe.each(PROVIDERS)('%s, with the check on', (provider) => {
		beforeEach(() => switchCheck(true));

		async function expectSentBack(path: string, cookie?: string) {
			const answer = await get(path, cookie);

			expect(answer).toMatchObject({ status: 302, headers: { location: SENT_BACK } });
			expect(exchange).not.toHaveBeenCalled();
		}

		it('adds a state to the start, and keeps it in a short-lived cookie scripts cannot read', async () => {
			const { answer, setCookie, state } = await start(provider);
			const location = new URL(answer.headers['location']);
			location.searchParams.delete('state');
			const plain = new URL((await get(`/plain/${provider}`)).headers['location']);

			expect(state).toHaveLength(43);
			expect(Object.fromEntries(location.searchParams)).toEqual(Object.fromEntries(plain.searchParams));
			expect(setCookie).toMatch(/; Max-Age=600;.*HttpOnly; SameSite=Lax$/);
			expect(setCookie).not.toContain(state);
		});

		it('completes in the browser that started it, and forgets the cookie', async () => {
			const { cookie, state } = await start(provider);

			const answer = await get(`/auth/${provider}/callback?code=a-code&state=${state}`, cookie);

			expect(answer).toMatchObject({ status: 302, headers: { location: SIGNED_IN } });
			expect(exchange).toHaveBeenCalledTimes(1);
			expect(answer.cookies).toEqual([expect.stringMatching(/=; .*Expires=Thu, 01 Jan 1970/)]);
		});

		it('sends back a callback without its state', async () => {
			const { cookie } = await start(provider);

			await expectSentBack(`/auth/${provider}/callback?code=a-code`, cookie);
		});

		it('sends back a callback with the state of another sign-in', async () => {
			const { cookie } = await start(provider);
			const other = await start(provider);

			await expectSentBack(`/auth/${provider}/callback?code=a-code&state=${other.state}`, cookie);
		});

		it('sends back a callback another browser started, however its address is written', async () => {
			const { state } = await start(provider);

			await expectSentBack(`/auth/${provider}/callback?code=a-code&state=${state}`);
			await expectSentBack(`/auth/${provider}/CALLBACK/?code[]=a-code&state[]=${state}`);
		});

		it('sends back a callback that comes after the cookie expired', async () => {
			const { cookie, state } = await start(provider);
			const later = Date.now() + 11 * 60 * 1000;
			jest.spyOn(OidcTransactionService.prototype as any, 'now').mockReturnValue(later);

			await expectSentBack(`/auth/${provider}/callback?code=a-code&state=${state}`, cookie);
		});

		it('sends back a callback played a second time, even with the cookie kept', async () => {
			const { cookie, state } = await start(provider);
			const callback = `/auth/${provider}/callback?code=a-code&state=${state}`;
			await get(callback, cookie);
			exchange.mockClear();

			await expectSentBack(callback, cookie);
		});
	});

	it('marks the cookie Secure where the API is served over https', async () => {
		switchCheck(true);
		expect((await start('google')).setCookie).not.toContain('Secure');

		jest.replaceProperty(environment, 'baseUrl', 'https://api.example.com');
		expect((await start('google')).setCookie).toContain('; Secure');
	});

	describe.each([true, false])('with the check %s', (on) => {
		it.each(['auth0/callback?code=a-code&state=foreign', 'twitter/callback?oauth_token=foreign&oauth_verifier=v'])(
			'%s is refused by the strategy itself when this browser did not start it',
			async (callback) => {
				switchCheck(on);

				const answer = await get(`/auth/${callback}`);

				expect(answer.status).toBeGreaterThanOrEqual(400);
				expect(exchange).not.toHaveBeenCalled();
			}
		);
	});
});

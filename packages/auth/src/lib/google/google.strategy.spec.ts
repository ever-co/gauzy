import { ConfigService } from '@nestjs/config';
import { GoogleStrategy, parseGoogleConfig } from './google.strategy';

/**
 * Google sign-in delegates to Google's OAuth 2.0 / OpenID Connect endpoints, unless Mockatoo's
 * opt-in mock (MOCKATOO_OAUTH=true outside production) redirects them to its hosted mock provider.
 */
describe('GoogleStrategy', () => {
	const configService = { get: () => undefined } as unknown as ConfigService;

	const MOCKATOO_URL = 'https://app.mockatoo.globalunderdog.com';

	/** Runs `run` with exactly the given values for the variables the Mockatoo gate reads, restoring the rest afterwards. */
	const withMockatooEnv = (
		env: { NODE_ENV?: string; MOCKATOO_OAUTH?: string; MOCKATOO_URL?: string },
		run: () => void
	): void => {
		const restore = {
			NODE_ENV: process.env.NODE_ENV,
			MOCKATOO_OAUTH: process.env.MOCKATOO_OAUTH,
			MOCKATOO_URL: process.env.MOCKATOO_URL
		};
		for (const [key, value] of Object.entries(env)) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
		try {
			run();
		} finally {
			for (const [key, value] of Object.entries(restore)) {
				if (value === undefined) delete process.env[key];
				else process.env[key] = value;
			}
		}
	};

	describe('parseGoogleConfig', () => {
		it('defaults to "disabled" credentials and Google endpoints when Google is not configured', () => {
			withMockatooEnv({ NODE_ENV: 'test', MOCKATOO_OAUTH: undefined }, () => {
				const config = parseGoogleConfig(configService);
				expect(config.clientID).toBe('disabled');
				expect(config.clientSecret).toBe('disabled');
				expect(config.authorizationURL).toBeUndefined();
				expect(config.userProfileURL).toBeUndefined();
			});
		});

		it('redirects authorize, token and userinfo to Mockatoo and uses the shared client when opted in outside production', () => {
			withMockatooEnv({ NODE_ENV: 'test', MOCKATOO_OAUTH: 'true' }, () => {
				expect(parseGoogleConfig(configService)).toEqual(
					expect.objectContaining({
						clientID: 'mockatoo',
						clientSecret: 'mockatoo-secret',
						authorizationURL: `${MOCKATOO_URL}/google/o/oauth2/v2/auth`,
						tokenURL: `${MOCKATOO_URL}/google/token`,
						userProfileURL: `${MOCKATOO_URL}/google/v1/userinfo`
					})
				);
			});
		});

		it('honors MOCKATOO_URL as the mock origin', () => {
			withMockatooEnv({ NODE_ENV: 'test', MOCKATOO_OAUTH: 'true', MOCKATOO_URL: 'http://localhost:8080' }, () => {
				expect(parseGoogleConfig(configService).tokenURL).toBe('http://localhost:8080/google/token');
			});
		});

		it('is refused in production even when opted in', () => {
			withMockatooEnv({ NODE_ENV: 'production', MOCKATOO_OAUTH: 'true' }, () => {
				const config = parseGoogleConfig(configService);
				expect(config.clientID).toBe('disabled');
				expect(config.authorizationURL).toBeUndefined();
			});
		});

		it('keeps the app callback route, which Mockatoo redirects back to', () => {
			withMockatooEnv({ NODE_ENV: 'test', MOCKATOO_OAUTH: 'true' }, () => {
				expect(parseGoogleConfig(configService).callbackURL).toBe(
					'http://localhost:3000/api/auth/google/callback'
				);
			});
		});
	});

	describe('passport wiring', () => {
		it('sends the passport-google-oauth20 profile request to Mockatoo userinfo in its OpenID Connect format', () => {
			withMockatooEnv({ NODE_ENV: 'test', MOCKATOO_OAUTH: 'true' }, () => {
				const strategy = new GoogleStrategy(configService);
				expect((strategy as any)._userProfileURL).toBe(`${MOCKATOO_URL}/google/v1/userinfo`);
				// The /userinfo suffix selects the OpenID Connect profile parser, whose givenName/familyName
				// shape is what validate() destructures.
				expect((strategy as any)._userProfileFormat).toBe('openid');
			});
		});
	});
});

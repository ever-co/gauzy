import { ConfigService } from '@nestjs/config';
import { Injectable } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { Strategy, StrategyOptionsWithRequest } from 'passport-google-oauth20';

@Injectable()
export class GoogleStrategy extends PassportStrategy(Strategy, 'google') {
	constructor(protected readonly configService: ConfigService) {
		super(parseGoogleConfig(configService));
	}

	/**
	 * Validates the OAuth profile and constructs a simplified user object.
	 *
	 * @param request - The incoming request object.
	 * @param accessToken - The OAuth access token.
	 * @param refreshToken - The OAuth refresh token.
	 * @param profile - The user profile provided by the OAuth provider.
	 *
	 * Passport contract (`@nestjs/passport`'s `PassportStrategy` mixin): the returned value is the user and a
	 * thrown error is the error; the mixin reports either one to passport's `done` exactly once, so this
	 * method never calls `done` itself (doing both reported every sign-in twice: a success, then a failure).
	 *
	 * @returns The user object built from the profile.
	 */
	async validate(request: any, accessToken: string, refreshToken: string, profile: any) {
		try {
			// Destructure name, emails, and photos from the profile with default values.
			const { name, emails, photos } = profile;
			const { givenName, familyName } = name;

			// Safely extract the first photo as the picture if available.
			const picture = Array.isArray(photos) && photos.length > 0 ? photos[0] : null;

			// Construct a user object with the necessary properties.
			const user = {
				emails,
				firstName: givenName,
				lastName: familyName,
				picture,
				accessToken
			};

			// The returned user is what passport authenticates.
			return user;
		} catch (error) {
			// The thrown error is what passport reports as the authentication failure.
			console.error('Error during Google OAuth validation:', error);
			throw error;
		}
	}
}

/**
 * Mockatoo (https://mockatoo.globalunderdog.com) mocks Google's sign-in for local development, CI and
 * e2e tests. It is opt-in per environment and always refused in production.
 */
const isMockatooOAuthEnabled = (): boolean =>
	process.env.NODE_ENV !== 'production' && process.env.MOCKATOO_OAUTH === 'true';

/** Mockatoo's origin; MOCKATOO_URL overrides the hosted service, e.g. to point at a local mock. */
const mockatooUrl = (): string => process.env.MOCKATOO_URL || 'https://app.mockatoo.globalunderdog.com';

/** Mockatoo's shared client, standing in for a registered Google Cloud OAuth client. */
const MOCKATOO_CLIENT_ID = 'mockatoo';
const MOCKATOO_CLIENT_SECRET = 'mockatoo-secret';

/**
 * Parses the Google OAuth configuration using the provided ConfigService.
 *
 * Retrieves the Google client ID, client secret, and callback URL from the configuration.
 * If any required configuration is missing, a warning is logged and default values are applied.
 *
 * When Mockatoo OAuth is opted in outside production (MOCKATOO_OAUTH=true), the endpoints are
 * redirected to Mockatoo's Google provider (published by its OIDC discovery document at
 * `<MOCKATOO_URL>/google/.well-known/openid-configuration`) and the shared mock client is used.
 *
 * @param configService - An instance of ConfigService to access application configuration.
 * @returns An object containing the Google OAuth configuration parameters.
 */
export const parseGoogleConfig = (configService: ConfigService): StrategyOptionsWithRequest => {
	const { clientId, clientSecret, callbackURL } = {
		// Retrieve the Google client ID from the configuration.
		clientId: configService.get<string>('google.clientId'),
		// Retrieve the Google client Secret from the configuration.
		clientSecret: configService.get<string>('google.clientSecret'),
		// Retrieve the callback URL from the configuration.
		callbackURL: configService.get<string>('google.callbackURL')
	};

	// The app's own callback route is the same for Google and for Mockatoo.
	const callbackUrl =
		callbackURL || `${process.env.API_BASE_URL ?? 'http://localhost:3000'}/api/auth/google/callback`;

	// Mockatoo's Google endpoints are fixed paths under its /google issuer; discovery cannot be fetched
	// from the strategy constructor, so the documented endpoints are used directly. The userinfo path
	// ends in /userinfo, which passport-google-oauth20 recognizes as its OpenID Connect profile format.
	if (isMockatooOAuthEnabled()) {
		const url = mockatooUrl();
		return {
			clientID: MOCKATOO_CLIENT_ID,
			clientSecret: MOCKATOO_CLIENT_SECRET,
			callbackURL: callbackUrl,
			passReqToCallback: true,
			scope: ['email', 'profile'],
			authorizationURL: `${url}/google/o/oauth2/v2/auth`,
			tokenURL: `${url}/google/token`,
			userProfileURL: `${url}/google/v1/userinfo`
		};
	}

	// Log a warning if any of the required configuration values are missing.
	if (!clientId || !clientSecret || !callbackURL) {
		console.warn('⚠️ Google OAuth configuration is incomplete. Defaulting to "disabled".');
	}

	// Return the Google OAuth configuration object.
	return {
		// Use the retrieved clientID, or default to 'disabled' if not provided.
		clientID: clientId || 'disabled',
		// Use the retrieved clientSecret, or default to 'disabled' if not provided.
		clientSecret: clientSecret || 'disabled',
		// Use the retrieved callbackURL, or default to the API_BASE_URL (or localhost) plus the callback path.
		callbackURL: callbackUrl,
		// Include the request object in the callback.
		passReqToCallback: true,
		// Specify the scope for Google OAuth (request email and profile information).
		scope: ['email', 'profile']
	};
};

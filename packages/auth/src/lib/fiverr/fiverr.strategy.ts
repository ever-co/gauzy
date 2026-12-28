import { Injectable } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { Strategy, StrategyOptionsWithRequest } from 'passport-google-oauth20';
import passport from 'passport';
import { ConfigService } from '@gauzy/config';

@Injectable()
export class FiverrStrategy extends PassportStrategy(Strategy, 'fiverr') {
	constructor(readonly configService: ConfigService) {
		super(parseFiverrConfig(configService));
	}

	/**
	 * Validates and extracts user information from Fiverr's OAuth profile.
	 *
	 * @param {any} profile - The user profile returned by Fiverr.
	 * @param {Function} done - The callback function to complete authentication.
	 */
	async validate(profile: any, done: (error: any, user?: any) => void) {
		try {
			// Ensure session strategy exists before modifying
			if (passport['_strategies'].session) {
				passport['_strategies'].session.role_name = '';
			}

			const { emails } = profile || {};
			const user = { emails };

			done(null, user);
		} catch (error) {
			console.error('Fiverr OAuth validation error:', error);
			done(error, false);
		}
	}
}

/**
 * Retrieves the configuration for the Fiverr OAuth strategy.
 *
 * @param {ConfigService} configService - The configuration service instance.
 * @returns {StrategyOptionsWithRequest} - The configuration object for Fiverr authentication.
 */
export const parseFiverrConfig = (configService: ConfigService): StrategyOptionsWithRequest => {
	// Retrieve Fiverr configuration from the environment
	const fiverrConfig = configService.get('fiverrConfig');
	// Retrieve API base URL
	const { baseUrl } = configService.apiConfigOptions;

	// Validate required Fiverr configurations
	if (!fiverrConfig?.clientId || !fiverrConfig?.clientSecret) {
		console.warn('⚠️ Fiverr authentication configuration is incomplete. Defaulting to "disabled".');
	}

	return {
		clientID: fiverrConfig?.clientId ?? 'disabled',
		clientSecret: fiverrConfig?.clientSecret ?? 'disabled',
		callbackURL: `${baseUrl ?? 'http://localhost:3000'}/api/auth/fiverr/callback`, // Ensure a fallback URL
		passReqToCallback: true // Important for strategies expecting req
	};
};

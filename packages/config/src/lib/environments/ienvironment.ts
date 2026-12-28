// Modified code from https://github.com/xmlking/ngx-starter-kit.
// MIT License, see https://github.com/xmlking/ngx-starter-kit/blob/develop/LICENSE
// Copyright (c) 2018 Sumanth Chinthagunta

import {
	IActivepiecesConfig,
	IAppIntegrationConfig,
	IAuth0Config,
	IAwsConfig,
	ICloudinaryConfig,
	IFiverrConfig,
	IGithubIntegrationConfig,
	IHubstaffConfig,
	IJitsuConfig,
	ISMTPConfig,
	ISimConfig,
	IUnleashConfig,
	IUpworkConfig,
	IWasabiConfig,
	IJiraIntegrationConfig,
	IDigitalOceanConfig,
	IMakeComConfig,
	IPosthogConfig,
	IZapierConfig
} from '@gauzy/common';
import { FileStorageProviderEnum } from '@gauzy/contracts';
import { IAuthSwitches } from './auth-switches.helper';
import { ISocialAuthClientsConfig } from './social-auth.helper';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

/**
 * environment variables that goes into process.env
 */
export interface Env {
	LOG_LEVEL?: LogLevel;
	[key: string]: string;
}

export interface FileSystem {
	name: FileStorageProviderEnum;
}

export interface IGauzyFeatures {
	[key: string]: boolean;
}

export interface IDemoCredential {
	readonly superAdminEmail?: string;
	readonly superAdminPassword?: string;
	readonly adminEmail?: string;
	readonly adminPassword?: string;
	readonly employeeEmail?: string;
	readonly employeePassword?: string;
}

/**
 * Server Environment
 */
export interface IEnvironment {
	port: number | string;
	host: string;
	baseUrl: string;
	clientBaseUrl: string;

	production: boolean;
	envName: string;

	env?: Env;

	EXPRESS_SESSION_SECRET: string;
	USER_PASSWORD_BCRYPT_SALT_ROUNDS?: number;

	JWT_SECRET?: string;
	JWT_TOKEN_EXPIRATION_TIME?: number;

	/**
	 * JWT refresh token Options
	 */
	JWT_REFRESH_TOKEN_SECRET?: string;
	JWT_REFRESH_TOKEN_EXPIRATION_TIME?: number;

	/**
	 * Email verification options
	 */
	JWT_VERIFICATION_TOKEN_SECRET?: string;
	JWT_VERIFICATION_TOKEN_EXPIRATION_TIME?: number;

	/**
	 * Password Less Authentication Configuration
	 */
	MAGIC_CODE_EXPIRATION_TIME?: number;

	/** Organization Team Join Request Configuration */
	TEAM_JOIN_REQUEST_EXPIRATION_TIME?: number;

	/**
	 * Throttler (Rate Limiting) Options
	 */
	THROTTLE_ENABLED?: boolean;
	THROTTLE_TTL?: number;
	THROTTLE_LIMIT?: number;

	/**
	 * Whether the deployment sits behind Cloudflare, so the `CF-Connecting-IP` request header may be
	 * used as the rate-limit bucket key. OFF unless explicitly enabled: the header is client-writable
	 * on any deployment Cloudflare does not front, and trusting it lets an attacker mint a fresh
	 * throttle bucket per request (GHSA-86mw-2crg-vmhc).
	 */
	THROTTLE_TRUST_CF_CONNECTING_IP?: boolean;

	/**
	 * Secret shared with the Ever Teams server (the same value on both sides, at least 32 characters).
	 * With it, the Ever Teams server forwards the browser's address on its calls to this API
	 * (`X-Ever-Client-IP`, signed with an HMAC in `X-Ever-Client-IP-Timestamp` /
	 * `X-Ever-Client-IP-Signature`), and per-client limits (anonymous routes, sign-in attempts) count
	 * that address instead of the Ever Teams server's. Unset, blank or shorter: the headers are ignored.
	 */
	EVER_TEAMS_CLIENT_IP_SECRET?: string;

	/**
	 * Identifier-scoped brute-force control. Counts consecutive authentication failures per account
	 * identifier (not per IP), so rotating source addresses does not reset the counter.
	 */
	AUTH_MAX_FAILED_ATTEMPTS?: number;
	AUTH_LOCKOUT_SECONDS?: number;

	fileSystem: FileSystem;
	awsConfig?: IAwsConfig;
	wasabi?: IWasabiConfig;
	cloudinary?: ICloudinaryConfig;
	digitalOcean?: IDigitalOceanConfig;
	github: IGithubIntegrationConfig /** Github Configuration */;
	/** OAuth clients accepted by the email-based social sign-in routes (GHSA-58x4-7mw9-gmqg). */
	socialAuth?: ISocialAuthClientsConfig;
	/** Whether a browser social sign-in only completes in the browser that started it (`SOCIAL_AUTH_STATE_CHECK`). */
	socialAuthStateCheck?: boolean;
	jira: IJiraIntegrationConfig /** Jira Configuration */;
	fiverrConfig: IFiverrConfig;
	auth0Config: IAuth0Config;

	sentry?: {
		dsn: string;
	};

	posthog?: IPosthogConfig;

	/**
	 * Default Integrated User Password: the operator's own, with no default. Accounts are created through
	 * `integratedUserPassword()` of `@gauzy/core`, which gives each a random one when this is unset.
	 */
	defaultIntegratedUserPass?: string;

	/** Third Party Integrations */
	upwork?: IUpworkConfig;
	hubstaff?: IHubstaffConfig;
	zapier?: IZapierConfig;
	makeCom?: IMakeComConfig;
	/** ActivePieces Configuration */
	activepieces?: IActivepiecesConfig;
	/** SIM (Sim Studio) Configuration */
	sim?: ISimConfig;
	isElectron?: boolean;
	gauzyUserPath?: string;
	allowSuperAdminRole?: boolean;
	/**
	 * Self-service registration and admin password-reset switches (`APP_USER_REGISTRATION`,
	 * `ALLOW_TENANTS_REGISTRATION`, `ADMIN_PASSWORD_RESET`). All on by default; see {@link IAuthSwitches}.
	 */
	authSwitches: IAuthSwitches;
	/**
	 * Whether a Super Admin may write the report catalogue (`report`, `report_category`). Those tables have no
	 * tenant: a row one tenant writes is in every tenant's report menu, and every tenant owner is a Super Admin
	 * of their own tenant, so authoring is off unless the deployment serves one organisation
	 * (`REPORT_CATALOGUE_AUTHORING_ENABLED=true`).
	 */
	reportCatalogueAuthoring?: boolean;
	gauzySeedPath?: string;
	electronResourcesPath?: string;

	/**
	 * Endpoint for Gauzy AI API (optional), e.g.: http://localhost:3005/graphql
	 */
	gauzyAIGraphQLEndpoint?: string;

	/**
	 * Endpoint for Gauzy AI REST API (optional), e.g.: http://localhost:3005/api
	 */
	gauzyAIRESTEndpoint?: string;

	gauzyCloudEndpoint?: string;

	smtpConfig?: ISMTPConfig;
	defaultCurrency: string;

	unleashConfig?: IUnleashConfig;

	/**
	 * Email Template Config
	 */
	appIntegrationConfig?: IAppIntegrationConfig;

	demo: boolean;
	demoCredentialConfig?: IDemoCredential;

	/**
	 * Email Reset
	 */
	EMAIL_RESET_EXPIRATION_TIME?: number;

	/**
	 * Jitsu Configuration
	 */
	jitsu: IJitsuConfig;
}

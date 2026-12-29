/** This file can be used as replacement during build by using the `fileReplacements` array.
 * `ng build ---prod` replaces `environment.ts` with `environment.prod.ts`.
 * The list of file replacements can be found in `angular.json`.
 */

// see https://github.com/motdotla/dotenv#how-do-i-use-dotenv-with-import
import * as dotenv from 'dotenv';
dotenv.config({ quiet: true });

import { FileStorageProviderEnum, isKnownDefaultSecret } from '@gauzy/contracts';
import { IEnvironment, IGauzyFeatures } from './ienvironment';
import { DEFAULT_JWT_REFRESH_TOKEN_EXPIRATION_TIME } from './token-lifetimes';
import { isEnvFlagEnabled, isFeatureEnabled, parseNonNegativeInt, resolveAppLink } from './environment.helper';
import { resolveSocialAuthClients, resolveSocialAuthStateCheck } from './social-auth.helper';
import { resolveAuthSwitches } from './auth-switches.helper';
import { resolveSecret } from './secret-resolver';

/**
 * Validates that critical JWT secrets are set and not using insecure defaults.
 * Called at module load time to fail fast before the server starts accepting requests.
 */
function validateProductionSecrets(): void {
	const errors: string[] = [];

	const secretChecks: Array<{ name: string; value: string | undefined }> = [
		{ name: 'JWT_SECRET', value: process.env.JWT_SECRET },
		{ name: 'JWT_REFRESH_TOKEN_SECRET', value: process.env.JWT_REFRESH_TOKEN_SECRET },
		{ name: 'JWT_VERIFICATION_TOKEN_SECRET', value: process.env.JWT_VERIFICATION_TOKEN_SECRET },
		{ name: 'EXPRESS_SESSION_SECRET', value: process.env.EXPRESS_SESSION_SECRET }
	];

	for (const { name, value } of secretChecks) {
		if (!value || value.trim() === '') {
			errors.push(`${name} is not set. This is required in production.`);
		} else if (isKnownDefaultSecret(value)) {
			errors.push(
				`${name} is set to a known insecure default value [REDACTED]. ` +
					`Generate a strong, unique secret for production use (e.g., openssl rand -base64 64).`
			);
		}
	}

	if (errors.length > 0) {
		const message =
			'\n🚨 PRODUCTION SECURITY ERROR: Refusing to start with insecure JWT configuration!\n\n' +
			errors.map((e) => `  ❌ ${e}`).join('\n') +
			'\n\nSet these environment variables to strong, unique secrets before deploying to production.\n';

		console.error(message);
		throw new Error('Production startup aborted: insecure JWT secrets detected. See above for details.');
	}
}

// Validate JWT secrets at module load time (production only)
validateProductionSecrets();

if (process.env.IS_ELECTRON && process.env.GAUZY_USER_PATH) {
	require('app-root-path').setPath(process.env.GAUZY_USER_PATH);
}

export const environment: IEnvironment = {
	port: process.env.API_PORT || 3000,
	host: process.env.API_HOST || 'http://localhost',
	baseUrl: process.env.API_BASE_URL || 'https://api.gauzy.co',
	clientBaseUrl: process.env.CLIENT_BASE_URL || 'https://app.gauzy.co',
	production: true,
	envName: 'prod',

	env: {
		LOG_LEVEL: 'debug'
	},

	// Getters, so the value is read when it is first used rather than when this module is imported:
	// the API loads its env files after its imports have run, so an eagerly read secret can be
	// decided before they are loaded (GHSA-39j7-x845-4w3c).
	get EXPRESS_SESSION_SECRET(): string {
		return resolveSecret('EXPRESS_SESSION_SECRET'); // Never a published literal, DEMO included
	},
	USER_PASSWORD_BCRYPT_SALT_ROUNDS: 12,

	get JWT_SECRET(): string {
		return process.env.JWT_SECRET!; // Validated at startup — must be set in production
	},
	JWT_TOKEN_EXPIRATION_TIME: parseInt(process.env.JWT_TOKEN_EXPIRATION_TIME) || 86400 * 1, // default JWT token expire time (1 day)

	get JWT_REFRESH_TOKEN_SECRET(): string {
		return process.env.JWT_REFRESH_TOKEN_SECRET!; // Validated at startup — must be set in production
	},
	JWT_REFRESH_TOKEN_EXPIRATION_TIME:
		parseInt(process.env.JWT_REFRESH_TOKEN_EXPIRATION_TIME) || DEFAULT_JWT_REFRESH_TOKEN_EXPIRATION_TIME, // default JWT refresh token expire time (7 days)

	/**
	 * Email verification options
	 */
	get JWT_VERIFICATION_TOKEN_SECRET(): string {
		return process.env.JWT_VERIFICATION_TOKEN_SECRET!; // Validated at startup — must be set in production
	},
	JWT_VERIFICATION_TOKEN_EXPIRATION_TIME: parseInt(process.env.JWT_VERIFICATION_TOKEN_EXPIRATION_TIME) || 86400 * 7, // default verification expire token time (7 days)

	/**
	 * Email Reset
	 */
	EMAIL_RESET_EXPIRATION_TIME: parseInt(process.env.EMAIL_RESET_EXPIRATION_TIME) || 1800, // default email reset expiration time (30 minutes)

	/**
	 * Password Less Authentication Configuration
	 */
	MAGIC_CODE_EXPIRATION_TIME: parseInt(process.env.MAGIC_CODE_EXPIRATION_TIME) || 60 * 30, // default magic code expire time (30 minutes)

	/** Organization Team Join Request Configuration **/
	TEAM_JOIN_REQUEST_EXPIRATION_TIME: parseInt(process.env.TEAM_JOIN_REQUEST_EXPIRATION_TIME) || 60 * 60 * 24, // default code expire time (1 day)

	/**
	 * Throttler (Rate Limiting) Options
	 */
	THROTTLE_TTL: parseInt(process.env.THROTTLE_TTL) || 60 * 1000,
	THROTTLE_LIMIT: parseInt(process.env.THROTTLE_LIMIT) || 60000,
	THROTTLE_ENABLED: !['false', '0', 'no', 'off'].includes((process.env.THROTTLE_ENABLED ?? '').trim().toLowerCase()), // Enabled by default in production (unset → enabled)

	/**
	 * Honour Cloudflare's `CF-Connecting-IP` header when deriving the rate-limit bucket.
	 *
	 * MUST stay off unless every request provably transits Cloudflare before reaching this process:
	 * the header is just a request header, so on any other deployment shape a client can set it to a
	 * fresh value per request and never share a bucket with itself (GHSA-86mw-2crg-vmhc).
	 * `CLOUDFLARE_PROXY_ENABLED` is accepted as an alias.
	 */
	THROTTLE_TRUST_CF_CONNECTING_IP: isEnvFlagEnabled('THROTTLE_TRUST_CF_CONNECTING_IP', 'CLOUDFLARE_PROXY_ENABLED'),

	/**
	 * Secret shared with the Ever Teams server so its forwarded browser address (`X-Ever-Client-IP`, HMAC
	 * signed) is trusted for per-client rate limits. At least 32 characters, same value on both sides;
	 * unset (the default) ignores the headers entirely.
	 */
	EVER_TEAMS_CLIENT_IP_SECRET: process.env.EVER_TEAMS_CLIENT_IP_SECRET,

	/**
	 * Identifier-scoped brute-force control (0 disables it).
	 */
	AUTH_MAX_FAILED_ATTEMPTS: parseNonNegativeInt(process.env.AUTH_MAX_FAILED_ATTEMPTS, 10),
	AUTH_LOCKOUT_SECONDS: parseNonNegativeInt(process.env.AUTH_LOCKOUT_SECONDS, 900),

	/**
	 * Jitsu Server Configuration
	 */
	jitsu: {
		serverHost: process.env.JITSU_SERVER_URL,
		serverWriteKey: process.env.JITSU_SERVER_WRITE_KEY,
		debug: process.env.JITSU_SERVER_DEBUG === 'true',
		echoEvents: process.env.JITSU_SERVER_ECHO_EVENTS === 'true'
	},

	fileSystem: {
		name: (process.env.FILE_PROVIDER as FileStorageProviderEnum) || FileStorageProviderEnum.LOCAL
	},

	awsConfig: {
		accessKeyId: process.env.AWS_ACCESS_KEY_ID,
		secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
		region: process.env.AWS_REGION || 'us-east-1',
		s3: {
			bucket: process.env.AWS_S3_BUCKET || 'gauzy',
			forcePathStyle: process.env.AWS_S3_FORCE_PATH_STYLE === 'true' || false
		}
	},

	/**
	 * Wasabi Configuration
	 */
	wasabi: {
		accessKeyId: process.env.WASABI_ACCESS_KEY_ID,
		secretAccessKey: process.env.WASABI_SECRET_ACCESS_KEY,
		region: process.env.WASABI_REGION || 'us-east-1',
		serviceUrl: process.env.WASABI_SERVICE_URL || 'https://s3.wasabisys.com',
		s3: {
			bucket: process.env.WASABI_S3_BUCKET || 'gauzy',
			forcePathStyle: process.env.WASABI_S3_FORCE_PATH_STYLE === 'true' || false
		}
	},

	/**
	 * DigitalOcean Spaces Configuration
	 */
	digitalOcean: {
		accessKeyId: process.env.DIGITALOCEAN_ACCESS_KEY_ID,
		secretAccessKey: process.env.DIGITALOCEAN_SECRET_ACCESS_KEY,
		region: process.env.DIGITALOCEAN_REGION || 'us-east-1',
		serviceUrl: process.env.DIGITALOCEAN_SERVICE_URL || 'https://gauzy.sfo2.digitaloceanspaces.com', // Find your endpoint in the control panel, under Settings. Prepend "https://".
		cdnUrl: process.env.DIGITALOCEAN_CDN_URL,
		s3: {
			bucket: process.env.DIGITALOCEAN_S3_BUCKET || 'gauzy',
			forcePathStyle: process.env.DIGITALOCEAN_S3_FORCE_PATH_STYLE === 'true' || false // Configures to use subdomain/virtual calling format.
		}
	},

	/**
	 * Cloudinary FileSystem Storage Configuration
	 */
	cloudinary: {
		cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
		api_key: process.env.CLOUDINARY_API_KEY,
		api_secret: process.env.CLOUDINARY_API_SECRET,
		secure: process.env.CLOUDINARY_API_SECURE === 'false' ? false : true,
		delivery_url: process.env.CLOUDINARY_CDN_URL || 'https://res.cloudinary.com'
	},

	github: {
		/** Github App Install Configuration  */
		clientId: process.env.GAUZY_GITHUB_CLIENT_ID,
		clientSecret: process.env.GAUZY_GITHUB_CLIENT_SECRET,
		appId: process.env.GAUZY_GITHUB_APP_ID,
		appName: process.env.GAUZY_GITHUB_APP_NAME,
		appPrivateKey: process.env.GAUZY_GITHUB_APP_PRIVATE_KEY
			? Buffer.from(process.env.GAUZY_GITHUB_APP_PRIVATE_KEY, 'base64').toString('ascii')
			: '',

		/** Github App Post Install Configuration */
		postInstallUrl:
			process.env.GAUZY_GITHUB_POST_INSTALL_URL ||
			`${process.env.CLIENT_BASE_URL}/#/pages/integrations/github/setup/installation`,

		/** Github Webhook Configuration */
		webhookSecret: process.env.GAUZY_GITHUB_WEBHOOK_SECRET,
		webhookUrl: process.env.GAUZY_GITHUB_WEBHOOK_URL || `${process.env.API_BASE_URL}/api/integration/github/webhook`
	},

	/**
	 * OAuth clients whose provider access tokens are accepted by the email-based social sign-in
	 * routes. Defaults to Gauzy's own OAuth apps; see `resolveSocialAuthClients` (GHSA-58x4-7mw9-gmqg).
	 */
	socialAuth: resolveSocialAuthClients(),
	socialAuthStateCheck: resolveSocialAuthStateCheck(),

	jira: {
		/** Jira Integration Configuration */
		appName: process.env.GAUZY_JIRA_APP_NAME,
		appDescription: process.env.GAUZY_JIRA_APP_DESCRIPTION,
		appKey: process.env.GAUZY_JIRA_APP_KEY,
		baseUrl: process.env.GAUZY_JIRA_APP_BASE_URL,
		vendorName: process.env.GAUZY_JIRA_APP_BASE_VENDOR_NAME,
		vendorUrl: process.env.GAUZY_JIRA_APP_BASE_VENDOR_URL
	},

	fiverrConfig: {
		clientId: process.env.FIVERR_CLIENT_ID,
		clientSecret: process.env.FIVERR_CLIENT_SECRET
	},

	auth0Config: {
		clientID: process.env.AUTH0_CLIENT_ID,
		clientSecret: process.env.AUTH0_CLIENT_SECRET,
		domain: process.env.AUTH0_DOMAIN
	},

	activepieces: {
		apiKey: process.env.GAUZY_ACTIVEPIECES_API_KEY,
		signingKeyId: process.env.GAUZY_ACTIVEPIECES_SIGNING_KEY_ID,
		signingPrivateKey: process.env.GAUZY_ACTIVEPIECES_SIGNING_PRIVATE_KEY,
		tenantProjectsEnabled: !['false', '0', 'no', 'off'].includes(
			(process.env.GAUZY_ACTIVEPIECES_TENANT_PROJECTS ?? '').trim().toLowerCase()
		),
		projectExternalIdPrefix: process.env.GAUZY_ACTIVEPIECES_PROJECT_EXTERNAL_ID_PREFIX,
		// `v2` (blank) or `legacy`; read, and an unknown value refused, by the Activepieces plugin where MCP is called
		mcpApi: process.env.GAUZY_ACTIVEPIECES_MCP_API
	},

	sim: {
		apiKey: process.env.GAUZY_SIM_API_KEY
	},

	sentry: {
		dsn: process.env.SENTRY_DSN
	},

	posthog: {
		posthogKey: process.env.POSTHOG_KEY,
		posthogHost: process.env.POSTHOG_HOST,
		posthogEnabled: process.env.POSTHOG_ENABLED === 'true',
		posthogFlushInterval: Number.parseInt(process.env.POSTHOG_FLUSH_INTERVAL) || 10000
	},

	defaultIntegratedUserPass: process.env.INTEGRATED_USER_DEFAULT_PASS,

	upwork: {
		apiKey: process.env.UPWORK_API_KEY,
		apiSecret: process.env.UPWORK_API_SECRET,
		callbackUrl: process.env.UPWORK_REDIRECT_URL || `${process.env.API_BASE_URL}/api/integrations/upwork/callback`,
		postInstallUrl:
			process.env.UPWORK_POST_INSTALL_URL || `${process.env.CLIENT_BASE_URL}/#/pages/integrations/upwork`
	},

	hubstaff: {
		/** Hubstaff Integration Configuration */
		clientId: process.env.HUBSTAFF_CLIENT_ID,
		clientSecret: process.env.HUBSTAFF_CLIENT_SECRET,
		/** Hubstaff Integration Post Install URL */
		postInstallUrl:
			process.env.HUBSTAFF_POST_INSTALL_URL || `${process.env.CLIENT_BASE_URL}/#/pages/integrations/hubstaff`
	},

	zapier: {
		clientId: process.env.GAUZY_ZAPIER_CLIENT_ID,
		clientSecret: process.env.GAUZY_ZAPIER_CLIENT_SECRET,
		allowedDomains: (process.env.GAUZY_ZAPIER_ALLOWED_DOMAINS ?? process.env.GAUZY_ALLOWED_DOMAINS ?? '')
			.split(',')
			.map((d) => d.trim())
			.filter(Boolean),
		maxAuthCodes: Number.parseInt(process.env.GAUZY_ZAPIER_MAX_AUTH_CODES) || 1000,
		instanceCount: process.env.GAUZY_ZAPIER_INSTANCE_COUNT === 'true',
		redirectUri:
			process.env.GAUZY_ZAPIER_REDIRECT_URL || `${process.env.API_BASE_URL}/api/integration/zapier/oauth/callback`,
		postInstallUrl:
			process.env.GAUZY_ZAPIER_POST_INSTALL_URL || `${process.env.CLIENT_BASE_URL}/#/pages/integrations/zapier`
	},

	makeCom: {
		clientId: process.env.GAUZY_MAKE_CLIENT_ID,
		clientSecret: process.env.GAUZY_MAKE_CLIENT_SECRET,
		webhookUrl: process.env.GAUZY_MAKE_WEBHOOK_URL,
		redirectUri:
			process.env.GAUZY_MAKE_REDIRECT_URL ||
			`${process.env.API_BASE_URL}/api/integration/make-com/oauth/callback`,
		postInstallUrl:
			process.env.GAUZY_MAKE_POST_INSTALL_URL || `${process.env.CLIENT_BASE_URL}/#/pages/integrations/make`
	},

	isElectron: process.env.IS_ELECTRON === 'true' ? true : false,
	gauzyUserPath: process.env.GAUZY_USER_PATH,
	gauzySeedPath: process.env.GAUZY_SEED_PATH,
	allowSuperAdminRole: process.env.ALLOW_SUPER_ADMIN_ROLE === 'false' ? false : true,
	authSwitches: resolveAuthSwitches(process.env, (message) => console.warn(message)),
	reportCatalogueAuthoring: process.env.REPORT_CATALOGUE_AUTHORING_ENABLED === 'true',
	electronResourcesPath: process.env.ELECTRON_RESOURCES_PATH,

	/**
	 * Endpoint for Gauzy AI API (optional), e.g.: http://localhost:3005/graphql
	 */
	gauzyAIGraphQLEndpoint: process.env.GAUZY_AI_GRAPHQL_ENDPOINT,

	/**
	 * Endpoint for Gauzy AI REST API (optional), e.g.: http://localhost:3005/api
	 */
	gauzyAIRESTEndpoint: process.env.GAUZY_AI_REST_ENDPOINT,

	gauzyCloudEndpoint: process.env.GAUZY_CLOUD_ENDPOINT,

	smtpConfig: {
		host: process.env.MAIL_HOST,
		port: parseInt(process.env.MAIL_PORT, 10),
		secure: process.env.MAIL_PORT === '465' ? true : false, // true for 465, false for other ports
		auth: {
			user: process.env.MAIL_USERNAME,
			pass: process.env.MAIL_PASSWORD
		},
		fromAddress: process.env.MAIL_FROM_ADDRESS
	},

	defaultCurrency: process.env.DEFAULT_CURRENCY || 'USD',

	unleashConfig: {
		// if UNLEASH_API_URL is not set / empty or it's a spaces only, we consider UNLEASH disabled
		url: process.env.UNLEASH_API_URL ? process.env.UNLEASH_API_URL.trim() : '',
		appName: process.env.UNLEASH_APP_NAME,
		environment: 'production',
		instanceId: process.env.UNLEASH_INSTANCE_ID,
		refreshInterval: parseInt(process.env.UNLEASH_REFRESH_INTERVAL) || 15000,
		metricsInterval: parseInt(process.env.UNLEASH_METRICS_INTERVAL) || 60000,
		apiKey: process.env.UNLEASH_API_KEY
	},

	/**
	 * Email Template Config
	 */
	appIntegrationConfig: {
		appName: process.env.APP_NAME || 'Gauzy',
		appLogo: process.env.APP_LOGO || `${process.env.CLIENT_BASE_URL}/assets/images/logos/logo_Gauzy.png`,
		appSignature: process.env.APP_SIGNATURE || 'Gauzy Team',
		appLink: resolveAppLink('https://app.gauzy.co/'),
		appEmailConfirmationUrl:
			process.env.APP_EMAIL_CONFIRMATION_URL || `${process.env.CLIENT_BASE_URL}/#/auth/confirm-email`,
		appMagicSignUrl: process.env.APP_MAGIC_SIGN_URL || `${process.env.CLIENT_BASE_URL}/#/auth/magic-sign-in`,
		companyLink: process.env.COMPANY_LINK || 'https://ever.co',
		companyName: process.env.COMPANY_NAME || 'Ever Co. LTD'
	},

	demo: process.env.DEMO === 'true' ? true : false,

	demoCredentialConfig: {
		superAdminEmail: process.env.DEMO_SUPER_ADMIN_EMAIL || `admin@ever.co`,
		superAdminPassword: process.env.DEMO_SUPER_ADMIN_PASSWORD || `admin`,
		adminEmail: process.env.DEMO_ADMIN_EMAIL || `local.admin@ever.co`,
		adminPassword: process.env.DEMO_ADMIN_PASSWORD || `admin`,
		employeeEmail: process.env.DEMO_EMPLOYEE_EMAIL || `employee@ever.co`,
		employeePassword: process.env.DEMO_EMPLOYEE_PASSWORD || `12345678`
	}
};

/**
 * Gauzy Toggle Features
 */
export const gauzyToggleFeatures: IGauzyFeatures = {
	FEATURE_DASHBOARD: isFeatureEnabled('FEATURE_DASHBOARD'),
	FEATURE_TIME_TRACKING: isFeatureEnabled('FEATURE_TIME_TRACKING'),
	FEATURE_ESTIMATE: isFeatureEnabled('FEATURE_ESTIMATE'),
	FEATURE_ESTIMATE_RECEIVED: isFeatureEnabled('FEATURE_ESTIMATE_RECEIVED'),
	FEATURE_INVOICE: isFeatureEnabled('FEATURE_INVOICE'),
	FEATURE_INVOICE_RECURRING: isFeatureEnabled('FEATURE_INVOICE_RECURRING'),
	FEATURE_INVOICE_RECEIVED: isFeatureEnabled('FEATURE_INVOICE_RECEIVED'),
	FEATURE_INCOME: isFeatureEnabled('FEATURE_INCOME'),
	FEATURE_EXPENSE: isFeatureEnabled('FEATURE_EXPENSE'),
	FEATURE_PAYMENT: isFeatureEnabled('FEATURE_PAYMENT'),
	FEATURE_PROPOSAL: isFeatureEnabled('FEATURE_PROPOSAL'),
	FEATURE_PROPOSAL_TEMPLATE: isFeatureEnabled('FEATURE_PROPOSAL_TEMPLATE'),
	FEATURE_PIPELINE: isFeatureEnabled('FEATURE_PIPELINE'),
	FEATURE_PIPELINE_DEAL: isFeatureEnabled('FEATURE_PIPELINE_DEAL'),
	FEATURE_DASHBOARD_TASK: isFeatureEnabled('FEATURE_DASHBOARD_TASK'),
	FEATURE_TEAM_TASK: isFeatureEnabled('FEATURE_TEAM_TASK'),
	FEATURE_MY_TASK: isFeatureEnabled('FEATURE_MY_TASK'),
	FEATURE_JOB: isFeatureEnabled('FEATURE_JOB'),
	FEATURE_EMPLOYEES: isFeatureEnabled('FEATURE_EMPLOYEES'),
	FEATURE_EMPLOYEE_TIME_ACTIVITY: isFeatureEnabled('FEATURE_EMPLOYEE_TIME_ACTIVITY'),
	FEATURE_EMPLOYEE_TIMESHEETS: isFeatureEnabled('FEATURE_EMPLOYEE_TIMESHEETS'),
	FEATURE_EMPLOYEE_APPOINTMENT: isFeatureEnabled('FEATURE_EMPLOYEE_APPOINTMENT'),
	FEATURE_EMPLOYEE_APPROVAL: isFeatureEnabled('FEATURE_EMPLOYEE_APPROVAL'),
	FEATURE_EMPLOYEE_APPROVAL_POLICY: isFeatureEnabled('FEATURE_EMPLOYEE_APPROVAL_POLICY'),
	FEATURE_EMPLOYEE_LEVEL: isFeatureEnabled('FEATURE_EMPLOYEE_LEVEL'),
	FEATURE_EMPLOYEE_POSITION: isFeatureEnabled('FEATURE_EMPLOYEE_POSITION'),
	FEATURE_EMPLOYEE_TIMEOFF: isFeatureEnabled('FEATURE_EMPLOYEE_TIMEOFF'),
	FEATURE_EMPLOYEE_RECURRING_EXPENSE: isFeatureEnabled('FEATURE_EMPLOYEE_RECURRING_EXPENSE'),
	FEATURE_EMPLOYEE_CANDIDATE: isFeatureEnabled('FEATURE_EMPLOYEE_CANDIDATE'),
	FEATURE_MANAGE_INTERVIEW: isFeatureEnabled('FEATURE_MANAGE_INTERVIEW'),
	FEATURE_MANAGE_INVITE: isFeatureEnabled('FEATURE_MANAGE_INVITE'),
	FEATURE_ORGANIZATION: isFeatureEnabled('FEATURE_ORGANIZATION'),
	FEATURE_ORGANIZATION_EQUIPMENT: isFeatureEnabled('FEATURE_ORGANIZATION_EQUIPMENT'),
	FEATURE_ORGANIZATION_INVENTORY: isFeatureEnabled('FEATURE_ORGANIZATION_INVENTORY'),
	FEATURE_ORGANIZATION_TAG: isFeatureEnabled('FEATURE_ORGANIZATION_TAG'),
	FEATURE_ORGANIZATION_VENDOR: isFeatureEnabled('FEATURE_ORGANIZATION_VENDOR'),
	FEATURE_ORGANIZATION_PROJECT: isFeatureEnabled('FEATURE_ORGANIZATION_PROJECT'),
	FEATURE_ORGANIZATION_DEPARTMENT: isFeatureEnabled('FEATURE_ORGANIZATION_DEPARTMENT'),
	FEATURE_ORGANIZATION_TEAM: isFeatureEnabled('FEATURE_ORGANIZATION_TEAM'),
	FEATURE_ORGANIZATION_DOCUMENT: isFeatureEnabled('FEATURE_ORGANIZATION_DOCUMENT'),
	FEATURE_DOCUMENTS: isFeatureEnabled('FEATURE_DOCUMENTS'),
	FEATURE_ORGANIZATION_EMPLOYMENT_TYPE: isFeatureEnabled('FEATURE_ORGANIZATION_EMPLOYMENT_TYPE'),
	FEATURE_ORGANIZATION_RECURRING_EXPENSE: isFeatureEnabled('FEATURE_ORGANIZATION_RECURRING_EXPENSE'),
	FEATURE_ORGANIZATION_HELP_CENTER: isFeatureEnabled('FEATURE_ORGANIZATION_HELP_CENTER'),
	FEATURE_CONTACT: isFeatureEnabled('FEATURE_CONTACT'),
	FEATURE_GOAL: isFeatureEnabled('FEATURE_GOAL'),
	FEATURE_GOAL_REPORT: isFeatureEnabled('FEATURE_GOAL_REPORT'),
	FEATURE_GOAL_SETTING: isFeatureEnabled('FEATURE_GOAL_SETTING'),
	FEATURE_REPORT: isFeatureEnabled('FEATURE_REPORT'),
	FEATURE_USER: isFeatureEnabled('FEATURE_USER'),
	FEATURE_ORGANIZATIONS: isFeatureEnabled('FEATURE_ORGANIZATIONS'),
	FEATURE_APP_INTEGRATION: isFeatureEnabled('FEATURE_APP_INTEGRATION'),
	FEATURE_SETTING: isFeatureEnabled('FEATURE_SETTING'),
	FEATURE_EMAIL_HISTORY: isFeatureEnabled('FEATURE_EMAIL_HISTORY'),
	FEATURE_EMAIL_TEMPLATE: isFeatureEnabled('FEATURE_EMAIL_TEMPLATE'),
	FEATURE_IMPORT_EXPORT: isFeatureEnabled('FEATURE_IMPORT_EXPORT'),
	FEATURE_FILE_STORAGE: isFeatureEnabled('FEATURE_FILE_STORAGE'),
	FEATURE_PAYMENT_GATEWAY: isFeatureEnabled('FEATURE_PAYMENT_GATEWAY'),
	FEATURE_SMS_GATEWAY: isFeatureEnabled('FEATURE_SMS_GATEWAY'),
	FEATURE_SMTP: isFeatureEnabled('FEATURE_SMTP'),
	FEATURE_ROLES_PERMISSION: isFeatureEnabled('FEATURE_ROLES_PERMISSION'),
	FEATURE_EMAIL_VERIFICATION: isFeatureEnabled('FEATURE_EMAIL_VERIFICATION'),
	FEATURE_OPEN_STATS: process.env.FEATURE_OPEN_STATS === 'true', // enable/disable global open stats endpoint configuration
	// Chat is new behaviour: off unless FEATURE_CHAT=true (the other features default on).
	FEATURE_CHAT: process.env['FEATURE_CHAT'] === 'true',
	// The drive of the Documents hub is new behaviour too: off unless FEATURE_DRIVE=true.
	FEATURE_DRIVE: process.env['FEATURE_DRIVE'] === 'true',
	// The organization's time tracking controls are new behaviour too: off unless FEATURE_TIME_TRACKING_CONTROLS=true.
	FEATURE_TIME_TRACKING_CONTROLS: process.env['FEATURE_TIME_TRACKING_CONTROLS'] === 'true'
};

import { DEFAULT_POSTHOG_HOST } from '@gauzy/common';
import { parseNonNegativeInt, parseOnByDefaultSwitch } from '@gauzy/config';
import { FileStorageProviderEnum } from '@gauzy/contracts';
import { GRAPHQL_MAX_BODY_BYTES_ENV, resolveGraphqlBodyLimit } from '@gauzy/core';
import { isSchedulerQueueRootEnabled } from '@gauzy/scheduler';
import { pluginClassName } from '../common/plugin-class-name';
import { IInstallationProcess } from './installation-process';
import { InstallationValueKind } from './installation-value-mask';
import { InstallationSettingArea } from './installation.types';

/** One value of the installation's configuration that the installation settings page lists. */
export interface IInstallationSettingDefinition {
	/** The environment variable, or the global setting for a value the platform reads from one. */
	readonly key: string;
	readonly area: InstallationSettingArea;
	readonly kind: InstallationValueKind;
	readonly environmentVariable?: string;
	/**
	 * The installation's global setting (`tenant_setting` row without a tenant) the platform reads above the
	 * environment for every tenant without a value of its own. Only such a value is changed from the console.
	 */
	readonly globalSetting?: string;
	/** The names a value of kind `CHOICE` may take. */
	readonly choices?: readonly string[];
	/** The value the process uses while no global setting gives one, as its reader computes it. */
	effective(installation: IInstallationProcess): unknown;
	/**
	 * Whether the reader takes the variable's value, for a reader that falls back to its default on a value it cannot
	 * use. Every value that is set counts as taken when left out.
	 */
	takesEnvironment?(installation: IInstallationProcess): boolean;
	/**
	 * Whether this process reads the global setting at all, for a value only a plugin the process may leave out reads.
	 * While it does not, the stored setting changes nothing: it is not answered as the value's source, nor written from
	 * the console. Read as true when left out.
	 */
	readsGlobalSetting?(installation: IInstallationProcess): boolean;
	/** The value the reader takes from the stored global setting, for a reader that parses the text its own way. */
	parseGlobalSetting?(stored: string): unknown;
}

function fromEnvironment(
	area: InstallationSettingArea,
	kind: InstallationValueKind,
	environmentVariable: string,
	effective: (installation: IInstallationProcess) => unknown
): IInstallationSettingDefinition {
	return { key: environmentVariable, area, kind, environmentVariable, effective };
}

/**
 * Whether a number the platform reads as `parseInt(value) || default` is the one the environment states: a value with
 * no number in front, or zero, leaves the default.
 */
function takesNonZeroInteger(environmentVariable: string): (installation: IInstallationProcess) => boolean {
	// Without a radix, as the reader parses it: `0x10` is 16 there.
	return ({ env }) => Boolean(Number.parseInt(env[environmentVariable] ?? ''));
}

/** Whether a count the platform reads with `parseNonNegativeInt` is the one the environment states. */
function takesNonNegativeInteger(environmentVariable: string): (installation: IInstallationProcess) => boolean {
	const refused = -1;
	return ({ env }) => parseNonNegativeInt(env[environmentVariable], refused) !== refused;
}

function numberFromEnvironment(
	area: InstallationSettingArea,
	environmentVariable: string,
	effective: (installation: IInstallationProcess) => unknown,
	takesEnvironment: (environmentVariable: string) => (installation: IInstallationProcess) => boolean
): IInstallationSettingDefinition {
	return {
		...fromEnvironment(area, Kind.NUMBER, environmentVariable, effective),
		takesEnvironment: takesEnvironment(environmentVariable)
	};
}

/** Whether the GraphQL body ceiling is the one the environment states: a value it cannot use is reported. */
function takesGraphqlBodyLimit({ env }: IInstallationProcess): boolean {
	const refusals: string[] = [];
	resolveGraphqlBodyLimit(env, refusals);
	return refusals.length === 0;
}

/**
 * Whether a registration switch is the one the environment states: a value that is neither on nor off is reported
 * and leaves the switch on.
 */
function takesOnByDefaultSwitch(environmentVariable: string): (installation: IInstallationProcess) => boolean {
	return ({ env }) => {
		let understood = true;
		parseOnByDefaultSwitch(env[environmentVariable], () => {
			understood = false;
		});
		return understood;
	};
}

function registrationSwitch(
	environmentVariable: string,
	effective: (installation: IInstallationProcess) => unknown
): IInstallationSettingDefinition {
	return {
		...fromEnvironment(InstallationSettingArea.REGISTRATION, Kind.SWITCH, environmentVariable, effective),
		takesEnvironment: takesOnByDefaultSwitch(environmentVariable)
	};
}

function fromGlobalSetting(
	kind: InstallationValueKind,
	globalSetting: string,
	environmentVariable: string | undefined,
	effective: (installation: IInstallationProcess) => unknown
): IInstallationSettingDefinition {
	return {
		key: globalSetting,
		area: InstallationSettingArea.MONITORING,
		kind,
		environmentVariable,
		globalSetting,
		effective
	};
}

const Kind = InstallationValueKind;

/** The class the API loads PostHog as: only while `POSTHOG_ENABLED` is `true` and `POSTHOG_KEY` is set. */
const POSTHOG_PLUGIN = 'PosthogPlugin';

/** The flush interval PostHog's settings reader falls back to for a stored value it reads no number from, or zero. */
const POSTHOG_DEFAULT_FLUSH_INTERVAL_MS = 10_000;

/**
 * Whether this process loaded PostHog. Only the loaded plugin reads the installation's PostHog settings: the API leaves
 * it out unless the environment switches it on with a key, and then a global setting turns nothing on.
 */
function loadsPosthog(installation: IInstallationProcess): boolean {
	return installation.plugins().some((plugin) => pluginClassName(plugin) === POSTHOG_PLUGIN);
}

/** A PostHog value, which the platform reads from the installation's global setting only where PostHog is loaded. */
function fromPosthogSetting(
	kind: InstallationValueKind,
	globalSetting: string,
	environmentVariable: string,
	effective: (installation: IInstallationProcess) => unknown,
	fromGlobal?: (stored: string) => unknown
): IInstallationSettingDefinition {
	return {
		...fromGlobalSetting(kind, globalSetting, environmentVariable, effective),
		readsGlobalSetting: loadsPosthog,
		...(fromGlobal ? { parseGlobalSetting: fromGlobal } : {})
	};
}

/** The flush interval as PostHog's settings reader takes it from the stored text: `parseInt(text, 10) || 10000`. */
function posthogFlushIntervalOf(stored: string): number {
	return Number.parseInt(stored, 10) || POSTHOG_DEFAULT_FLUSH_INTERVAL_MS;
}

/**
 * The installation's effective configuration, as the platform reads it: limits, rate limits, registration, public
 * address, demo mode, queue mode and file storage from the environment, and the product analytics and error
 * tracking values, which the platform reads from the installation's global settings above the environment.
 */
export const INSTALLATION_SETTINGS: readonly IInstallationSettingDefinition[] = [
	fromEnvironment(
		InstallationSettingArea.PUBLIC_ADDRESS,
		Kind.URL,
		'API_BASE_URL',
		({ environment }) => environment.baseUrl
	),
	fromEnvironment(
		InstallationSettingArea.PUBLIC_ADDRESS,
		Kind.URL,
		'CLIENT_BASE_URL',
		({ environment }) => environment.clientBaseUrl
	),
	fromEnvironment(
		InstallationSettingArea.PUBLIC_ADDRESS,
		Kind.PORT,
		'API_PORT',
		({ environment }) => environment.port
	),
	registrationSwitch('APP_USER_REGISTRATION', ({ environment }) => environment.authSwitches?.userRegistration),
	registrationSwitch(
		'ALLOW_TENANTS_REGISTRATION',
		({ environment }) => environment.authSwitches?.tenantsRegistration
	),
	registrationSwitch('ADMIN_PASSWORD_RESET', ({ environment }) => environment.authSwitches?.adminPasswordReset),
	fromEnvironment(InstallationSettingArea.DEMO, Kind.SWITCH, 'DEMO', ({ environment }) => environment.demo),
	fromEnvironment(
		InstallationSettingArea.RATE_LIMITS,
		Kind.SWITCH,
		'THROTTLE_ENABLED',
		({ environment }) => environment.THROTTLE_ENABLED
	),
	numberFromEnvironment(
		InstallationSettingArea.RATE_LIMITS,
		'THROTTLE_TTL',
		({ environment }) => environment.THROTTLE_TTL,
		takesNonZeroInteger
	),
	numberFromEnvironment(
		InstallationSettingArea.RATE_LIMITS,
		'THROTTLE_LIMIT',
		({ environment }) => environment.THROTTLE_LIMIT,
		takesNonZeroInteger
	),
	numberFromEnvironment(
		InstallationSettingArea.SIGN_IN_LIMITS,
		'AUTH_MAX_FAILED_ATTEMPTS',
		({ environment }) => environment.AUTH_MAX_FAILED_ATTEMPTS,
		takesNonNegativeInteger
	),
	numberFromEnvironment(
		InstallationSettingArea.SIGN_IN_LIMITS,
		'AUTH_LOCKOUT_SECONDS',
		({ environment }) => environment.AUTH_LOCKOUT_SECONDS,
		takesNonNegativeInteger
	),
	{
		...fromEnvironment(InstallationSettingArea.UPLOADS, Kind.NUMBER, GRAPHQL_MAX_BODY_BYTES_ENV, ({ env }) =>
			resolveGraphqlBodyLimit(env)
		),
		takesEnvironment: takesGraphqlBodyLimit
	},
	// The same rule `AppModule` registers the queue connection by.
	fromEnvironment(
		InstallationSettingArea.QUEUES,
		Kind.SWITCH,
		'REDIS_ENABLED',
		({ env }) => env['REDIS_ENABLED'] === 'true'
	),
	// Whether this process runs scheduled and background work through queues: Redis on, and neither opt-out set.
	fromEnvironment(InstallationSettingArea.QUEUES, Kind.SWITCH, 'SCHEDULER_QUEUE_ENABLED', () =>
		isSchedulerQueueRootEnabled()
	),
	{
		...fromEnvironment(
			InstallationSettingArea.FILE_STORAGE,
			Kind.CHOICE,
			'FILE_PROVIDER',
			({ environment }) => environment.fileSystem?.name
		),
		choices: Object.values(FileStorageProviderEnum)
	},
	// PostHog runs where the API loaded it, which takes `POSTHOG_ENABLED` and a key: the global setting can then turn
	// it off and on again, and without the plugin it turns nothing on.
	fromPosthogSetting(Kind.SWITCH, 'posthogEnabled', 'POSTHOG_ENABLED', loadsPosthog),
	// The analytics services send to their default host while no address is named, a blank one included.
	fromPosthogSetting(
		Kind.URL,
		'posthogHost',
		'POSTHOG_HOST',
		({ environment }) => environment.posthog?.posthogHost || DEFAULT_POSTHOG_HOST
	),
	{
		...fromPosthogSetting(
			Kind.NUMBER,
			'posthogFlushInterval',
			'POSTHOG_FLUSH_INTERVAL',
			({ environment }) => environment.posthog?.posthogFlushInterval,
			posthogFlushIntervalOf
		),
		// The environment reader is `Number.parseInt(value) || 10000`: zero or a value with no number in front is ignored.
		takesEnvironment: takesNonZeroInteger('POSTHOG_FLUSH_INTERVAL')
	},
	fromPosthogSetting(Kind.SECRET, 'posthogKey', 'POSTHOG_KEY', ({ environment }) => environment.posthog?.posthogKey),
	// Error tracking reports while a DSN is configured, unless the installation's setting turns it off.
	fromGlobalSetting(Kind.SWITCH, 'sentryEnabled', undefined, ({ environment }) => Boolean(environment.sentry?.dsn)),
	fromEnvironment(
		InstallationSettingArea.MONITORING,
		Kind.SECRET,
		'SENTRY_DSN',
		({ environment }) => environment.sentry?.dsn
	),
	// Events are sent while both an address and a write key are configured, unless the installation turns it off.
	fromGlobalSetting(Kind.SWITCH, 'jitsuEnabled', undefined, ({ environment }) => {
		const hasHost = Boolean(environment.jitsu?.serverHost);
		const hasWriteKey = Boolean(environment.jitsu?.serverWriteKey);
		return hasHost && hasWriteKey;
	}),
	fromGlobalSetting(Kind.URL, 'jitsuHost', 'JITSU_SERVER_URL', ({ environment }) => environment.jitsu?.serverHost),
	fromGlobalSetting(
		Kind.SECRET,
		'jitsuWriteKey',
		'JITSU_SERVER_WRITE_KEY',
		({ environment }) => environment.jitsu?.serverWriteKey
	)
];

/** @returns The global settings the platform reads, which the installation settings page reads with them. */
export function installationGlobalSettingNames(): string[] {
	return INSTALLATION_SETTINGS.map((definition) => definition.globalSetting).filter((name): name is string =>
		Boolean(name)
	);
}

/**
 * Whether the console may change a value: only one the platform reads from the installation's global setting, and
 * never a secret, which keeps being changed where it is set today.
 *
 * @param definition The value.
 */
export function isWritableFromConsole(definition: IInstallationSettingDefinition): boolean {
	const readsGlobalSetting = Boolean(definition.globalSetting);
	const isSecret = definition.kind === InstallationValueKind.SECRET;
	return readsGlobalSetting && !isSecret;
}

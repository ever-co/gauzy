import {
	EMBED_TOKENS_ENV,
	isEmbedEnabled,
	isMeetingRemindersEnabled,
	isNotificationFanOutEnabled,
	isTaskDueRemindersEnabled,
	isTaskTrashEnabled,
	isTaskViewsEnabled,
	isTimerRemindersEnabled,
	isUserApiTokensEnabled,
	resolveApiCallLogEnabled,
	USER_API_TOKENS_ENV
} from '@gauzy/core';

/** How the variable of a deployment switch is set. Its value is never repeated: it could be anything typed. */
export enum DeploymentSwitchSetting {
	/** Exactly `true`; for a core switch, any value its core function reads as on. */
	ON = 'ON',
	/** Exactly `false`; for a core switch, any value its core function reads as off. */
	OFF = 'OFF',
	/** Unset or empty: the switch's default applies. */
	UNSET = 'UNSET',
	/** Any other value: the plugin or the core keeps its default and says so once in its boot log. */
	UNRECOGNIZED = 'UNRECOGNIZED'
}

/** How a plugin reads its switch's variable, which the console reads it by too. */
export enum DeploymentSwitchRule {
	/** Only `true` and `false` count, exactly as typed. */
	EXACT = 'EXACT',
	/** Blanks around the value are ignored. */
	TRIMMED = 'TRIMMED'
}

/** A variable the API reads at boot to load a plugin or leave it out. */
export interface IDeploymentSwitch {
	readonly environmentVariable: string;
	/** How its plugin reads the variable; `EXACT` when left out. */
	readonly rule?: DeploymentSwitchRule;
	/** The plugins it loads, by class name. */
	readonly plugins: readonly string[];
	/** Whether the plugins are loaded while the variable is unset. */
	readonly defaultEnabled: boolean;
	/**
	 * The feature codes of its plugins that the core catalogue declares. The codes a loaded plugin contributes
	 * itself are read from the plugin.
	 */
	readonly featureCodes?: readonly string[];
}

function offByDefault(environmentVariable: string, plugins: string[], featureCodes: string[] = []): IDeploymentSwitch {
	return { environmentVariable, plugins, defaultEnabled: false, featureCodes };
}

/**
 * The switches of the plugins `apps/api/src/plugins.ts` loads only when the deployment says so. A switch is set in
 * the environment and read once at boot; no route changes it.
 */
export const DEPLOYMENT_SWITCHES: readonly IDeploymentSwitch[] = [
	{ environmentVariable: 'EVER_STATS_ENABLED', plugins: ['EverStatsPlugin'], defaultEnabled: true, featureCodes: [] },
	offByDefault('EVER_CONNECT_ENABLED', ['EverConnectPlugin']),
	offByDefault('EVER_WORKS_ENABLED', ['IntegrationEverWorksPlugin']),
	offByDefault('LINEAR_ENABLED', ['IntegrationLinearPlugin']),
	offByDefault('ASANA_ENABLED', ['IntegrationAsanaPlugin']),
	offByDefault('TRELLO_ENABLED', ['IntegrationTrelloPlugin']),
	offByDefault('JIRA_ENABLED', ['IntegrationJiraCloudPlugin']),
	offByDefault('ZITADEL_ENABLED', ['AuthZitadelPlugin']),
	offByDefault('KEYCLOAK_ENABLED', ['AuthKeycloakPlugin']),
	offByDefault('OIDC_ENABLED', ['AuthOidcPlugin']),
	offByDefault('GAUZY_INBOX_ENABLED', ['InboxPlugin']),
	offByDefault('GAUZY_INBOX_EMAIL_ENABLED', ['InboxEmailPlugin']),
	offByDefault('GAUZY_INBOX_NOTIFICATION_EMAIL_ENABLED', ['InboxDeliveryPlugin']),
	offByDefault('GAUZY_INBOX_WEB_PUSH_ENABLED', ['InboxDeliveryPlugin']),
	offByDefault('GAUZY_REALTIME_ENABLED', ['RealtimePlugin']),
	offByDefault('GAUZY_CHAT_ENABLED', ['ChatPlugin'], ['FEATURE_CHAT']),
	offByDefault('GAUZY_TASK_AUTOMATIONS_ENABLED', ['TaskAutomationsPlugin']),
	offByDefault('GAUZY_REPORT_BUILDER_ENABLED', ['ReportBuilderPlugin'], ['FEATURE_REPORT_BUILDER']),
	offByDefault('GAUZY_INTEGRATION_HUB_ENABLED', ['IntegrationHubPlugin'], ['FEATURE_INTEGRATION_HUB']),
	offByDefault(
		'GAUZY_CUSTOM_FIELDS_ENABLED',
		['CustomFieldsPlugin'],
		['FEATURE_CUSTOM_FIELDS', 'FEATURE_CUSTOM_RECORD_TYPES']
	),
	offByDefault(
		'GAUZY_ADVANCED_ACCESS_ENABLED',
		['AdvancedAccessPlugin'],
		['FEATURE_ADVANCED_ACCESS', 'FEATURE_ACCESS_RECORD_RULES', 'FEATURE_ACCESS_DIRECTORY', 'FEATURE_ACCESS_PRIVACY']
	),
	// The live docs read their switch trimmed (`isDocsLiveEnabled`), unlike every other plugin here.
	{ ...offByDefault('GAUZY_DOCS_LIVE_ENABLED', ['DocsLivePlugin']), rule: DeploymentSwitchRule.TRIMMED },
	offByDefault('EMAIL_PROVIDER_RESEND_ENABLED', ['EmailProviderResendPlugin']),
	offByDefault('EMAIL_PROVIDER_POSTMARK_ENABLED', ['EmailProviderPostmarkPlugin']),
	offByDefault('EMAIL_PROVIDER_MAILGUN_ENABLED', ['EmailProviderMailgunPlugin']),
	offByDefault('EMAIL_PROVIDER_SENDGRID_ENABLED', ['EmailProviderSendGridPlugin']),
	offByDefault('EMAIL_PROVIDER_SES_ENABLED', ['EmailProviderSesPlugin'])
];

function valueAsRead(raw: string | undefined, rule: DeploymentSwitchRule): string | undefined {
	const isTrimmed = rule === DeploymentSwitchRule.TRIMMED;
	if (isTrimmed && typeof raw === 'string') {
		return raw.trim();
	}
	return raw;
}

/**
 * How a switch's variable is set, by the rule its plugin reads it with: only `true` and `false` count.
 *
 * @param raw The variable's value.
 * @param rule How the switch's plugin reads it.
 */
export function deploymentSwitchSettingOf(
	raw: string | undefined,
	rule: DeploymentSwitchRule = DeploymentSwitchRule.EXACT
): DeploymentSwitchSetting {
	const value = valueAsRead(raw, rule);
	const isUnset = value === undefined || value === '';
	if (isUnset) {
		return DeploymentSwitchSetting.UNSET;
	}
	if (value === 'true') {
		return DeploymentSwitchSetting.ON;
	}
	if (value === 'false') {
		return DeploymentSwitchSetting.OFF;
	}
	return DeploymentSwitchSetting.UNRECOGNIZED;
}

/**
 * Whether the switch asks for its plugins: `true`, or its default while unset or not understood. Some plugins need
 * more than their switch (the Inbox's email under the Inbox, a sign-in provider under its client settings), so a
 * switch is on in a process only where its plugins are loaded too.
 *
 * @param entry The switch.
 * @param setting How its variable is set.
 */
export function isAskedFor(entry: IDeploymentSwitch, setting: DeploymentSwitchSetting): boolean {
	if (setting === DeploymentSwitchSetting.ON) {
		return true;
	}
	if (setting === DeploymentSwitchSetting.OFF) {
		return false;
	}
	return entry.defaultEnabled;
}

/**
 * Whether another switch loads one of the switch's plugins too, so that only the switches' own settings tell apart
 * which of them is on.
 *
 * @param entry The switch.
 */
export function sharesItsPlugins(entry: IDeploymentSwitch): boolean {
	const others = DEPLOYMENT_SWITCHES.filter((other) => other !== entry);
	return others.some((other) => other.plugins.some((name) => entry.plugins.includes(name)));
}

/** The code paths of the core that a deployment switch turns on or off, beside the plugins the API loads. */
export enum CoreCodePath {
	TASK_TRASH = 'TASK_TRASH',
	USER_API_TOKENS = 'USER_API_TOKENS',
	TIMER_REMINDERS = 'TIMER_REMINDERS',
	MEETING_REMINDERS = 'MEETING_REMINDERS',
	TASK_DUE_REMINDERS = 'TASK_DUE_REMINDERS',
	EMBED_TOKENS = 'EMBED_TOKENS',
	TASK_VIEWS = 'TASK_VIEWS',
	NOTIFICATION_FAN_OUT = 'NOTIFICATION_FAN_OUT',
	API_CALL_LOG = 'API_CALL_LOG'
}

/**
 * How the core reads a switch: whether its code path runs in a process started with `env`. A function that does not
 * understand the value says so through `unrecognized`.
 */
export type CoreSwitchReading = (
	env: Record<string, string | undefined>,
	unrecognized: (message: string) => void
) => boolean;

/** A variable the core reads to run one of its own code paths or leave it out. */
export interface ICoreDeploymentSwitch {
	readonly environmentVariable: string;
	readonly codePath: CoreCodePath;
	/** How its core function takes the value; `EXACT` when left out. */
	readonly rule?: DeploymentSwitchRule;
	/** The function the core asks before it runs the code path; the console reads the switch by it and nothing else. */
	readonly isOn: CoreSwitchReading;
}

/**
 * A variable's value for a core function that takes the value itself. An unset variable goes in as empty, which those
 * functions read exactly as unset: given nothing, they would read this process's own variable instead.
 */
function valueOrEmpty(env: Record<string, string | undefined>, variable: string): string {
	return env[variable] ?? '';
}

/**
 * The switches of the core's own code paths, each read by the function its code path asks. The user API tokens, the
 * embed tokens and the API call log read the value trimmed and in any case, take more words than `true` and `false`,
 * and never find a value they do not understand.
 */
export const CORE_DEPLOYMENT_SWITCHES: readonly ICoreDeploymentSwitch[] = [
	{ environmentVariable: 'GAUZY_TASK_TRASH_ENABLED', codePath: CoreCodePath.TASK_TRASH, isOn: isTaskTrashEnabled },
	{
		environmentVariable: USER_API_TOKENS_ENV,
		codePath: CoreCodePath.USER_API_TOKENS,
		rule: DeploymentSwitchRule.TRIMMED,
		isOn: (env) => isUserApiTokensEnabled(valueOrEmpty(env, USER_API_TOKENS_ENV))
	},
	{
		environmentVariable: 'GAUZY_TIMER_REMINDERS_ENABLED',
		codePath: CoreCodePath.TIMER_REMINDERS,
		isOn: isTimerRemindersEnabled
	},
	{
		environmentVariable: 'GAUZY_MEETING_REMINDERS_ENABLED',
		codePath: CoreCodePath.MEETING_REMINDERS,
		isOn: isMeetingRemindersEnabled
	},
	{
		environmentVariable: 'GAUZY_TASK_DUE_REMINDERS_ENABLED',
		codePath: CoreCodePath.TASK_DUE_REMINDERS,
		isOn: isTaskDueRemindersEnabled
	},
	{
		environmentVariable: EMBED_TOKENS_ENV,
		codePath: CoreCodePath.EMBED_TOKENS,
		rule: DeploymentSwitchRule.TRIMMED,
		isOn: (env) => isEmbedEnabled(valueOrEmpty(env, EMBED_TOKENS_ENV))
	},
	{ environmentVariable: 'GAUZY_TASK_VIEWS_ENABLED', codePath: CoreCodePath.TASK_VIEWS, isOn: isTaskViewsEnabled },
	{
		environmentVariable: 'GAUZY_NOTIFICATION_FANOUT_ENABLED',
		codePath: CoreCodePath.NOTIFICATION_FAN_OUT,
		isOn: isNotificationFanOutEnabled
	},
	{
		environmentVariable: 'API_CALL_LOG_ENABLED',
		codePath: CoreCodePath.API_CALL_LOG,
		rule: DeploymentSwitchRule.TRIMMED,
		isOn: resolveApiCallLogEnabled
	}
];

/** How a core switch's variable is set, and whether the core runs its code path. */
export interface ICoreSwitchReading {
	setting: DeploymentSwitchSetting;
	enabled: boolean;
}

function ignoreComplaint(): void {
	return undefined;
}

/**
 * Whether the core runs the switch's code path while its variable is unset.
 *
 * @param entry The switch.
 */
export function coreSwitchDefaultOf(entry: ICoreDeploymentSwitch): boolean {
	return entry.isOn({}, ignoreComplaint);
}

function coreSwitchSettingOf(
	entry: ICoreDeploymentSwitch,
	env: Record<string, string | undefined>,
	enabled: boolean,
	isUnderstood: boolean
): DeploymentSwitchSetting {
	const asWritten = deploymentSwitchSettingOf(env[entry.environmentVariable], entry.rule);
	if (asWritten === DeploymentSwitchSetting.UNSET) {
		return DeploymentSwitchSetting.UNSET;
	}
	if (!isUnderstood) {
		return DeploymentSwitchSetting.UNRECOGNIZED;
	}
	if (enabled) {
		return DeploymentSwitchSetting.ON;
	}
	return DeploymentSwitchSetting.OFF;
}

/**
 * How a core switch's variable is set and whether the core runs its code path in a process started with `env`, both
 * by the core's own function: a value is on or off as that function reads it, and not understood only where that
 * function says so. What it says is dropped, so nothing here logs.
 *
 * @param entry The switch.
 * @param env The variables of the process.
 */
export function readCoreSwitch(
	entry: ICoreDeploymentSwitch,
	env: Record<string, string | undefined>
): ICoreSwitchReading {
	const complaints: string[] = [];
	const enabled = entry.isOn(env, (message) => complaints.push(message));
	const isUnderstood = complaints.length === 0;
	const setting = coreSwitchSettingOf(entry, env, enabled, isUnderstood);
	return { setting, enabled };
}

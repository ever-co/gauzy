jest.mock('@gauzy/config', () => ({ environment: {}, getConfig: () => ({ plugins: [] }) }));
jest.mock('@gauzy/core', () => ({
	...jest.requireActual('../testing/core-switch-readings').coreSwitchReadings(),
	SettingSource: jest.requireActual('@gauzy/core/src/lib/tenant/tenant-setting/setting-resolution').SettingSource,
	FeatureService: class FeatureService {}
}));

import { DynamicModule, NotFoundException, Type } from '@nestjs/common';
import { GauzyCorePlugin } from '@gauzy/plugin';
import {
	FeatureService,
	isEmbedEnabled,
	isMeetingRemindersEnabled,
	isNotificationFanOutEnabled,
	isTaskDueRemindersEnabled,
	isTimerRemindersEnabled,
	resolveApiCallLogEnabled
} from '@gauzy/core';
import {
	CORE_DEPLOYMENT_SWITCHES,
	CoreCodePath,
	DEPLOYMENT_SWITCHES,
	DeploymentSwitchSetting
} from './deployment-switches';
import { DeploymentSwitchesService } from './deployment-switches.service';
import { IInstallationProcess } from './installation-process';
import { IDeploymentSwitchView } from './installation.types';

class ChatPlugin {}
class EverStatsPlugin {}
class InboxPlugin {}
class InboxDeliveryPlugin {}
class DocsLivePlugin {}

@GauzyCorePlugin({
	features: [
		{ code: 'FEATURE_INTEGRATION_HUB', name: 'Integration hub' },
		{ code: 'FEATURE_INTEGRATION_HUB_TARGETS', name: 'Integration hub targets' }
	]
})
class IntegrationHubPlugin {}

function serviceOver(
	env: Record<string, string | undefined>,
	plugins: Array<DynamicModule | Type<unknown>>,
	catalogue: string[] = []
) {
	const features = {
		find: jest.fn(async () => catalogue.map((code) => ({ code })))
	};
	const installation: IInstallationProcess = { env, environment: {} as never, plugins: () => plugins };
	const service = new DeploymentSwitchesService(features as unknown as FeatureService, installation);
	return { service, features };
}

function switchOf(views: IDeploymentSwitchView[], variable: string): IDeploymentSwitchView {
	return views.find((view) => view.environmentVariable === variable);
}

interface IRouteGuard {
	canActivate(): boolean;
}

type RouteGuardClass = new () => IRouteGuard;

const { TaskTrashEnabledGuard } = jest.requireActual<{ TaskTrashEnabledGuard: RouteGuardClass }>(
	'@gauzy/core/src/lib/tasks/task-trash-enabled'
);
const { TaskViewsEnabledGuard } = jest.requireActual<{ TaskViewsEnabledGuard: RouteGuardClass }>(
	'@gauzy/core/src/lib/tasks/task-views-enabled'
);
const { UserApiTokensEnabledGuard } = jest.requireActual<{ UserApiTokensEnabledGuard: RouteGuardClass }>(
	'@gauzy/core/src/lib/auth/user-api-token/user-api-tokens-enabled.guard'
);

/** Whether a guard lets its routes answer: a route whose switch is off answers 404. */
function letsThrough(guard: IRouteGuard): boolean {
	try {
		return guard.canActivate();
	} catch (error) {
		if (error instanceof NotFoundException) {
			return false;
		}
		throw error;
	}
}

/**
 * What each core code path asks before it runs, asked as the code path asks it, on this process's variables: the
 * guards of the trash, views and token routes, the module list of the API for the reminders, the follower service,
 * the embed guard and the call log middleware.
 */
const CODE_PATH_GATES: Record<string, () => boolean> = {
	GAUZY_TASK_TRASH_ENABLED: () => letsThrough(new TaskTrashEnabledGuard()),
	GAUZY_USER_API_TOKENS_ENABLED: () => letsThrough(new UserApiTokensEnabledGuard()),
	GAUZY_TIMER_REMINDERS_ENABLED: () => isTimerRemindersEnabled(process.env),
	GAUZY_MEETING_REMINDERS_ENABLED: () => isMeetingRemindersEnabled(process.env),
	GAUZY_TASK_DUE_REMINDERS_ENABLED: () => isTaskDueRemindersEnabled(process.env),
	GAUZY_EMBED_TOKENS_ENABLED: () => isEmbedEnabled(),
	GAUZY_TASK_VIEWS_ENABLED: () => letsThrough(new TaskViewsEnabledGuard()),
	GAUZY_NOTIFICATION_FANOUT_ENABLED: () => isNotificationFanOutEnabled(process.env),
	API_CALL_LOG_ENABLED: () => resolveApiCallLogEnabled(process.env)
};

function setProcessVariable(name: string, value: string | undefined): void {
	if (value === undefined) {
		delete process.env[name];
		return;
	}
	process.env[name] = value;
}

describe('DeploymentSwitchesService', () => {
	it('lists every switch the API reads at boot, in its order', async () => {
		const { service } = serviceOver({}, []);

		const views = await service.list();

		expect(views.map((view) => view.environmentVariable)).toEqual(
			[...DEPLOYMENT_SWITCHES, ...CORE_DEPLOYMENT_SWITCHES].map((entry) => entry.environmentVariable)
		);
	});

	it('says how each variable is set and where the answer comes from', async () => {
		const { service } = serviceOver(
			{ GAUZY_CHAT_ENABLED: 'true', GAUZY_REALTIME_ENABLED: 'false', GAUZY_INBOX_ENABLED: 'yes' },
			[ChatPlugin]
		);

		const views = await service.list();

		expect(switchOf(views, 'GAUZY_CHAT_ENABLED')).toMatchObject({
			setting: DeploymentSwitchSetting.ON,
			source: 'ENVIRONMENT',
			enabled: true
		});
		expect(switchOf(views, 'GAUZY_REALTIME_ENABLED')).toMatchObject({
			setting: DeploymentSwitchSetting.OFF,
			source: 'ENVIRONMENT',
			enabled: false
		});
		expect(switchOf(views, 'GAUZY_INBOX_ENABLED')).toMatchObject({
			setting: DeploymentSwitchSetting.UNRECOGNIZED,
			source: 'DEFAULT',
			enabled: false
		});
		expect(switchOf(views, 'GAUZY_TASK_AUTOMATIONS_ENABLED')).toMatchObject({
			setting: DeploymentSwitchSetting.UNSET,
			source: 'DEFAULT',
			enabled: false
		});
	});

	it('never repeats the value of a variable it does not understand', async () => {
		const { service } = serviceOver({ GAUZY_CHAT_ENABLED: 'planted-switch-value-7f3a' }, []);

		const views = await service.list();

		expect(JSON.stringify(views)).not.toContain('planted-switch-value-7f3a');
	});

	it('reports a switch on only where this process loaded its plugins', async () => {
		const { service } = serviceOver({ GAUZY_CHAT_ENABLED: 'true' }, []);

		const views = await service.list();

		expect(switchOf(views, 'GAUZY_CHAT_ENABLED')).toMatchObject({
			setting: DeploymentSwitchSetting.ON,
			enabled: false
		});
	});

	it('reports a switch that is on by default as on while it is unset', async () => {
		const { service } = serviceOver({}, [EverStatsPlugin]);

		const views = await service.list();

		expect(switchOf(views, 'EVER_STATS_ENABLED')).toMatchObject({
			defaultEnabled: true,
			setting: DeploymentSwitchSetting.UNSET,
			enabled: true
		});
	});

	it('tells apart two switches that load the same plugin', async () => {
		const { service } = serviceOver(
			{ GAUZY_INBOX_ENABLED: 'true', GAUZY_INBOX_NOTIFICATION_EMAIL_ENABLED: 'true' },
			[InboxPlugin, InboxDeliveryPlugin]
		);

		const views = await service.list();

		expect(switchOf(views, 'GAUZY_INBOX_NOTIFICATION_EMAIL_ENABLED').enabled).toBe(true);
		expect(switchOf(views, 'GAUZY_INBOX_WEB_PUSH_ENABLED').enabled).toBe(false);
	});

	it('reads each switch by the rule its plugin reads it with: blanks around the value count for live docs only', async () => {
		const { service } = serviceOver({ GAUZY_DOCS_LIVE_ENABLED: ' true ', GAUZY_CHAT_ENABLED: ' true ' }, [
			DocsLivePlugin
		]);

		const views = await service.list();

		expect(switchOf(views, 'GAUZY_DOCS_LIVE_ENABLED')).toMatchObject({
			setting: DeploymentSwitchSetting.ON,
			source: 'ENVIRONMENT',
			enabled: true
		});
		expect(switchOf(views, 'GAUZY_CHAT_ENABLED')).toMatchObject({
			setting: DeploymentSwitchSetting.UNRECOGNIZED,
			source: 'DEFAULT',
			enabled: false
		});
	});

	describe('a switch whose plugins no other switch loads', () => {
		const sharedPlugins = new Set(
			DEPLOYMENT_SWITCHES.flatMap((entry) => entry.plugins).filter(
				(name, index, all) => all.indexOf(name) !== index
			)
		);
		const ownSwitches = DEPLOYMENT_SWITCHES.filter((entry) =>
			entry.plugins.every((name) => !sharedPlugins.has(name))
		);
		const values = [undefined, '', 'true', 'false', ' true ', ' false ', 'TRUE', 'yes'];
		const cases = ownSwitches.flatMap((entry) =>
			values.flatMap((value) => [true, false].map((loaded) => ({ entry, value, loaded })))
		);

		/** A plugin class under the name the API loads it by. */
		function pluginNamed(name: string): Type<unknown> {
			return { [name]: class {} }[name];
		}

		it.each(cases)(
			'never reads $entry.environmentVariable=$value differently from whether its plugin loaded ($loaded)',
			async ({ entry, value, loaded }) => {
				const plugins = loaded ? entry.plugins.map(pluginNamed) : [];
				const { service } = serviceOver({ [entry.environmentVariable]: value }, plugins);

				const views = await service.list();

				expect(switchOf(views, entry.environmentVariable).enabled).toBe(loaded);
			}
		);
	});

	it('says whether the catalogue holds the rows of the features each switch brings', async () => {
		const { service, features } = serviceOver(
			{ GAUZY_INTEGRATION_HUB_ENABLED: 'true' },
			[IntegrationHubPlugin],
			['FEATURE_INTEGRATION_HUB', 'FEATURE_CHAT']
		);

		const views = await service.list();

		expect(switchOf(views, 'GAUZY_CHAT_ENABLED').features).toEqual([{ code: 'FEATURE_CHAT', inCatalogue: true }]);
		expect(switchOf(views, 'GAUZY_INTEGRATION_HUB_ENABLED').features).toEqual([
			{ code: 'FEATURE_INTEGRATION_HUB', inCatalogue: true },
			{ code: 'FEATURE_INTEGRATION_HUB_TARGETS', inCatalogue: false }
		]);
		expect(switchOf(views, 'GAUZY_CUSTOM_FIELDS_ENABLED').features).toEqual([
			{ code: 'FEATURE_CUSTOM_FIELDS', inCatalogue: false },
			{ code: 'FEATURE_CUSTOM_RECORD_TYPES', inCatalogue: false }
		]);
		expect(switchOf(views, 'GAUZY_ADVANCED_ACCESS_ENABLED').features).toEqual([
			{ code: 'FEATURE_ADVANCED_ACCESS', inCatalogue: false },
			{ code: 'FEATURE_ACCESS_RECORD_RULES', inCatalogue: false },
			{ code: 'FEATURE_ACCESS_DIRECTORY', inCatalogue: false },
			{ code: 'FEATURE_ACCESS_PRIVACY', inCatalogue: false }
		]);
		expect(features.find).toHaveBeenCalledTimes(1);
	});

	describe('a switch of a core code path', () => {
		const values = [
			undefined,
			'',
			'  ',
			'true',
			'false',
			' true ',
			'TRUE',
			'yes',
			'1',
			'on',
			'no',
			'0',
			'off',
			'maybe'
		];
		const cases = CORE_DEPLOYMENT_SWITCHES.flatMap((entry) => values.map((value) => ({ entry, value })));
		const processValues = CORE_DEPLOYMENT_SWITCHES.map((entry) => ({
			name: entry.environmentVariable,
			value: process.env[entry.environmentVariable]
		}));
		let warn: jest.SpyInstance;

		beforeEach(() => {
			warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
		});

		afterEach(() => {
			warn.mockRestore();
			for (const { name, value } of processValues) {
				setProcessVariable(name, value);
			}
		});

		it('covers each core code path the core turns on by a variable', () => {
			expect(CORE_DEPLOYMENT_SWITCHES.map((entry) => entry.environmentVariable)).toEqual(
				Object.keys(CODE_PATH_GATES)
			);
		});

		it.each(CORE_DEPLOYMENT_SWITCHES)(
			'names $environmentVariable, the variable its code path reads',
			({ environmentVariable }) => {
				const gate = CODE_PATH_GATES[environmentVariable];

				setProcessVariable(environmentVariable, 'true');
				const onWhenTrue = gate();
				setProcessVariable(environmentVariable, 'false');
				const onWhenFalse = gate();

				expect(onWhenTrue).toBe(true);
				expect(onWhenFalse).toBe(false);
			}
		);

		it.each(cases)(
			'reads $entry.environmentVariable=$value on exactly when its code path is on',
			async ({ entry, value }) => {
				setProcessVariable(entry.environmentVariable, value);
				const { service } = serviceOver({ [entry.environmentVariable]: value }, []);

				const views = await service.list();

				const codePathIsOn = CODE_PATH_GATES[entry.environmentVariable]();
				expect(switchOf(views, entry.environmentVariable).enabled).toBe(codePathIsOn);
			}
		);

		it('says how each variable is set as its core function reads it, and where the answer comes from', async () => {
			const { service } = serviceOver(
				{
					GAUZY_TASK_TRASH_ENABLED: 'true',
					GAUZY_NOTIFICATION_FANOUT_ENABLED: 'false',
					GAUZY_TASK_VIEWS_ENABLED: 'yes',
					GAUZY_USER_API_TOKENS_ENABLED: ' Yes ',
					GAUZY_EMBED_TOKENS_ENABLED: '   ',
					API_CALL_LOG_ENABLED: 'off'
				},
				[]
			);

			const views = await service.list();

			expect(switchOf(views, 'GAUZY_TASK_TRASH_ENABLED')).toEqual({
				environmentVariable: 'GAUZY_TASK_TRASH_ENABLED',
				codePath: CoreCodePath.TASK_TRASH,
				plugins: [],
				defaultEnabled: false,
				setting: DeploymentSwitchSetting.ON,
				source: 'ENVIRONMENT',
				enabled: true,
				features: []
			});
			expect(switchOf(views, 'GAUZY_NOTIFICATION_FANOUT_ENABLED')).toMatchObject({
				setting: DeploymentSwitchSetting.OFF,
				source: 'ENVIRONMENT',
				enabled: false
			});
			expect(switchOf(views, 'GAUZY_TASK_VIEWS_ENABLED')).toMatchObject({
				setting: DeploymentSwitchSetting.UNRECOGNIZED,
				source: 'DEFAULT',
				enabled: false
			});
			expect(switchOf(views, 'GAUZY_USER_API_TOKENS_ENABLED')).toMatchObject({
				setting: DeploymentSwitchSetting.ON,
				source: 'ENVIRONMENT',
				enabled: true
			});
			expect(switchOf(views, 'GAUZY_EMBED_TOKENS_ENABLED')).toMatchObject({
				setting: DeploymentSwitchSetting.UNSET,
				source: 'DEFAULT',
				enabled: false
			});
			expect(switchOf(views, 'API_CALL_LOG_ENABLED')).toMatchObject({
				defaultEnabled: true,
				setting: DeploymentSwitchSetting.OFF,
				source: 'ENVIRONMENT',
				enabled: false
			});
			expect(switchOf(views, 'GAUZY_TIMER_REMINDERS_ENABLED')).toMatchObject({
				setting: DeploymentSwitchSetting.UNSET,
				source: 'DEFAULT',
				enabled: false
			});
		});

		it('keeps the API call log on while its variable is unset, as it always was', async () => {
			const { service } = serviceOver({}, []);

			const views = await service.list();

			expect(switchOf(views, 'API_CALL_LOG_ENABLED')).toMatchObject({
				codePath: CoreCodePath.API_CALL_LOG,
				defaultEnabled: true,
				setting: DeploymentSwitchSetting.UNSET,
				source: 'DEFAULT',
				enabled: true
			});
		});

		/** What the code path does while its variable is unset, and the value that turns it the other way. */
		function unsetReadingAndFlipOf(variable: string): { unsetReading: boolean; flip: string } {
			setProcessVariable(variable, undefined);
			const unsetReading = CODE_PATH_GATES[variable]();
			if (unsetReading) {
				return { unsetReading, flip: 'false' };
			}
			return { unsetReading, flip: 'true' };
		}

		it.each(['GAUZY_USER_API_TOKENS_ENABLED', 'GAUZY_EMBED_TOKENS_ENABLED'])(
			'keeps the default of %s off while the switch is on',
			async (variable) => {
				setProcessVariable(variable, 'true');
				const { service } = serviceOver({ [variable]: 'true' }, []);

				const views = await service.list();

				expect(switchOf(views, variable)).toMatchObject({ defaultEnabled: false, enabled: true });
			}
		);

		it.each(CORE_DEPLOYMENT_SWITCHES)(
			'reads the default of $environmentVariable as its code path runs while it is unset, whatever it is set to',
			async ({ environmentVariable }) => {
				const { unsetReading, flip } = unsetReadingAndFlipOf(environmentVariable);
				setProcessVariable(environmentVariable, flip);
				const { service } = serviceOver({ [environmentVariable]: flip }, []);

				const views = await service.list();

				expect(switchOf(views, environmentVariable)).toMatchObject({
					defaultEnabled: unsetReading,
					enabled: !unsetReading
				});
			}
		);

		it.each(CORE_DEPLOYMENT_SWITCHES)(
			'reads $environmentVariable from the variables of the installation only',
			async ({ environmentVariable }) => {
				const { unsetReading, flip } = unsetReadingAndFlipOf(environmentVariable);
				setProcessVariable(environmentVariable, flip);
				const { service } = serviceOver({}, []);

				const views = await service.list();

				expect(switchOf(views, environmentVariable)).toMatchObject({
					setting: DeploymentSwitchSetting.UNSET,
					enabled: unsetReading
				});
			}
		);

		it('never repeats the value of a core variable, nor logs anything', async () => {
			const planted = 'planted-core-switch-value-4b9e';
			const env = Object.fromEntries(
				CORE_DEPLOYMENT_SWITCHES.map((entry) => [entry.environmentVariable, planted])
			);
			const { service } = serviceOver(env, []);

			const views = await service.list();

			expect(JSON.stringify(views)).not.toContain(planted);
			expect(warn).not.toHaveBeenCalled();
		});
	});
});

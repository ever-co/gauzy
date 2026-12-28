/**
 * The plugin's contributions, read the way the platform reads them at boot: the kernel's registries, built from a
 * configured plugin list that holds this plugin only.
 */
// The core barrel boots the whole application graph; the plugin's migrations call only its migration helpers.
jest.mock('@gauzy/core', () => jest.requireActual('@gauzy/core/src/lib/database/migration-helpers'));
jest.mock('@gauzy/config', () => ({
	...jest.requireActual('@gauzy/config'),
	getConfig: () => ({ plugins: [jest.requireActual('./ai-agents.plugin').AiAgentsPlugin] })
}));

import 'reflect-metadata';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { FeatureEnum } from '@gauzy/contracts';
import {
	getEntitiesFromPlugins,
	getFeaturesFromPlugins,
	getMigrationsFromPlugins,
	getPermissionsFromPlugins,
	getSettingsFromPlugins,
	getSubscribersFromPlugins
} from '@gauzy/plugin';
import { FEATURE_AI_AGENTS } from './ai-agents.features';
import { AiAgentsModule } from './ai-agents.module';
import { AiAgentsPlugin, AiAgentsSchedulePlugin } from './ai-agents.plugin';

type Registries = typeof import('@gauzy/core/src/lib/plugin-contributions/plugin-contribution.registry');

const { PluginFeatureRegistry, PluginSettingRegistry } = jest.requireActual<Registries>(
	'@gauzy/core/src/lib/plugin-contributions/plugin-contribution.registry'
);

/** A kernel registry, filled from the configured plugin list as at boot. */
function bootRegistry<T extends { onModuleInit(): void }>(Registry: new () => T): T {
	const registry = new Registry();
	registry.onModuleInit();
	return registry;
}

/** The entries of one list in a module's metadata. */
function metadataOf(module: unknown, key: string): unknown[] {
	return Reflect.getMetadata(key, module as object) ?? [];
}

beforeAll(() => {
	jest.spyOn(console, 'log').mockImplementation(() => undefined);
});

afterAll(() => {
	jest.restoreAllMocks();
});

describe('AiAgentsPlugin', () => {
	it('adds one feature to the feature catalogue, off for every tenant and depending on none', () => {
		const features = bootRegistry(PluginFeatureRegistry);
		const builtIn: string[] = Object.values(FeatureEnum);

		expect(features.codes).toEqual(['FEATURE_AI_AGENTS']);
		expect(features.find('FEATURE_AI_AGENTS')).toMatchObject({ defaultEnabled: false, dependsOn: [] });
		expect(FEATURE_AI_AGENTS).toBe('FEATURE_AI_AGENTS');
		expect(builtIn).not.toContain('FEATURE_AI_AGENTS');
	});

	it('adds its nine settings to the setting registry', () => {
		const settings = bootRegistry(PluginSettingRegistry);

		expect(settings.find('ai.confirmationExpiryHours')).toMatchObject({ type: 'number', default: 72 });
		expect(getSettingsFromPlugins([AiAgentsPlugin]).map(({ key }) => settings.find(key)?.key)).toEqual([
			'ai.maskedFields',
			'ai.webToolsEnabled',
			'ai.confirmationExpiryHours',
			'ai.mcp.enabled',
			'ai.mcp.serverName',
			'ai.mcp.instructions',
			'ai.mcp.groups',
			'ai.mcp.previewByDefault',
			'ai.mcp.hideFailingTools'
		]);
	});

	it('changes nothing for a tenant on its own: no table, subscriber, route or provider', () => {
		expect(getEntitiesFromPlugins([AiAgentsPlugin])).toEqual([]);
		expect(getSubscribersFromPlugins([AiAgentsPlugin])).toEqual([]);
		expect(metadataOf(AiAgentsModule, MODULE_METADATA.CONTROLLERS)).toEqual([]);
		expect(metadataOf(AiAgentsModule, MODULE_METADATA.PROVIDERS)).toEqual([]);
		expect(metadataOf(AiAgentsModule, MODULE_METADATA.IMPORTS)).toEqual([]);
	});
});

describe('AiAgentsSchedulePlugin', () => {
	it('gives the worker nothing the API owns', () => {
		const schedules = [AiAgentsSchedulePlugin];

		expect(getMigrationsFromPlugins(schedules)).toEqual([]);
		expect(getEntitiesFromPlugins(schedules)).toEqual([]);
		expect(getPermissionsFromPlugins(schedules)).toEqual([]);
		expect(getFeaturesFromPlugins(schedules)).toEqual([]);
		expect(getSettingsFromPlugins(schedules)).toEqual([]);
		expect(metadataOf(AiAgentsSchedulePlugin, MODULE_METADATA.IMPORTS)).toEqual([]);
	});
});

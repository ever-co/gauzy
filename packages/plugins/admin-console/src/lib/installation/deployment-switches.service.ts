import { DynamicModule, Inject, Injectable, Type } from '@nestjs/common';
import { In } from 'typeorm';
import { FeatureEnum } from '@gauzy/contracts';
import { FeatureService, SettingSource } from '@gauzy/core';
import { getFeaturesFromPlugins } from '@gauzy/plugin';
import { pluginClassName } from '../common/plugin-class-name';
import {
	CORE_DEPLOYMENT_SWITCHES,
	coreSwitchDefaultOf,
	DEPLOYMENT_SWITCHES,
	DeploymentSwitchSetting,
	deploymentSwitchSettingOf,
	ICoreDeploymentSwitch,
	IDeploymentSwitch,
	isAskedFor,
	readCoreSwitch,
	sharesItsPlugins
} from './deployment-switches';
import { INSTALLATION_PROCESS, IInstallationProcess } from './installation-process';
import { IDeploymentSwitchView } from './installation.types';

type LoadedPlugins = ReadonlyMap<string, DynamicModule | Type<unknown>>;

function sourceOf(setting: DeploymentSwitchSetting): SettingSource.ENVIRONMENT | SettingSource.DEFAULT {
	const isStated = setting === DeploymentSwitchSetting.ON || setting === DeploymentSwitchSetting.OFF;
	if (isStated) {
		return SettingSource.ENVIRONMENT;
	}
	return SettingSource.DEFAULT;
}

function loadedPluginsOf(entry: IDeploymentSwitch, loaded: LoadedPlugins): Array<DynamicModule | Type<unknown>> {
	return entry.plugins.filter((name) => loaded.has(name)).map((name) => loaded.get(name));
}

function isLoaded(entry: IDeploymentSwitch, loaded: LoadedPlugins): boolean {
	return entry.plugins.every((name) => loaded.has(name));
}

/**
 * Whether the switch is on in this process. A switch whose plugins no other switch loads is on exactly when they are
 * loaded, whatever the console makes of its variable; where two switches load one plugin, the switch's own setting
 * tells them apart.
 */
function isOn(entry: IDeploymentSwitch, setting: DeploymentSwitchSetting, loaded: LoadedPlugins): boolean {
	if (!isLoaded(entry, loaded)) {
		return false;
	}
	if (!sharesItsPlugins(entry)) {
		return true;
	}
	return isAskedFor(entry, setting);
}

/**
 * The feature codes a switch brings: those the core catalogue declares for its plugins, and those its plugins
 * contribute themselves where this process loaded them.
 */
function featureCodesOf(entry: IDeploymentSwitch, loaded: LoadedPlugins): string[] {
	const contributed = getFeaturesFromPlugins(loadedPluginsOf(entry, loaded)).map((feature) => feature.code);
	const declared = entry.featureCodes ?? [];
	return [...new Set([...declared, ...contributed])];
}

/**
 * The deployment switches of this process, for the section of the features page: for each, its variable, how the
 * variable is set (never its value), whether this process loaded its plugins, and whether the feature catalogue
 * holds the rows of the features they bring. Then the switches of the core's own code paths, each read by the function
 * its code path asks. Nothing here changes a switch: it is set in the environment.
 */
@Injectable()
export class DeploymentSwitchesService {
	constructor(
		private readonly features: FeatureService,
		@Inject(INSTALLATION_PROCESS) private readonly installation: IInstallationProcess
	) {}

	/** Every plugin switch, in the order the API loads its plugins, then every core switch. */
	async list(): Promise<IDeploymentSwitchView[]> {
		const loaded = this.loadedPlugins();
		const codes = DEPLOYMENT_SWITCHES.map((entry) => featureCodesOf(entry, loaded));
		const catalogue = await this.catalogueCodes(codes.flat());
		const pluginSwitches = DEPLOYMENT_SWITCHES.map((entry, index) =>
			this.viewOf(entry, loaded, codes[index], catalogue)
		);
		const coreSwitches = CORE_DEPLOYMENT_SWITCHES.map((entry) => this.coreViewOf(entry));
		return [...pluginSwitches, ...coreSwitches];
	}

	private coreViewOf(entry: ICoreDeploymentSwitch): IDeploymentSwitchView {
		const { setting, enabled } = readCoreSwitch(entry, this.installation.env);
		return {
			environmentVariable: entry.environmentVariable,
			codePath: entry.codePath,
			plugins: [],
			defaultEnabled: coreSwitchDefaultOf(entry),
			setting,
			source: sourceOf(setting),
			enabled,
			features: []
		};
	}

	private viewOf(
		entry: IDeploymentSwitch,
		loaded: LoadedPlugins,
		codes: string[],
		catalogue: ReadonlySet<string>
	): IDeploymentSwitchView {
		const setting = deploymentSwitchSettingOf(this.installation.env[entry.environmentVariable], entry.rule);
		const enabled = isOn(entry, setting, loaded);
		return {
			environmentVariable: entry.environmentVariable,
			plugins: [...entry.plugins],
			defaultEnabled: entry.defaultEnabled,
			setting,
			source: sourceOf(setting),
			enabled,
			features: codes.map((code) => ({ code, inCatalogue: catalogue.has(code) }))
		};
	}

	/** The plugins this process loaded, by class name. */
	private loadedPlugins(): LoadedPlugins {
		const plugins = this.installation.plugins();
		return new Map(plugins.map((plugin) => [pluginClassName(plugin), plugin]));
	}

	/** Which of the codes the feature catalogue holds a row for. */
	private async catalogueCodes(codes: string[]): Promise<ReadonlySet<string>> {
		const distinct = [...new Set(codes)];
		if (distinct.length === 0) {
			return new Set();
		}
		const rows = await this.features.find({ where: { code: In(distinct as FeatureEnum[]) } });
		return new Set(rows.map((row) => row.code));
	}
}

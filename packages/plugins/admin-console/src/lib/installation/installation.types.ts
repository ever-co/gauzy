import { SettingSource } from '@gauzy/core';
import { CoreCodePath, DeploymentSwitchSetting } from './deployment-switches';
import { InstallationValueKind } from './installation-value-mask';

/** Where an installation value comes from: the environment, the installation's global setting, or the default. */
export type InstallationValueSource = SettingSource.ENVIRONMENT | SettingSource.GLOBAL | SettingSource.DEFAULT;

/** A feature code a deployment switch's plugins bring, and whether the feature catalogue holds its row. */
export interface IDeploymentSwitchFeature {
	code: string;
	inCatalogue: boolean;
}

/** One deployment switch as the features page reads it; read-only, since a switch is set in the environment. */
export interface IDeploymentSwitchView {
	environmentVariable: string;
	/** The code path of the core the switch turns on or off; left out for a switch that loads plugins. */
	codePath?: CoreCodePath;
	/** The plugins it loads, by class name; none for a switch of a core code path. */
	plugins: string[];
	defaultEnabled: boolean;
	setting: DeploymentSwitchSetting;
	source: SettingSource.ENVIRONMENT | SettingSource.DEFAULT;
	/** Whether this process applies the switch: it loaded the switch's plugins, or runs its core code path. */
	enabled: boolean;
	features: IDeploymentSwitchFeature[];
}

/** The areas the installation settings page groups its values in. */
export enum InstallationSettingArea {
	PUBLIC_ADDRESS = 'PUBLIC_ADDRESS',
	REGISTRATION = 'REGISTRATION',
	DEMO = 'DEMO',
	RATE_LIMITS = 'RATE_LIMITS',
	SIGN_IN_LIMITS = 'SIGN_IN_LIMITS',
	UPLOADS = 'UPLOADS',
	QUEUES = 'QUEUES',
	FILE_STORAGE = 'FILE_STORAGE',
	MONITORING = 'MONITORING'
}

/** One effective installation value with its source; a secret says only whether it is set. */
export interface IInstallationSettingView {
	key: string;
	area: InstallationSettingArea;
	kind: InstallationValueKind;
	environmentVariable: string | null;
	/** The global setting the platform reads above the environment, when it reads one. */
	globalSetting: string | null;
	source: InstallationValueSource;
	/** Whether the variable is set but its reader refused the value and uses the default instead. */
	environmentIgnored: boolean;
	masked: boolean;
	isSet: boolean;
	value: boolean | number | string | null;
	/** Whether the operator may change it here: only a value the platform reads from its global setting. */
	writable: boolean;
}

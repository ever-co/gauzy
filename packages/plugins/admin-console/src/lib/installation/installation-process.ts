import { DynamicModule, Type } from '@nestjs/common';
import { environment, getConfig, IEnvironment } from '@gauzy/config';

/** What the installation pages read of the running process. */
export interface IInstallationProcess {
	/** The variables the process was started with. */
	readonly env: Record<string, string | undefined>;
	/** The configuration the process computed from them, as every reader of the platform uses it. */
	readonly environment: IEnvironment;
	/** The plugins the process loaded. */
	plugins(): ReadonlyArray<DynamicModule | Type<unknown>>;
}

/** The running process, as the installation pages read it. */
export const INSTALLATION_PROCESS = 'ADMIN_CONSOLE_INSTALLATION_PROCESS';

/** @returns This process: its variables, its configuration and the plugins it loaded. */
export function currentInstallationProcess(): IInstallationProcess {
	return {
		env: process.env,
		environment,
		plugins: () => getConfig().plugins ?? []
	};
}

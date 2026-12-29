import { IPluginMetadata } from './plugin-metadata.interface';

export interface IPluginDownloadResponse {
	pathDirname: string;
	metadata: IPluginMetadata;
}

export interface IPluginDownloadStrategy {
	execute<T>(config: T): Promise<IPluginDownloadResponse>;
}

export interface ICdnDownloadConfig {
	url: string;
	/** The integrity value the publisher gave for the archive (`sha384-…`); the download is refused when it differs. */
	integrity?: string | null;
	pluginPath: string;
}

export type ILocalDownloadConfig = Pick<ICdnDownloadConfig, 'pluginPath'>;

export interface INpmDownloadConfig {
	registry?: {
		privateURL?: string;
		authToken?: string;
	};
	pkg: {
		name: string;
		version?: string;
	};
	pluginPath: string;
}

import { IPluginSource, IPluginVersion, PluginSourceType } from '@gauzy/contracts';
import { PluginInstallationEffects } from './plugin-installation.effect';

describe('PluginInstallationEffects source to install', () => {
	const version = { id: 'version-1', number: '1.0.0' } as IPluginVersion;

	it('hands the integrity value of a CDN source to the desktop app, which checks the download with it', () => {
		const source = {
			type: PluginSourceType.CDN,
			url: 'https://cdn.test/plugin.zip',
			integrity: 'sha384-published'
		} as IPluginSource;

		const { config } = (PluginInstallationEffects.prototype as any).sourceInstallAction('plugin-1', version, source);

		expect(config).toMatchObject({
			contextType: 'cdn',
			url: 'https://cdn.test/plugin.zip',
			integrity: 'sha384-published'
		});
	});
});

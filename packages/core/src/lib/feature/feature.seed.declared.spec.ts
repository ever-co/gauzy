import { declaredFeatureRows } from './feature.seed';

describe('declaredFeatureRows: the features plugins declare, on a fresh installation', () => {
	const platform = [{ code: 'FEATURE_TIME' as never, children: [{ code: 'FEATURE_TIMER' as never } as never] }];

	it('writes a row per declared code, off unless the plugin says it starts enabled', () => {
		const rows = declaredFeatureRows(platform, [
			{ code: 'FEATURE_PLUGIN_OFF', name: 'Off', description: 'Starts off', icon: 'sync-outline', link: 'pages/x' },
			{ code: 'FEATURE_PLUGIN_ON', name: 'On', defaultEnabled: true }
		]);

		expect(rows).toEqual([
			{
				name: 'Off',
				code: 'FEATURE_PLUGIN_OFF',
				description: 'Starts off',
				image: '',
				link: 'pages/x',
				status: 'info',
				icon: 'sync-outline',
				isEnabled: false
			},
			{
				name: 'On',
				code: 'FEATURE_PLUGIN_ON',
				description: '',
				image: '',
				link: '',
				status: 'info',
				icon: '',
				isEnabled: true
			}
		]);
	});

	it("leaves out a code the platform's catalogue has, as a feature or a child, and a code declared twice", () => {
		const rows = declaredFeatureRows(platform, [
			{ code: 'FEATURE_TIME', name: 'Time again' },
			{ code: 'FEATURE_TIMER', name: 'Timer again' },
			{ code: 'FEATURE_PLUGIN', name: 'First' },
			{ code: 'FEATURE_PLUGIN', name: 'Second' }
		]);

		expect(rows.map(({ code, name }) => [code, name])).toEqual([['FEATURE_PLUGIN', 'First']]);
	});
});

import { createRandomFeatureToggle, declaredFeatureRows } from './feature.seed';

describe('declaredFeatureRows: the features plugins declare, on a fresh installation', () => {
	const platform = [{ code: 'FEATURE_TIME' as never, children: [{ code: 'FEATURE_TIMER' as never } as never] }];

	it('writes a row per declared code, off unless the plugin says it starts enabled', () => {
		const rows = declaredFeatureRows(platform, [
			{
				code: 'FEATURE_PLUGIN_OFF',
				name: 'Off',
				description: 'Starts off',
				icon: 'sync-outline',
				link: 'pages/x'
			},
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

describe('createRandomFeatureToggle: the features plugins declare, for the random tenants', () => {
	it('enables a declared feature for each tenant as its declaration says, and a platform one as loaded', async () => {
		const save = jest.fn(async (rows) => rows);
		const features = [
			{ code: 'FEATURE_PLUGIN_ON', isEnabled: false },
			{ code: 'FEATURE_PLUGIN_OFF', isEnabled: true },
			{ code: 'FEATURE_DASHBOARD', isEnabled: true }
		];
		const dataSource = { getRepository: () => ({ find: async () => features }), manager: { save } };

		await createRandomFeatureToggle(dataSource as never, [{ id: 'tenant-1' }, { id: 'tenant-2' }] as never, [
			{ code: 'FEATURE_PLUGIN_ON', name: 'On', defaultEnabled: true },
			{ code: 'FEATURE_PLUGIN_OFF', name: 'Off' }
		]);

		const [toggles] = save.mock.calls[0];
		expect(toggles.map(({ feature, tenant, isEnabled }) => [feature.code, tenant.id, isEnabled])).toEqual([
			['FEATURE_PLUGIN_ON', 'tenant-1', true],
			['FEATURE_PLUGIN_ON', 'tenant-2', true],
			['FEATURE_PLUGIN_OFF', 'tenant-1', false],
			['FEATURE_PLUGIN_OFF', 'tenant-2', false],
			['FEATURE_DASHBOARD', 'tenant-1', true],
			['FEATURE_DASHBOARD', 'tenant-2', true]
		]);
	});
});

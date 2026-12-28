// `tools/tsconfig.jest-configs.json` checks this file without the Node types.
declare const process: { env: Record<string, string | undefined> };

// The specs name days, and a day begins at another moment in every time zone.
process.env['TZ'] = 'UTC';

export default {
	displayName: 'plugin-subscription-ui',
	preset: '../../../jest.preset.js',
	// test-setup starts the zone test env; the root defaults add the app-wide TestBed providers.
	setupFilesAfterEnv: ['<rootDir>/src/test-setup.ts', '<rootDir>/../../../jest.angular-defaults.ts'],
	coverageDirectory: '../../../coverage/packages/plugins/subscription-ui',
	transform: {
		'^.+\\.(ts|mjs|js|html)$': [
			'jest-preset-angular',
			{
				tsconfig: '<rootDir>/tsconfig.spec.json',
				stringifyContentPathRegex: '\\.(html|svg)$'
			}
		]
	},
	// `transformIgnorePatterns` is inherited from the root `jest.preset.js`; a project key would replace it.
	snapshotSerializers: [
		'jest-preset-angular/build/serializers/no-ng-attributes',
		'jest-preset-angular/build/serializers/ng-snapshot',
		'jest-preset-angular/build/serializers/html-comment'
	]
};

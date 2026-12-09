module.exports = {
	displayName: 'plugin-ever-connect',
	preset: '../../../jest.preset.js',
	testEnvironment: 'node',
	transform: {
		'^.+\\.[tj]s$': [
			'ts-jest',
			{
				tsconfig: '<rootDir>/tsconfig.spec.json',
				// Type errors are reported for this plugin's own files; the specs that load other workspace
				// packages from source leave their type check to those packages' own builds.
				diagnostics: { exclude: ['!**/packages/plugins/ever-connect/**'] }
			}
		]
	},
	moduleFileExtensions: ['ts', 'js', 'json', 'html'],
	// The `*.db.spec.ts` suites drop, migrate and create their tables in `beforeEach`, on SQLite and, in CI, on
	// PostgreSQL and MySQL. On a loaded CI node that took longer than Jest's 5 s default for a hook, and the tests
	// failed in setup without running (release #10's build-api run: membership-sync on MySQL, membership-resync on
	// PostgreSQL; both pass locally). This is the default for every test and hook of this project.
	testTimeout: 120_000,
	coverageDirectory: '../../../coverage/packages/plugins/ever-connect'
};

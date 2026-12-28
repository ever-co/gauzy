import { randomBytes } from 'node:crypto';

/** The secrets the production environment refuses to load without. */
const PRODUCTION_SECRETS = [
	'EXPRESS_SESSION_SECRET',
	'JWT_SECRET',
	'JWT_REFRESH_TOKEN_SECRET',
	'JWT_VERIFICATION_TOKEN_SECRET'
];

/**
 * The password of the accounts an integration imports has no default: a published one would open every account created
 * with it.
 */
describe.each(['./environment', './environment.prod'])('INTEGRATED_USER_DEFAULT_PASS in %s', (file) => {
	const inherited = process.env;

	beforeEach(() => {
		process.env = { ...inherited };
		for (const name of PRODUCTION_SECRETS) {
			process.env[name] = randomBytes(32).toString('hex');
		}
	});

	afterEach(() => {
		process.env = inherited;
	});

	const load = () => {
		let value: string | undefined;
		jest.isolateModules(() => {
			value = require(file).environment.defaultIntegratedUserPass;
		});
		return value;
	};

	it('has no default', () => {
		process.env.INTEGRATED_USER_DEFAULT_PASS = '';

		expect(load()).toBeFalsy();
	});

	it('is the value the operator set', () => {
		process.env.INTEGRATED_USER_DEFAULT_PASS = 'chosen-by-the-operator';

		expect(load()).toBe('chosen-by-the-operator');
	});
});

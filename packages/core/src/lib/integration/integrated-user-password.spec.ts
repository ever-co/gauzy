import { environment } from '@gauzy/config';
import { integratedUserPassword } from './integrated-user-password';

describe('The password of an account an integration imports', () => {
	const configured = environment.defaultIntegratedUserPass;

	afterEach(() => {
		environment.defaultIntegratedUserPass = configured;
	});

	it.each([['123456'], [''], [undefined]])('is random, and different for each account, when the setting is %p', (value) => {
		environment.defaultIntegratedUserPass = value;

		const first = integratedUserPassword();
		const second = integratedUserPassword();

		expect(first).toHaveLength(32);
		expect(first).not.toBe(second);
	});

	it('is the one the operator chose when there is one', () => {
		environment.defaultIntegratedUserPass = 'chosen-by-the-operator';

		expect(integratedUserPassword()).toBe('chosen-by-the-operator');
	});
});

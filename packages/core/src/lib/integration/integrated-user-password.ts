import { environment } from '@gauzy/config';
import { generatePassword } from '@gauzy/utils';

/** The published former default of `INTEGRATED_USER_DEFAULT_PASS`: known to anyone, so no account is created with it. */
const PUBLISHED_INTEGRATED_USER_PASSWORD = '123456';

/**
 * The password of an account created for a person an integration imports: the one the operator chose
 * (`INTEGRATED_USER_DEFAULT_PASS`), else a random one per account that nobody is told. The person then sets their own
 * through the password reset, or signs in with an e-mailed code.
 */
export function integratedUserPassword(): string {
	const configured = environment.defaultIntegratedUserPass;
	if (configured && configured !== PUBLISHED_INTEGRATED_USER_PASSWORD) {
		return configured;
	}
	return generatePassword(32);
}

import { BadRequestException, HttpStatus } from '@nestjs/common';
import { CurrentPasswordErrorCode, IAccountChangeProof } from '@gauzy/contracts';

/**
 * The environment variable that makes a person confirm a change of their own password or address: with their current
 * password, or with the sign-in code e-mailed to their current address. An account without a password has the code only.
 *
 * Off by default: the released profile forms do not ask for it. A password or a code that a client does send is always
 * checked, so a client can start asking before a deployment turns this on. It does not concern an administrator who
 * sets the password of somebody else.
 */
export const ACCOUNT_CHANGE_PASSWORD_ENV = 'ACCOUNT_CHANGE_REQUIRES_PASSWORD';

const MESSAGES: Record<CurrentPasswordErrorCode, string> = {
	[CurrentPasswordErrorCode.REQUIRED]: 'Enter your current password to change your password or email address.',
	[CurrentPasswordErrorCode.INVALID]: 'The current password is not right. Nothing was changed.',
	[CurrentPasswordErrorCode.EMAIL_CODE_REQUIRED]:
		'Enter the code e-mailed to your current address to change your password or email address.',
	[CurrentPasswordErrorCode.EMAIL_CODE_INVALID]: 'The code is not right or has expired. Nothing was changed.'
};

/** What this API takes, for a client that also talks to older ones: beside `code` over REST, in `details` over GraphQL. */
const ACCEPTED_PROOFS = { acceptsEmailCode: true };

/** The current password or the e-mailed code is missing or wrong. A 400: a 401 would sign the client out. */
export class CurrentPasswordException extends BadRequestException {
	readonly details = ACCEPTED_PROOFS;

	constructor(readonly code: CurrentPasswordErrorCode) {
		super({
			statusCode: HttpStatus.BAD_REQUEST,
			error: 'Bad Request',
			message: MESSAGES[code],
			code,
			...ACCEPTED_PROOFS
		});
	}
}

/**
 * Whether a person confirms a change of their own password or address.
 *
 * @returns True only when {@link ACCOUNT_CHANGE_PASSWORD_ENV} is `true`.
 */
export function accountChangeRequiresPassword(): boolean {
	const value = String(process.env[ACCOUNT_CHANGE_PASSWORD_ENV] ?? '');
	return value.trim().toLowerCase() === 'true';
}

/**
 * Whether a change of one's own password or address is checked: where the deployment asks for it, and whenever the
 * client sent a password or a code.
 */
export function isAccountChangeChecked({ currentPassword, currentEmailCode }: IAccountChangeProof): boolean {
	const hasProof = !!currentPassword || !!currentEmailCode;
	return hasProof || accountChangeRequiresPassword();
}

import { BadRequestException, HttpStatus } from '@nestjs/common';

/**
 * The environment variable that makes a person state their current password to change their own password or address.
 *
 * Off by default: the released profile forms do not ask for it. A current password that a client does send is always
 * checked, so a client can start asking before a deployment turns this on. It does not concern an administrator who
 * sets the password of somebody else, nor an account that has no password yet.
 */
export const ACCOUNT_CHANGE_PASSWORD_ENV = 'ACCOUNT_CHANGE_REQUIRES_PASSWORD';

/** What a client reads to show the refusal next to the right field. */
export enum CurrentPasswordErrorCode {
	REQUIRED = 'CURRENT_PASSWORD_REQUIRED',
	INVALID = 'CURRENT_PASSWORD_INVALID'
}

const MESSAGES: Record<CurrentPasswordErrorCode, string> = {
	[CurrentPasswordErrorCode.REQUIRED]: 'Enter your current password to change your password or email address.',
	[CurrentPasswordErrorCode.INVALID]: 'The current password is not right. Nothing was changed.'
};

/** The current password of the account is missing or wrong. A 400: a 401 would sign the client out. */
export class CurrentPasswordException extends BadRequestException {
	constructor(readonly code: CurrentPasswordErrorCode) {
		super({ statusCode: HttpStatus.BAD_REQUEST, error: 'Bad Request', message: MESSAGES[code], code });
	}
}

/**
 * Whether a person states their current password to change their own password or address.
 *
 * @returns True only when {@link ACCOUNT_CHANGE_PASSWORD_ENV} is `true`.
 */
export function accountChangeRequiresPassword(): boolean {
	const value = String(process.env[ACCOUNT_CHANGE_PASSWORD_ENV] ?? '');
	return value.trim().toLowerCase() === 'true';
}

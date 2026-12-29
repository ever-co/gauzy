import { BadRequestException } from '@nestjs/common';

/** The shortest password a profile update sets, as `UpdateUserDTO` and `RegisterUserDTO` ask over REST. */
export const PROFILE_PASSWORD_MIN_LENGTH = 8;

/** The shortest password an invitation is accepted with, as `AcceptInviteDTO` and the accept forms ask. */
export const INVITE_PASSWORD_MIN_LENGTH = 4;

/**
 * Refuses a password shorter than its REST twin accepts. A GraphQL input states its type only, so its resolver
 * checks the length. A password left out is not checked: the operation decides whether it needs one.
 *
 * @param password - The password in clear, as the caller sent it.
 * @param minimum - The shortest length accepted.
 * @throws BadRequestException when the password is shorter.
 */
export function assertPasswordLength(password: string | null | undefined, minimum: number): void {
	if (password === undefined || password === null) {
		return;
	}
	if (password.length < minimum) {
		throw new BadRequestException(`Password should be at least ${minimum} characters long.`);
	}
}

/**
 * 🛑 This import must stay FIRST, before any import that pulls a core service: the entity graph has
 * to finish initializing before anything applies `@IsEmployeeBelongsToOrganization()`. See the note
 * in `time-tracking/time-log/time-log.service.spec.ts`.
 */
import '../core/entities/internal';
import { EmailResetController } from './email-reset.controller';
import { EmailResetResolver } from './email-reset.resolver';

/**
 * Asking to change an address mails a code to whatever address is named, and entering one is a guess. Both are
 * limited like the sign-in codes, on either protocol. The metadata keys are those `@Throttle` writes and the global
 * throttler guard reads.
 */
const PER_MINUTE = 60_000;

const limited: Array<[string, () => unknown, number]> = [
	['POST /email-reset/request-change-email', () => EmailResetController.prototype.requestChangeEmail, 3],
	['POST /email-reset/verify-change-email', () => EmailResetController.prototype.verifyChangeEmail, 5],
	['requestEmailReset', () => EmailResetResolver.prototype.requestEmailReset, 3],
	['verifyEmailReset', () => EmailResetResolver.prototype.verifyEmailReset, 5]
];

describe('Changing an address: the limits', () => {
	it.each(limited)('%s is limited per minute', (_name, handler, limit) => {
		expect(Reflect.getMetadata('THROTTLER:LIMITdefault', handler() as object)).toBe(limit);
		expect(Reflect.getMetadata('THROTTLER:TTLdefault', handler() as object)).toBe(PER_MINUTE);
	});
});

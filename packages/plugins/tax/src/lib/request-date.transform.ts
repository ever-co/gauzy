import { TransformFnParams } from 'class-transformer';
import { isISO8601 } from 'class-validator';

/**
 * Reads a date a JSON body sent as the instant it names.
 *
 * A string has to be an ISO 8601 date on a day the calendar has. The engine's own parser rolls an impossible
 * day over, so 30 February would become 2 March and pass `@IsDate()`; such a string becomes an invalid date,
 * which `@IsDate()` refuses. Any other value is left for `@IsDate()` to judge as it was sent.
 *
 * @param params The member's value as the body carried it.
 * @returns The instant, an invalid date when the string names no real instant, or the value unchanged.
 */
export function toRequestDate({ value }: TransformFnParams): unknown {
	if (typeof value !== 'string') {
		return value;
	}
	if (!isISO8601(value, { strict: true })) {
		return new Date(Number.NaN);
	}
	return new Date(value);
}

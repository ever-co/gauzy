import { TimeOffErrorCode } from '@gauzy/contracts';

/** A request that cannot be counted. Its code is stable; the message is not. */
export class TimeOffCountError extends Error {
	/**
	 * @param code The stable code a caller answers with.
	 * @param message What is wrong, for people.
	 * @param date The day it is about, where there is one.
	 */
	constructor(
		readonly code: TimeOffErrorCode,
		message: string,
		readonly date?: string
	) {
		super(message);
		this.name = 'TimeOffCountError';
	}
}

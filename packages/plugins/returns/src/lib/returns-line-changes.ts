import { DecimalString } from '@gauzy/contracts';
import { isSameQuantity } from './returns.quantity';

/** The members a line holds as exact decimals, which a client may spell in more than one way. */
const DECIMAL_MEMBERS: readonly string[] = ['quantity', 'unitPrice'];

/**
 * Names the members of a line that an update would leave holding another value.
 *
 * A client that sends a whole line back to change its note states every member and changes one, so what is
 * compared is the value rather than whether the member was stated.
 *
 * @param line The line as stored.
 * @param changes The body of the update.
 * @param members The members to compare.
 * @returns The members the update changes.
 */
export function changedMembers(line: object, changes: object, members: readonly string[]): string[] {
	const held = line as Record<string, unknown>;
	const stated = changes as Record<string, unknown>;

	return members.filter((member) => {
		if (stated[member] === undefined) {
			return false;
		}

		if (DECIMAL_MEMBERS.includes(member)) {
			return !isSameQuantity(stated[member] as DecimalString, held[member] as DecimalString);
		}

		return (stated[member] ?? null) !== (held[member] ?? null);
	});
}

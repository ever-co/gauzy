/** What a masked value shows in place of what it hides. Always the same length, so it does not give the value's away. */
export const FIELD_MASK = '****';

/** The part a mask may keep: the first or the last characters of the value, such as `last4`. */
const KEPT_PART = /^(first|last)([1-9]\d?)$/;

/**
 * Replaces a value by its mask.
 *
 * @param value The value.
 * @param maskKeep The part to keep, such as `last4` or `first2`; `null` masks the whole value, and so does a part this
 * function does not know.
 * @returns The mask, with the kept part where one applies: only text and numbers have one, and never when it would be
 * the whole value. A value that is not there (`null` or `undefined`) is returned as it is.
 */
export function maskFieldValue(value: unknown, maskKeep: string | null | undefined): unknown {
	if (value === null || value === undefined) {
		return value;
	}
	const text = textOf(value);
	const kept = KEPT_PART.exec(maskKeep ?? '');
	if (text === undefined || !kept) {
		return FIELD_MASK;
	}
	const length = Number(kept[2]);
	if (text.length <= length) {
		return FIELD_MASK;
	}
	if (kept[1] === 'first') {
		return `${text.slice(0, length)}${FIELD_MASK}`;
	}
	return `${FIELD_MASK}${text.slice(-length)}`;
}

/** The characters of a value a mask may keep some of. */
function textOf(value: unknown): string | undefined {
	if (typeof value === 'string') {
		return value;
	}
	if (typeof value === 'number' || typeof value === 'bigint') {
		return String(value);
	}
	return undefined;
}

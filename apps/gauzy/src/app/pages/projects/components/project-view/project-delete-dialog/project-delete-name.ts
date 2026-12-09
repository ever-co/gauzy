/** Characters that take no room and cannot be typed: zero-width space, word joiner, byte order mark, soft hyphen. */
const UNSEEN = /[\u200B\u2060\uFEFF\u00AD]/g;

/** A name as it is read: spaces in a row show as one, and the ones around it do not show, nor what takes no room. */
const shownName = (name: string): string =>
	(name ?? '').replace(UNSEEN, '').normalize('NFC').replace(/\s+/g, ' ').trim();

/** Whether a typed name is the project's, letter for letter: the case matters, what does not show does not. */
export function isSameName(typed: string, name: string): boolean {
	const expected = shownName(name);
	return !!expected && shownName(typed) === expected;
}

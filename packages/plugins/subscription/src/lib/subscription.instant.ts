/**
 * Reads an instant a caller sent, over REST or GraphQL, as a `Date`.
 *
 * Text is read without the spaces around it: the `DateTime` scalar accepts `" 2026-11-26T00:00:00.000Z "` once
 * trimmed, and the engine reads the same text with its spaces as no instant at all.
 *
 * @param sent The instant as it was sent: RFC 3339 or date text, a millisecond count, or a `Date`.
 * @returns The instant.
 */
export function instantOf(sent: Date | string | number): Date {
	if (typeof sent === 'string') {
		return new Date(sent.trim());
	}

	return new Date(sent);
}

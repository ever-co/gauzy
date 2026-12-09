const LEADING_AT = /^@+/;
const QUOTE = '"';
const QUOTED_PAIR_ESCAPE = '\\';

/**
 * Whether an address is of a domain the platform never emails. The recipient's whole domain, read after the last
 * `@` of its address, is compared in any case with each blocked domain: `marie@EXAMPLE.COM` is blocked when
 * `example.com` is, while `buyer@example.com.au` and `buyer@notexample.com`, which only contain it, are emailed.
 * A recipient written with a display name (`"Marie" <marie@example.com>`) is read by the address inside its angle
 * brackets, whatever the name holds. Angle brackets inside a quoted string (`"<alias@acme.test>"@example.com`) are
 * part of the address and never delimit it.
 *
 * @param email The recipient, a bare address or one written with a display name.
 * @param blockedDomains The domains never emailed, each written with or without its leading `@`.
 */
export function isEmailOfBlockedDomain(email: string, blockedDomains: readonly string[]): boolean {
	const recipientDomain = emailDomainOf(mailboxOf(email));
	return blockedDomains.some((blockedDomain) => normalizedDomain(blockedDomain) === recipientDomain);
}

function mailboxOf(recipient: string): string {
	const openIndexes = unquotedIndexesOf(recipient, '<');
	const openIndex = openIndexes[openIndexes.length - 1];
	if (openIndex === undefined) {
		return recipient;
	}
	const closeIndex = unquotedIndexesOf(recipient, '>').find((index) => index > openIndex);
	if (closeIndex === undefined) {
		return recipient;
	}
	return recipient.slice(openIndex + 1, closeIndex);
}

function unquotedIndexesOf(text: string, wanted: string): number[] {
	const indexes: number[] = [];
	let insideQuotes = false;
	let escapedByPreviousCharacter = false;
	for (let index = 0; index < text.length; index++) {
		const character = text[index];
		if (escapedByPreviousCharacter) {
			escapedByPreviousCharacter = false;
		} else if (insideQuotes && character === QUOTED_PAIR_ESCAPE) {
			escapedByPreviousCharacter = true;
		} else if (character === QUOTE) {
			insideQuotes = !insideQuotes;
		} else if (!insideQuotes && character === wanted) {
			indexes.push(index);
		}
	}
	return indexes;
}

function emailDomainOf(address: string): string {
	const atIndex = address.lastIndexOf('@');
	if (atIndex < 0) {
		return '';
	}
	return normalizedDomain(address.slice(atIndex + 1));
}

function normalizedDomain(domain: string): string {
	const lowerCased = domain.trim().toLowerCase();
	return lowerCased.replace(LEADING_AT, '');
}

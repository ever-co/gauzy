/**
 * The values two contacts are compared by: the digits of a phone, the host name of a website, the bare words of a
 * name. `emailKey` is the same idea for an address. A key is a lookup for likely duplicates and never shown.
 *
 * Every function answers `null` for a value there is nothing to compare by, and never more characters than its column
 * holds.
 */

const PHONE_KEY_LENGTH = 32;
const WEBSITE_DOMAIN_LENGTH = 255;
const NAME_KEY_LENGTH = 255;

/**
 * The legal forms a company name can end with, in lower case and without punctuation. Forms that are an ordinary
 * last word of a business name or of a person's name (`spa`, `me`, `an`) are left out: dropping them would make two
 * different names equal.
 */
// cspell:ignore pllc kgaa sasu sarl sàrl eurl srls ltda nyrt еоод
const LEGAL_FORMS: ReadonlySet<string> = new Set([
	...['inc', 'incorporated', 'corp', 'corporation', 'co', 'company', 'llc', 'llp', 'lp', 'pllc'],
	...['ltd', 'limited', 'plc', 'pty', 'pte', 'pvt', 'private'],
	...['gmbh', 'mbh', 'ag', 'kg', 'kgaa', 'ohg', 'ug', 'gbr', 'se'],
	...['sa', 'sas', 'sasu', 'sarl', 'sàrl', 'eurl', 'snc', 'srl', 'srls', 'sl', 'slu', 'sau'],
	...['bv', 'nv', 'vof', 'ab', 'aps', 'asa', 'oy', 'oyj'],
	...['ltda', 'lda', 'sro', 'kft', 'zrt', 'nyrt', 'aş'],
	...['ооо', 'оао', 'зао', 'пао', 'ип', 'оод', 'еоод', 'ад', 'еад', 'тов']
]);

/** The digits of a phone number, without the `00` some countries dial for the `+` of an international one. */
export function phoneKeyOf(phone: string | null | undefined): string | null {
	const digits = String(phone ?? '')
		.replace(/\D/g, '')
		.replace(/^00/, '');
	return digits.slice(0, PHONE_KEY_LENGTH) || null;
}

/** The host name of a website, in lower case and without `www.`, whether or not the address states its scheme. */
export function websiteDomainOf(website: string | null | undefined): string | null {
	const address = String(website ?? '').trim();
	if (!address) {
		return null;
	}
	let host: string;
	try {
		host = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(address) ? address : `http://${address}`).hostname;
	} catch {
		return null; // Free text, such as "none yet"
	}
	const domain = host.replace(/\.$/, '').replace(/^www\.(?=.+\.)/, '');
	return domain.includes('.') ? domain.slice(0, WEBSITE_DOMAIN_LENGTH) : null;
}

/**
 * The words of a name in lower case, without punctuation, accents and the legal form a company name ends or begins
 * with: "Café Sofia, S.L." and "CAFE SOFIA" have the same key.
 *
 * The legal form goes before the accents do, so that a surname such as "Sá" is not taken for one. A name that is
 * nothing but legal forms keeps its words.
 */
export function nameKeyOf(name: string | null | undefined): string | null {
	const words = String(name ?? '')
		.normalize('NFC')
		.toLowerCase()
		.replace(/[.'’`´]/g, '')
		.split(/[^\p{L}\p{M}\p{N}]+/u)
		.filter(Boolean);

	const withoutForm = withoutLegalForms(words);
	const key = (withoutForm.length ? withoutForm : words)
		.join(' ')
		.normalize('NFKD')
		// The accents of the Latin, Greek and Cyrillic scripts. The vowel signs of other scripts are letters there.
		.replace(/[\u0300-\u036f]/g, '')
		.normalize('NFC');
	return key.slice(0, NAME_KEY_LENGTH) || null;
}

function withoutLegalForms(words: readonly string[]): readonly string[] {
	let from = 0;
	let to = words.length;
	while (to > from && LEGAL_FORMS.has(words[to - 1])) {
		to--;
	}
	// Some countries write the form first. A name that begins with a short word of another meaning keeps it: only a
	// Cyrillic form is taken from the front.
	while (from < to && LEGAL_FORMS.has(words[from]) && /^\p{Script=Cyrillic}+$/u.test(words[from])) {
		from++;
	}
	return words.slice(from, to);
}

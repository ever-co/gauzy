import { ChatPerson, fileNamesOf, plainBody } from './chat-ui.helpers';

/** One run of a snippet: plain text, or a word of the search. */
export interface SnippetPart {
	text: string;
	match: boolean;
}

/** What a search hit shows of its message: a piece of its text around the first match, or the names of its files. */
export interface SearchSnippet {
	parts: SnippetPart[];
	/** The snippet lists the message's files: the message has no text, or the search matched a file's name only. */
	files: boolean;
}

/** The longest snippet, and how much of the message it shows before the first match (in characters). */
const SNIPPET_CHARS = 220;
const SNIPPET_LEAD_CHARS = 60;

const WORD_CHARACTER = /[\p{L}\p{N}]/u;
const LOW_SURROGATE = /[\uDC00-\uDFFF]/;
const ASCII_ONLY = /^[\u0020-\u007E\s]*$/;

/**
 * The text a match is looked for in: lower case and without accents, and exactly as long as the original, so a place
 * found here is the same place there (`toLowerCase()` of a whole text may change its length).
 */
function fold(text: string): string {
	if (ASCII_ONLY.test(text)) return text.toLowerCase();
	let folded = '';
	for (let at = 0; at < text.length; at += 1) {
		const plain = text[at].normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
		folded += plain.length === 1 ? plain : text[at];
	}
	return folded;
}

/** A query without the spaces around it, cut to a length: a character of two code units (an emoji) stays whole or goes. */
export function clipQuery(text: string, length: number): string {
	const query = text.trim();
	if (query.length <= length) return query;
	return query.slice(0, LOW_SURROGATE.test(query[length]) ? length - 1 : length);
}

/**
 * The words of a query, each once, the longest first; the signs the platform's search leaves out of a query are left
 * out here too (`"report"` and `-report` look for `report`).
 */
export function searchTerms(query: string): string[] {
	const terms = fold(query.normalize('NFC'))
		.split(/\s+/)
		.map((term) => term.replace(/[&|!()<>:*'\\"]/g, '').replace(/^[+\-~@]+/, ''))
		.filter(Boolean);
	return [...new Set(terms)].sort((a, b) => b.length - a.length);
}

/**
 * Where the words are in a text, in order and without overlaps. A word is looked for at the start of a word (`art` is
 * not marked inside `start`), and anywhere only when it starts none (a language written without spaces).
 */
function matchRanges(text: string, terms: readonly string[]): [number, number][] {
	const folded = fold(text);
	const found: [number, number][] = [];
	for (const term of terms) {
		const places: number[] = [];
		for (let at = folded.indexOf(term); at >= 0; at = folded.indexOf(term, at + term.length)) places.push(at);
		const atWordStart = places.filter((at) => at === 0 || !WORD_CHARACTER.test(folded[at - 1]));
		for (const at of atWordStart.length ? atWordStart : places) found.push([at, at + term.length]);
	}
	const ranges: [number, number][] = [];
	for (const [start, end] of found.sort((a, b) => a[0] - b[0] || b[1] - a[1])) {
		const last = ranges[ranges.length - 1];
		if (last && start <= last[1]) last[1] = Math.max(last[1], end);
		else ranges.push([start, end]);
	}
	return ranges;
}

/** The piece of a long text a snippet shows: from a little before the first match, cut between words. */
function snippetWindow(text: string, firstMatch: readonly [number, number] | undefined): [number, number] {
	if (text.length <= SNIPPET_CHARS) return [0, text.length];
	const [matchStart, matchEnd] = firstMatch ?? [0, 0];
	let start = Math.max(0, matchStart - SNIPPET_LEAD_CHARS);
	if (start > 0) {
		const space = text.indexOf(' ', start);
		if (space >= 0 && space < matchStart) start = space + 1;
		else if (LOW_SURROGATE.test(text[start])) start += 1;
	}
	let end = Math.min(text.length, Math.max(start + SNIPPET_CHARS, matchEnd));
	if (end < text.length) {
		const space = text.lastIndexOf(' ', end);
		if (space >= matchEnd && space > start + SNIPPET_CHARS / 2) end = space;
		else if (LOW_SURROGATE.test(text[end])) end -= 1;
	}
	return [start, end];
}

/** A text cut to a snippet, in runs: the words of the query apart from the rest, for the template to mark (as text). */
export function snippetParts(text: string, query: string): SnippetPart[] {
	const source = text.normalize('NFC');
	const ranges = matchRanges(source, searchTerms(query));
	const [start, end] = snippetWindow(source, ranges[0]);
	const parts: SnippetPart[] = [];
	const plain = (value: string) => {
		if (!value) return;
		const last = parts[parts.length - 1];
		if (last && !last.match) last.text += value;
		else parts.push({ text: value, match: false });
	};
	if (start > 0) plain('…');
	let at = start;
	for (const [from, to] of ranges) {
		if (from >= end) break;
		const until = Math.min(to, end);
		if (until <= at) continue;
		plain(source.slice(at, from));
		parts.push({ text: source.slice(from, until), match: true });
		at = until;
	}
	plain(source.slice(at, end));
	if (end < source.length) plain('…');
	return parts;
}

/**
 * What a hit shows of its message. The platform finds a message by its text and by the names of its files: the text is
 * shown, unless only a file's name holds what was searched for (or there is no text).
 */
export function searchSnippet(
	message: { body?: string | null; attachmentNames?: string | null },
	query: string,
	people: ReadonlyMap<string, ChatPerson>,
	conversations: ReadonlyMap<string, string>
): SearchSnippet {
	const body = plainBody(message.body ?? '', people, conversations);
	const files = fileNamesOf(message).join(', ');
	const terms = searchTerms(query);
	const holds = (text: string) => matchRanges(text.normalize('NFC'), terms).length > 0;
	const showFiles = !!files && (!body || (!holds(body) && holds(files)));
	return { parts: snippetParts(showFiles ? files : body, query), files: showFiles };
}

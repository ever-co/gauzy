import { ChatPerson } from './chat-ui.helpers';
import { searchSnippet, searchTerms, snippetParts } from './chat-search';

const ANNA = '11111111-1111-4111-8111-111111111111';
const PEOPLE = new Map<string, ChatPerson>([
	[ANNA, { employeeId: ANNA, userId: 'u1', name: 'Anna Berg', imageUrl: null }]
]);
const NO_CONVERSATIONS = new Map<string, string>();

const textOf = (parts: readonly { text: string }[]) => parts.map((part) => part.text).join('');
const markedIn = (parts: readonly { text: string; match: boolean }[]) =>
	parts.filter((part) => part.match).map((part) => part.text);

describe('searchTerms', () => {
	it('answers the words of a query as the search looks for them', () => {
		expect(searchTerms('  Tax   "INVOICE"  -draft tax ')).toEqual(['invoice', 'draft', 'tax']);
		expect(searchTerms('Café')).toEqual(['cafe']);
		expect(searchTerms(' & | ! ')).toEqual([]);
	});
});

describe('snippetParts', () => {
	it('marks the words of the query, whatever their case and accents, and keeps the text as it was written', () => {
		const parts = snippetParts('The Invoice for the café is late', 'cafe invoice');
		expect(textOf(parts)).toBe('The Invoice for the café is late');
		expect(markedIn(parts)).toEqual(['Invoice', 'café']);
	});

	it('marks a word at the start of a word only, unless it starts none', () => {
		expect(markedIn(snippetParts('Start the art project, artist', 'art'))).toEqual(['art', 'art']);
		// Written without spaces: the word is inside the text.
		expect(markedIn(snippetParts('明日の会議は三時です', '会議'))).toEqual(['会議']);
	});

	it('joins words that overlap', () => {
		expect(markedIn(snippetParts('release-notes', 'release release-notes'))).toEqual(['release-notes']);
	});

	it('answers markup as the text it is', () => {
		const parts = snippetParts('<img src=x onerror=alert(1)> <b>invoice</b>', 'invoice');
		expect(textOf(parts)).toBe('<img src=x onerror=alert(1)> <b>invoice</b>');
		expect(markedIn(parts)).toEqual(['invoice']);
	});

	it('cuts a long message around the first match, between words', () => {
		const before = 'before '.repeat(60);
		const after = ' after'.repeat(80);
		const text = textOf(snippetParts(`${before}invoice${after}`, 'invoice'));
		expect(text.startsWith('…before ')).toBe(true);
		expect(text).toContain('invoice');
		expect(text.endsWith('after…')).toBe(true);
		expect(text.length).toBeLessThanOrEqual(222);
	});

	it('shows the start of a long message when no word of it is found', () => {
		const text = textOf(snippetParts('word '.repeat(100).trim(), 'invoice'));
		expect(text.startsWith('word word')).toBe(true);
		expect(text.endsWith('word…')).toBe(true);
	});

	it('keeps a long match whole, and never cuts a character in two', () => {
		const long = 'a'.repeat(400);
		expect(markedIn(snippetParts(`${long} end`, long))).toEqual([long]);
		const faces = '😀'.repeat(200);
		for (const text of [textOf(snippetParts(faces, 'x')), textOf(snippetParts(`x${faces} invoice`, 'invoice'))]) {
			// A lone half of a pair is not well-formed text.
			expect(() => encodeURIComponent(text)).not.toThrow();
		}
	});
});

describe('searchSnippet', () => {
	it('shows the text as people read it, with names for the mentions', () => {
		const snippet = searchSnippet({ body: `Invoice for <@${ANNA}>` }, 'invoice', PEOPLE, NO_CONVERSATIONS);
		expect(snippet.files).toBe(false);
		expect(textOf(snippet.parts)).toBe('Invoice for @Anna Berg');
		expect(markedIn(snippet.parts)).toEqual(['Invoice']);
	});

	it("shows the file names when the message has no text, or when only a file's name matched", () => {
		const noText = searchSnippet(
			{ body: '', attachmentNames: 'invoice.pdf\nchart.png' },
			'invoice',
			PEOPLE,
			NO_CONVERSATIONS
		);
		expect(noText.files).toBe(true);
		expect(textOf(noText.parts)).toBe('invoice.pdf, chart.png');

		const byName = searchSnippet(
			{ body: 'See the file', attachmentNames: 'invoice.pdf' },
			'invoice',
			PEOPLE,
			NO_CONVERSATIONS
		);
		expect(byName.files).toBe(true);
		expect(markedIn(byName.parts)).toEqual(['invoice']);

		const byText = searchSnippet(
			{ body: 'The invoice', attachmentNames: 'invoice.pdf' },
			'invoice',
			PEOPLE,
			NO_CONVERSATIONS
		);
		expect(byText.files).toBe(false);
	});

	it('shows the text when neither holds the words', () => {
		const snippet = searchSnippet(
			{ body: 'Paid yesterday', attachmentNames: 'scan.pdf' },
			'invoice',
			PEOPLE,
			NO_CONVERSATIONS
		);
		expect(snippet.files).toBe(false);
		expect(textOf(snippet.parts)).toBe('Paid yesterday');
	});
});

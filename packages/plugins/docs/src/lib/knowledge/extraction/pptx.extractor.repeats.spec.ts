import { createStoredZip } from './__fixtures__';
import * as extractorInterface from './extractor.interface';
import * as officeXml from './office-xml.util';
import { PPTX_MIME_TYPE, PptxExtractor } from './pptx.extractor';

jest.mock('./extractor.interface', () => ({ ...jest.requireActual('./extractor.interface') }));
jest.mock('./office-xml.util', () => ({ ...jest.requireActual('./office-xml.util') }));
jest.setTimeout(120_000);

const paragraph = (text: string) => `<a:p><a:r><a:t>${text}</a:t></a:r></a:p>`;

const shape = (text: string) => `<p:sp><p:txBody>${paragraph(text)}</p:txBody></p:sp>`;

/** Tables inside each other, the text in the innermost cell. */
const nestedTables = (depth: number, text: string) =>
	`${'<a:tbl><a:tr><a:tc>'.repeat(depth)}${paragraph(text)}${'</a:tc></a:tr></a:tbl>'.repeat(depth)}`;

/** Shapes inside each other, each holding the text of the ones inside it. */
const nestedShapes = (depth: number, text: string) =>
	`${'<p:sp>'.repeat(depth)}${paragraph(text)}${'</p:sp>'.repeat(depth)}`;

/** A deck from the body of each slide, listed in the given order (1-based slide numbers). */
function deck(slides: string[], order: number[] = slides.map((_, index) => index + 1)): Buffer {
	const listed = order.map((slide) => `<p:sldId r:id="rId${slide}"/>`).join('');
	const targets = slides.map(
		(_, index) => `<Relationship Id="rId${index + 1}" Target="slides/slide${index + 1}.xml"/>`
	);

	return createStoredZip([
		{ name: 'ppt/presentation.xml', data: `<p:presentation><p:sldIdLst>${listed}</p:sldIdLst></p:presentation>` },
		{ name: 'ppt/_rels/presentation.xml.rels', data: `<Relationships>${targets.join('')}</Relationships>` },
		...slides.map((body, index) => ({ name: `ppt/slides/slide${index + 1}.xml`, data: `<p:sld>${body}</p:sld>` }))
	]);
}

describe('PptxExtractor: content that is stored once and shown many times', () => {
	const extract = async (file: Buffer, maxChars?: number) =>
		await new PptxExtractor().extract(file, { filename: 'deck.pptx', mimeType: PPTX_MIME_TYPE, maxChars });

	afterEach(() => jest.restoreAllMocks());

	it.each([
		['tables', nestedTables(40, 'x'.repeat(1_000))],
		['shapes', nestedShapes(200, 'x'.repeat(1_000))]
	])('stops at %s inside each other once it holds more text than is kept', async (_case, body) => {
		const rendered = jest.spyOn(extractorInterface, 'normalizeMarkdown');

		const { metadata } = await extract(deck([body, body, body]), 20_000);

		expect(rendered.mock.calls[0][0].length).toBeLessThan(60_000);
		expect(metadata.pageCount).toBe(3);
		expect(metadata.truncated).toBe(true);
	});

	it('stops reading white space inside tables again at each level', async () => {
		const read = jest.spyOn(officeXml, 'textContent');

		await extract(deck([nestedTables(40, ' '.repeat(1_000)) + shape('After')]), 20_000);

		expect(read.mock.calls.length).toBeLessThan(500);
	});

	it('shows a slide once, however often the deck lists it', async () => {
		const { markdown, metadata } = await extract(deck([shape('One'), shape('Two')], [2, 1, 2, 2, 1]), 20_000);

		expect(metadata.pageCount).toBe(2);
		expect(markdown).toBe('## Page 1\n\nTwo\n\n## Page 2\n\nOne');
	});

	it.each([[5_000], [40_000], [5_000_000]])('CONTROL: keeps the same %d characters', async (maxChars) => {
		const body = shape('a|b '.repeat(50)) + nestedTables(1, 'c|d '.repeat(50)) + shape('e');
		const file = deck(Array.from({ length: 150 }, () => body));
		const whole = await extract(file);

		const { markdown, metadata } = await extract(file, maxChars);

		expect(markdown === extractorInterface.capMarkdown(whole.markdown, maxChars).markdown).toBe(true);
		expect(metadata.pageCount).toBe(150);
		expect(metadata.truncated).toBe(maxChars < whole.markdown.length);
	});
});

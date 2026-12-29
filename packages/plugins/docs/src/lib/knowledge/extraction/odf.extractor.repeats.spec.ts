import { createStoredZip } from './__fixtures__';
import { capMarkdown } from './extractor.interface';
import { ODS_MIME_TYPE, OdfExtractor } from './odf.extractor';
import { renderPipeTable } from './office-markdown.util';

jest.setTimeout(120_000);

const document = (body: string) =>
	createStoredZip([
		{
			name: 'content.xml',
			data: `<office:document-content><office:body>${body}</office:body></office:document-content>`
		}
	]);

const cell = (text: string, repeated = 1) =>
	`<table:table-cell table:number-columns-repeated="${repeated}"><text:p>${text}</text:p></table:table-cell>`;

const row = (cells: string, repeated = 1) =>
	`<table:table-row table:number-rows-repeated="${repeated}">${cells}</table:table-row>`;

const spreadsheet = (sheets: string[]) =>
	document(
		`<office:spreadsheet>${sheets
			.map((rows, index) => `<table:table table:name="Sheet ${index + 1}">${rows}</table:table>`)
			.join('')}</office:spreadsheet>`
	);

/** Tables inside each other, the text in the innermost cell. */
const nestedTables = (depth: number, text: string) =>
	document(
		`<office:spreadsheet>${'<table:table><table:table-row><table:table-cell>'.repeat(depth)}<text:p>${text}</text:p>${'</table:table-cell></table:table-row></table:table>'.repeat(depth)}</office:spreadsheet>`
	);

describe('OdfExtractor: content that is stored once and shown many times', () => {
	const extract = async (file: Buffer, mimeType: string, maxChars?: number) =>
		await new OdfExtractor().extract(file, { filename: 'file', mimeType, maxChars });

	afterEach(() => jest.restoreAllMocks());

	it('stops filling sheets with repeated cells once it holds more text than is kept', async () => {
		const file = spreadsheet(Array.from({ length: 60 }, () => row(cell('x', 256), 500)));
		const startedAt = Date.now();

		const { metadata } = await extract(file, ODS_MIME_TYPE, 20_000);

		expect(Date.now() - startedAt).toBeLessThan(3_000);
		expect(metadata.pageCount).toBe(60);
		expect(metadata.truncated).toBe(true);
	});

	it.each([
		['text', 'x'.repeat(1_000)],
		['white space', ' '.repeat(1_000)]
	])('stops reading the %s of tables inside tables again at each level', async (_case, text) => {
		const read = jest.spyOn(OdfExtractor.prototype as any, 'inlineText');

		await extract(nestedTables(80, text), ODS_MIME_TYPE, 20_000);

		expect(read.mock.calls.length).toBeLessThan(200);
	});

	it('stops padding the rows of a table once it holds more text than is kept', () => {
		const rows = [Array(2_000).fill('x'), ...Array.from({ length: 2_000 }, () => ['y'])];

		expect(renderPipeTable(rows, 10_000).length).toBeLessThan(30_000);
	});

	it('CONTROL: a table that fits is rendered whole', () => {
		const rows = [['a', 'b'], ['c'], ['d', 'e']];

		expect(renderPipeTable(rows, 1_000)).toBe(renderPipeTable(rows));
		expect(renderPipeTable(rows)).toBe('| a | b |\n| --- | --- |\n| c |  |\n| d | e |');
	});

	it.each([[5_000], [40_000], [5_000_000]])('CONTROL: keeps the same %d characters', async (maxChars) => {
		const rows = Array.from({ length: 120 }, (_, index) => row(cell(`${index}`) + cell('a|b '.repeat(20)), 2));
		const file = spreadsheet([rows.join(''), rows.join(''), rows.join('')]);
		const whole = await extract(file, ODS_MIME_TYPE);

		const { markdown, metadata } = await extract(file, ODS_MIME_TYPE, maxChars);

		expect(markdown === capMarkdown(whole.markdown, maxChars).markdown).toBe(true);
		expect(metadata.pageCount).toBe(3);
		expect(metadata.truncated).toBe(maxChars < whole.markdown.length);
	});

	it('CONTROL: still says which sheets were cut by the row limit, past the text that is kept too', async () => {
		const rows = Array.from({ length: 501 }, () => row(cell('x'.repeat(100)))).join('');

		const { metadata } = await extract(spreadsheet([rows, rows, row(cell(''), 501)]), ODS_MIME_TYPE, 10_000);

		expect(metadata.pageCount).toBe(2);
		expect(metadata.warnings).toEqual([
			'Sheet "Sheet 1" row cap applied (500)',
			'Sheet "Sheet 2" row cap applied (500)'
		]);
	});
});

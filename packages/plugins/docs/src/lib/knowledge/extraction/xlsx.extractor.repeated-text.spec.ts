import * as ExcelJS from 'exceljs';
import { capMarkdown } from './extractor.interface';
import { XlsxExtractor } from './xlsx.extractor';

jest.setTimeout(120_000);

const LONG_TEXT = 'a|b '.repeat(500);

/** A workbook whose cells all show one long text, which the file stores once. */
async function workbookShowing(sheets: number, rows: number): Promise<Buffer> {
	const workbook = new ExcelJS.Workbook();

	for (let sheet = 1; sheet <= sheets; sheet++) {
		const worksheet = workbook.addWorksheet(`Sheet ${sheet}`);

		for (let row = 1; row <= rows; row++) {
			worksheet.addRow([`${sheet}-${row}`, LONG_TEXT]);
		}
	}

	return Buffer.from((await workbook.xlsx.writeBuffer()) as ArrayBuffer);
}

describe('XlsxExtractor: one long text shown by many cells', () => {
	const extract = async (file: Buffer, maxChars?: number) =>
		await new XlsxExtractor().extract(file, { filename: 'plan.xlsx', mimeType: 'office', maxChars });

	afterEach(() => jest.restoreAllMocks());

	it('stops converting cells once it holds more text than is kept', async () => {
		const convert = jest.spyOn(XlsxExtractor.prototype as any, 'cellToString');
		const maxChars = 20_000;

		await extract(await workbookShowing(3, 100), maxChars);

		const convertedChars = convert.mock.results.reduce((sum, result) => sum + String(result.value).length, 0);
		expect(convertedChars).toBeLessThan(2 * maxChars + 2 * LONG_TEXT.length);
	});

	it.each([[20_000], [300_000]])('CONTROL: keeps the same %d characters and counts every sheet', async (maxChars) => {
		const file = await workbookShowing(3, 100);
		const whole = await extract(file);

		const { markdown, metadata } = await extract(file, maxChars);

		expect(markdown === capMarkdown(whole.markdown, maxChars).markdown).toBe(true);
		expect(metadata.pageCount).toBe(3);
		expect(metadata.truncated).toBe(true);
	});

	it('CONTROL: still says which sheets were cut by the row limit, past the text that is kept too', async () => {
		const { metadata } = await extract(await workbookShowing(2, 501), 20_000);

		expect(metadata.warnings).toEqual([
			'Sheet "Sheet 1" row cap applied (500)',
			'Sheet "Sheet 2" row cap applied (500)'
		]);
	});
});

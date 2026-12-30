import * as ExcelJS from 'exceljs';
import * as JSZip from 'jszip';
import { XlsxExtractor } from './xlsx.extractor';

/**
 * A range is a few characters in the file and one object per cell once `exceljs` has walked it, so what a small
 * workbook declares decides how much memory the parse takes. The ranges below sit just past the limits: enough to tell
 * whether they are walked, and small enough that a failing run ends.
 */
jest.setTimeout(120_000);

const SHEET_NAMESPACE = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';

/** A one-sheet workbook whose sheet part is written as given. */
async function workbookOf(rows: string, before = '', after = '', name?: string): Promise<Buffer> {
	const workbook = new ExcelJS.Workbook();
	workbook.addWorksheet('Plan');

	if (name) {
		workbook.definedNames.add(name, 'Area');
	}

	const archive = await JSZip.loadAsync(await workbook.xlsx.writeBuffer());
	archive.file(
		'xl/worksheets/sheet1.xml',
		`<worksheet xmlns="${SHEET_NAMESPACE}">${before}<sheetData>${rows}</sheetData>${after}</worksheet>`
	);

	return await archive.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

const row = (number: number, value: number) => `<row r="${number}"><c r="A${number}"><v>${value}</v></c></row>`;
const merges = (...ranges: string[]) =>
	`<mergeCells>${ranges.map((range) => `<mergeCell ref="${range}"/>`).join('')}</mergeCells>`;

describe('XlsxExtractor: the ranges a workbook declares', () => {
	const extract = async (file: Buffer) =>
		await new XlsxExtractor().extract(file, { filename: 'plan.xlsx', mimeType: 'office', maxChars: 500_000 });

	afterEach(() => jest.restoreAllMocks());

	it('does not walk a merged range larger than a whole column', async () => {
		const { markdown } = await extract(await workbookOf(row(1, 71), '', merges('A1:B524289')));

		expect(markdown).toBe('## Sheet: Plan\n\n| 71 |\n| --- |');
	});

	it('leaves out a row numbered past the last row of a sheet', async () => {
		const { markdown } = await extract(await workbookOf(row(1, 71) + row(2_000_000, 72)));

		expect(markdown).toContain('71');
		expect(markdown).not.toContain('72');
	});

	it('does not unfold the names, the column settings and the validations, which it never reads', async () => {
		const eachSheet = jest.spyOn(ExcelJS.Workbook.prototype, 'eachSheet');
		const columns = '<cols><col min="1" max="60" width="9"/></cols>';
		const validations =
			'<dataValidations count="1"><dataValidation type="whole" sqref="A1:B50"><formula1>1</formula1></dataValidation></dataValidations>';

		const { markdown } = await extract(await workbookOf(row(1, 71), columns, validations, 'Plan!$A$1:$B$50'));
		const workbook = eachSheet.mock.contexts[0] as ExcelJS.Workbook;
		const sheet = workbook.getWorksheet('Plan') as ExcelJS.Worksheet & { dataValidations: { model: object } };

		expect(markdown).toContain('71');
		// The one column that holds a value, not the sixty the settings name.
		expect(sheet.columns).toHaveLength(1);
		expect(Object.keys(sheet.dataValidations.model ?? {})).toHaveLength(0);
		expect(workbook.definedNames.model).toHaveLength(0);
	});

	it('CONTROL: still repeats the value of an ordinary merged range in every cell it covers', async () => {
		const { markdown } = await extract(await workbookOf(row(1, 71) + row(3, 73), '', merges('A1:C2')));

		expect(markdown).toBe(
			['## Sheet: Plan', '', '| 71 | 71 | 71 |', '| --- | --- | --- |', '| 71 | 71 | 71 |', '| 73 |  |  |'].join('\n')
		);
	});
});

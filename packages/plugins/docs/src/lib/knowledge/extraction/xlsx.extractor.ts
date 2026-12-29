import { Injectable } from '@nestjs/common';
import * as ExcelJS from 'exceljs';
import { DocsPermanentError } from '../errors';
import {
	capMarkdown,
	countWords,
	escapeTableCell,
	IDocumentExtractionContext,
	IDocumentExtractionResult,
	IDocumentExtractor,
	normalizeMarkdown
} from './extractor.interface';
import { assertOfficeArchiveSize } from './office-archive.util';

/** Row cap per sheet of the XLSX → markdown conversion (spec: 500 rows/sheet). */
export const XLSX_MAX_ROWS_PER_SHEET = 500;

/** What stands between two cells of a rendered row. */
const CELL_SEPARATOR = ' | ';

/** The last row the format has; a row numbered past it is not one a spreadsheet can hold. */
const XLSX_LAST_ROW = 1_048_576;

/** Merged cells honoured across a workbook: as many as one whole column, far past any real layout. */
const XLSX_MAX_MERGED_CELLS = 1_048_576;

/** Merged ranges honoured across a workbook. Each one is compared with every other of its sheet. */
const XLSX_MAX_MERGED_RANGES = 50_000;

/** Sheet settings the extraction never reads, and which the parser unfolds column by column and cell by cell. */
const XLSX_UNREAD_SETTINGS = ['cols', 'dataValidations'];

/** A merged range as a sheet declares it, for example `A1:C3`. */
const MERGED_RANGE = /^([A-Z]{1,3})(\d{1,7}):([A-Z]{1,3})(\d{1,7})$/;

/** What `exceljs` has read from the file before it builds the workbook from it. */
interface IParsedWorkbook {
	definedNames?: unknown[];
	worksheets?: { rows?: { number: number }[]; mergeCells?: string[] }[];
}

/** The step of `exceljs` between reading the file and building the workbook; its typings leave it out. */
interface IXlsxReconciler {
	reconcile(model: IParsedWorkbook, options?: unknown): void;
}

/**
 * XLSX extractor: sheet-aware — one GitHub-style pipe table per sheet under the
 * mandatory `## Sheet: <name>` locator heading (always emitted, even for one sheet —
 * it is the sheet locator). Caps 500 rows/sheet with a visible truncation note.
 * `pageCount` = non-empty sheets.
 */
@Injectable()
export class XlsxExtractor implements IDocumentExtractor {
	/**
	 * @inheritdoc
	 */
	supports(mime: string): boolean {
		return mime === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
	}

	/**
	 * @inheritdoc
	 */
	async extract(buffer: Buffer, ctx: IDocumentExtractionContext): Promise<IDocumentExtractionResult> {
		const workbook = new ExcelJS.Workbook();
		try {
			await assertOfficeArchiveSize(buffer);
			this.boundDeclaredRanges(workbook);
			await workbook.xlsx.load(buffer as any, { ignoreNodes: XLSX_UNREAD_SETTINGS });
		} catch (error) {
			if (error instanceof DocsPermanentError) {
				throw error;
			}
			throw new DocsPermanentError(
				'The spreadsheet could not be read — it may be corrupt or password-protected.',
				error
			);
		}

		const sections: string[] = [];
		const warnings: string[] = [];
		let nonEmptySheets = 0;

		// Many cells can show one long text, and each showing is a copy of it. Twice the text that is kept is always
		// past the cut below, so what comes after it is counted and no longer converted.
		const convertedLimit = ctx.maxChars ? 2 * ctx.maxChars : Number.POSITIVE_INFINITY;
		let convertedChars = 0;

		workbook.eachSheet((worksheet: ExcelJS.Worksheet) => {
			const startsPastLimit = convertedChars > convertedLimit;
			const rows: string[][] = [];
			let capped = false;
			const totalRows = worksheet.actualRowCount ?? worksheet.rowCount ?? 0;

			worksheet.eachRow({ includeEmpty: false }, (row: ExcelJS.Row) => {
				if (rows.length >= XLSX_MAX_ROWS_PER_SHEET) {
					capped = true;
					return;
				}
				const cells: string[] = [];
				// row.values is 1-based; index 0 is always empty.
				const values = Array.isArray(row.values) ? row.values.slice(1) : [];
				for (const value of values) {
					if (convertedChars > convertedLimit) {
						break;
					}
					const cell = escapeTableCell(this.cellToString(value));
					convertedChars += cell.length + CELL_SEPARATOR.length;
					cells.push(cell);
				}
				rows.push(cells);
			});

			if (rows.length === 0) {
				return; // empty sheet — not counted, not rendered
			}
			nonEmptySheets++;

			if (capped) {
				warnings.push(`Sheet "${worksheet.name}" row cap applied (${XLSX_MAX_ROWS_PER_SHEET})`);
			}
			if (startsPastLimit) {
				return;
			}

			const width = Math.max(...rows.map((row) => row.length), 1);
			const pad = (row: string[]) => {
				const cells = [...row];
				while (cells.length < width) {
					cells.push('');
				}
				return cells;
			};

			const header = pad(rows[0]);
			const lines = [
				`## Sheet: ${worksheet.name}`,
				'',
				`| ${header.join(CELL_SEPARATOR)} |`,
				`| ${header.map(() => '---').join(CELL_SEPARATOR)} |`,
				...rows.slice(1).map((row) => `| ${pad(row).join(CELL_SEPARATOR)} |`)
			];
			if (capped) {
				lines.push('', `_Truncated: only the first ${XLSX_MAX_ROWS_PER_SHEET} of ${totalRows} rows are shown._`);
			}
			sections.push(lines.join('\n'));
		});

		const rendered = sections.length > 0 ? sections.join('\n\n') : '_Empty workbook._';
		const normalized = normalizeMarkdown(rendered);
		const { markdown, truncated } = capMarkdown(normalized, ctx.maxChars);

		return {
			markdown,
			metadata: {
				pageCount: nonEmptySheets,
				truncated: truncated || warnings.length > 0,
				warnings: warnings.length > 0 ? warnings : undefined,
				wordCount: countWords(markdown)
			}
		};
	}

	/**
	 * Keeps the ranges a workbook declares to what a spreadsheet can hold, before the parser walks them.
	 *
	 * A range is a few characters in the file and one object per cell in memory, so its cost has nothing to do with the
	 * size of the upload. Names are left out, because the extraction never reads them; a merged range matters, because
	 * its value is repeated in every cell it covers, so merges are kept up to a limit.
	 *
	 * @param workbook The workbook about to be loaded.
	 */
	private boundDeclaredRanges(workbook: ExcelJS.Workbook): void {
		const xlsx = workbook.xlsx as unknown as IXlsxReconciler;
		const reconcile = xlsx.reconcile.bind(xlsx);

		xlsx.reconcile = (model, options) => {
			const merged = { cells: 0, ranges: 0 };
			model.definedNames = [];

			for (const sheet of model.worksheets ?? []) {
				sheet.rows = sheet.rows?.filter((row) => row.number <= XLSX_LAST_ROW);
				sheet.mergeCells = sheet.mergeCells?.filter((range) => this.honoursMerge(range, merged));
			}

			reconcile(model, options);
		};
	}

	/**
	 * Whether a merged range still fits in what a workbook may merge, and counts it when it does.
	 *
	 * @param range The range as declared.
	 * @param merged What the workbook has merged so far.
	 */
	private honoursMerge(range: string, merged: { cells: number; ranges: number }): boolean {
		const cells = merged.cells + this.countCells(range);
		const ranges = merged.ranges + 1;

		if (cells > XLSX_MAX_MERGED_CELLS || ranges > XLSX_MAX_MERGED_RANGES) {
			return false;
		}

		merged.cells = cells;
		merged.ranges = ranges;
		return true;
	}

	/**
	 * The number of cells a merged range covers; one it cannot read counts as more than any workbook may merge.
	 *
	 * @param range The range as declared.
	 */
	private countCells(range: string): number {
		const corners = MERGED_RANGE.exec(range);

		if (!corners) {
			return Number.POSITIVE_INFINITY;
		}

		const [, left, top, right, bottom] = corners;
		const columns = Math.abs(this.columnNumber(right) - this.columnNumber(left)) + 1;
		const rows = Math.abs(Number(bottom) - Number(top)) + 1;
		return columns * rows;
	}

	/** The position of a column from its letters: A is 1, Z is 26, AA is 27. */
	private columnNumber(letters: string): number {
		return [...letters].reduce((position, letter) => position * 26 + letter.charCodeAt(0) - 64, 0);
	}

	/**
	 * Renders an ExcelJS cell value (rich text, formula results, dates, hyperlinks) as
	 * plain text.
	 */
	private cellToString(value: unknown): string {
		if (value === null || value === undefined) {
			return '';
		}
		if (value instanceof Date) {
			return value.toISOString().slice(0, 10);
		}
		if (typeof value === 'object') {
			const anyValue: any = value;
			if (anyValue.richText && Array.isArray(anyValue.richText)) {
				return anyValue.richText.map((part: any) => part.text ?? '').join('');
			}
			if (anyValue.text !== undefined) {
				return String(anyValue.text); // hyperlink cells
			}
			if (anyValue.result !== undefined) {
				return this.cellToString(anyValue.result); // formula cells
			}
			if (anyValue.formula !== undefined) {
				return ''; // formula without cached result
			}
			if (anyValue.error !== undefined) {
				return String(anyValue.error);
			}
			return String(anyValue);
		}
		return String(value);
	}
}

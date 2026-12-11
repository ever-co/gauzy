import { BadRequestException } from '@nestjs/common';
import { INVITE_ADDRESS_FILE_MAX_BYTES, INVITE_ADDRESS_FILE_MAX_ROWS } from '@gauzy/contracts';

const CELL_DELIMITERS = new Set([',', ';', '\t']);
const LINE_BREAKS = new Set(['\r', '\n']);
const QUOTE = '"';
const QUOTE_MARKS = ['"', "'"];
const NAME_SEPARATORS = /[\s_-]/g;
/** How a header row names the column of addresses, once lowercased and without spaces, hyphens or underscores. */
const ADDRESS_COLUMN_NAME = /^(e?mails?(address(es)?)?|address(es)?)$/;

/** Where the reading of a file of addresses stands: the rows read, and the row and the cell being read. */
interface IRowsReading {
	rows: string[][];
	cells: string[];
	cell: string;
	isQuoted: boolean;
}

/**
 * Ends the cell being read.
 *
 * @param reading - Where the reading stands.
 */
function endCell(reading: IRowsReading): void {
	reading.cells.push(reading.cell);
	reading.cell = '';
}

/**
 * Ends the row being read, with its last cell.
 *
 * @param reading - Where the reading stands.
 */
function endRow(reading: IRowsReading): void {
	endCell(reading);
	reading.rows.push(reading.cells);
	reading.cells = [];
}

/**
 * Reads one character inside a quoted cell: a doubled quote stands for one quote, a single quote closes the quoting,
 * and anything else, delimiters and line breaks included, belongs to the cell.
 *
 * @param reading - Where the reading stands.
 * @param char - The character.
 * @param next - The character after it.
 * @returns How many characters were read.
 */
function readQuoted(reading: IRowsReading, char: string, next: string): number {
	const isDoubledQuote = char === QUOTE && next === QUOTE;
	if (isDoubledQuote) {
		reading.cell += QUOTE;
		return 2;
	}
	if (char === QUOTE) {
		reading.isQuoted = false;
		return 1;
	}
	reading.cell += char;
	return 1;
}

/**
 * Reads one character outside a quoted cell: a quote at the start of a cell opens its quoting, a delimiter ends the
 * cell and a line break ends the row.
 *
 * @param reading - Where the reading stands.
 * @param char - The character.
 * @param next - The character after it.
 * @returns How many characters were read.
 */
function readPlain(reading: IRowsReading, char: string, next: string): number {
	const opensQuoting = char === QUOTE && reading.cell.trim() === '';
	if (opensQuoting) {
		reading.isQuoted = true;
		reading.cell = '';
		return 1;
	}
	if (CELL_DELIMITERS.has(char)) {
		endCell(reading);
		return 1;
	}
	if (LINE_BREAKS.has(char)) {
		endRow(reading);
		const isWindowsBreak = char === '\r' && next === '\n';
		if (isWindowsBreak) {
			return 2;
		}
		return 1;
	}
	reading.cell += char;
	return 1;
}

/**
 * The rows of a file of addresses, each with its cells as written. Cells are split on commas, semicolons or tabs and
 * rows on line breaks, except inside a cell quoted with double quotes, as in a CSV file.
 *
 * @param text - The text of the file.
 * @throws BadRequestException when a quote is still open at the end of the file: every row after it would be read as
 * one cell.
 */
function rowsOf(text: string): string[][] {
	const reading: IRowsReading = { rows: [], cells: [], cell: '', isQuoted: false };
	let index = 0;
	while (index < text.length) {
		const char = text[index];
		const next = text[index + 1];
		if (reading.isQuoted) {
			index += readQuoted(reading, char, next);
		} else {
			index += readPlain(reading, char, next);
		}
	}
	if (reading.isQuoted) {
		throw new BadRequestException(
			'A quote in the file of addresses is never closed. Close it or remove it, then send the file again.'
		);
	}
	endRow(reading);
	return reading.rows;
}

/**
 * A cell of a file of addresses, without its spaces, and without the quotes around it when the same quote mark opens
 * and closes it. A quote mark on one side only is kept: an apostrophe belongs to an address.
 *
 * @param cell - A raw cell.
 */
function cleanCell(cell: string): string {
	const trimmed = cell.trim();
	const opening = trimmed.charAt(0);
	const opensWithQuote = QUOTE_MARKS.includes(opening);
	const closesAlike = trimmed.length > 1 && trimmed.endsWith(opening);
	if (!opensWithQuote || !closesAlike) {
		return trimmed;
	}
	return trimmed.slice(1, -1).trim();
}

/**
 * The non-empty cells of a row.
 *
 * @param row - The cells of a row, as written.
 */
function cellsOf(row: string[]): string[] {
	const cells = row.map(cleanCell);
	return cells.filter((cell) => cell.length > 0);
}

/**
 * Whether a cell is meant as an address.
 *
 * @param cell - A clean cell.
 */
function looksLikeAddress(cell: string): boolean {
	return cell.includes('@');
}

/**
 * Whether a cell names the column of addresses, as a header row does: Email, E-mail, Email address, Mail, Address.
 *
 * @param cell - A clean cell.
 */
function namesAddressColumn(cell: string): boolean {
	const name = cell.toLowerCase().replace(NAME_SEPARATORS, '');
	return ADDRESS_COLUMN_NAME.test(name);
}

/**
 * The addresses of one row: every cell meant as an address, or, when there is none, the row's first cell, so that
 * the row is answered as not an address instead of being dropped without a word.
 *
 * @param cells - The non-empty cells of a row.
 */
function addressesOfRow(cells: string[]): string[] {
	const addresses = cells.filter(looksLikeAddress);
	if (addresses.length > 0) {
		return addresses;
	}
	return [cells[0]];
}

/**
 * Reads the addresses of a file of addresses: one address per line, or the rows of a CSV file (cells split on
 * commas, semicolons or tabs, except inside double quotes). A first row with no address in it that names the column of addresses is a header row
 * and is skipped; any other row without an address is kept, to be answered as not an address.
 *
 * @param text - The text of the file.
 * @throws BadRequestException when the file weighs more than {@link INVITE_ADDRESS_FILE_MAX_BYTES}, holds more
 * than {@link INVITE_ADDRESS_FILE_MAX_ROWS} addresses, or leaves a quote open at its end.
 */
export function readAddressFile(text: string): string[] {
	if (Buffer.byteLength(text, 'utf8') > INVITE_ADDRESS_FILE_MAX_BYTES) {
		throw new BadRequestException(
			`A file of addresses weighs at most ${INVITE_ADDRESS_FILE_MAX_BYTES / 1024} KB. Split it and send each part.`
		);
	}

	const addresses: string[] = [];
	let isFirstRow = true;

	for (const row of rowsOf(text)) {
		const cells = cellsOf(row);
		if (cells.length === 0) {
			continue;
		}

		const hasNoAddress = !cells.some(looksLikeAddress);
		const namesColumn = cells.some(namesAddressColumn);
		const isHeader = isFirstRow && hasNoAddress && namesColumn;
		isFirstRow = false;
		if (isHeader) {
			continue;
		}

		addresses.push(...addressesOfRow(cells));
		if (addresses.length > INVITE_ADDRESS_FILE_MAX_ROWS) {
			throw new BadRequestException(
				`A file of addresses holds at most ${INVITE_ADDRESS_FILE_MAX_ROWS} addresses. Split it and send each part.`
			);
		}
	}

	return addresses;
}

/**
 * The addresses of a bulk invitation, in the order given: the addresses typed in, then those of the file. Each
 * address comes once, compared without regard to case; the first spelling is kept.
 *
 * @param emailIds - The addresses typed in.
 * @param addressFile - The text of a file of addresses, if one was sent.
 */
export function addressesOfBatch(emailIds: string[] | undefined, addressFile?: string): string[] {
	const typed = (emailIds ?? []).map((email) => String(email).trim());
	let fromFile: string[] = [];
	if (typeof addressFile === 'string') {
		fromFile = readAddressFile(addressFile);
	}

	const seen = new Set<string>();
	const addresses: string[] = [];
	for (const address of [...typed, ...fromFile]) {
		const key = address.toLowerCase();
		const isRepeated = seen.has(key);
		if (address.length === 0 || isRepeated) {
			continue;
		}
		seen.add(key);
		addresses.push(address);
	}
	return addresses;
}

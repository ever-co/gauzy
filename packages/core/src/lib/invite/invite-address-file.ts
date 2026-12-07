import { BadRequestException } from '@nestjs/common';
import { INVITE_ADDRESS_FILE_MAX_BYTES, INVITE_ADDRESS_FILE_MAX_ROWS } from '@gauzy/contracts';

const ROW_BREAK = /\r\n|\r|\n/;
const CELL_BREAK = /[,;\t]/;
const SURROUNDING_QUOTES = /^["']+|["']+$/g;
const NAME_SEPARATORS = /[\s_-]/g;
/** How a header row names the column of addresses, once lowercased and without spaces, hyphens or underscores. */
const ADDRESS_COLUMN_NAME = /^(e?mails?(address(es)?)?|address(es)?)$/;

/**
 * A cell of a file of addresses, without its spaces and quotes.
 *
 * @param cell - A raw cell.
 */
function cleanCell(cell: string): string {
	const trimmed = cell.trim();
	const unquoted = trimmed.replace(SURROUNDING_QUOTES, '');
	return unquoted.trim();
}

/**
 * The non-empty cells of a row.
 *
 * @param row - A raw row.
 */
function cellsOf(row: string): string[] {
	const cells = row.split(CELL_BREAK).map(cleanCell);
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
 * commas, semicolons or tabs). A first row with no address in it that names the column of addresses is a header row
 * and is skipped; any other row without an address is kept, to be answered as not an address.
 *
 * @param text - The text of the file.
 * @throws BadRequestException when the file weighs more than {@link INVITE_ADDRESS_FILE_MAX_BYTES} or holds more
 * than {@link INVITE_ADDRESS_FILE_MAX_ROWS} addresses.
 */
export function readAddressFile(text: string): string[] {
	if (Buffer.byteLength(text, 'utf8') > INVITE_ADDRESS_FILE_MAX_BYTES) {
		throw new BadRequestException(
			`A file of addresses weighs at most ${INVITE_ADDRESS_FILE_MAX_BYTES / 1024} KB. Split it and send each part.`
		);
	}

	const addresses: string[] = [];
	let isFirstRow = true;

	for (const row of text.split(ROW_BREAK)) {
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

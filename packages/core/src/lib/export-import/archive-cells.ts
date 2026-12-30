import { ValueTransformer } from 'typeorm';
import { ColumnMetadata } from 'typeorm/metadata/ColumnMetadata';
import { scrubUserCredentials } from '../core/interceptors/user-credential-scrub';

/**
 * How an archive holds the values that are not text of their own.
 *
 * A CSV cell is text, and `csv-writer` turns a value into it with `String()`: an object became `[object Object]`, an
 * empty list an empty cell, binary content broken characters. The database rows were complete, the archive was not.
 */

/** What an older archive holds in place of a structured value. */
const LOST_VALUE = '[object Object]';

/** Starts a cell that holds binary content. */
const BINARY_PREFIX = 'base64:';

/** What a credential inside a structured value is written as. */
const MASKED_CREDENTIAL = '********';

/** The keys that name a credential wherever they occur, compared without case and separators. */
const CREDENTIAL_KEYS: ReadonlySet<string> = new Set(
	[
		'access token',
		'api key',
		'api secret',
		'authorization',
		'client secret',
		'password',
		'private key',
		'refresh token',
		'secret key'
	].map(comparable)
);

const JSON_TYPES: readonly string[] = Object.freeze(['json', 'jsonb', 'simple-json']);
const BINARY_TYPES: readonly string[] = Object.freeze(['bytea', 'blob', 'longblob']);

function comparable(key: string): string {
	return key.replace(/[^a-z]/gi, '').toLowerCase();
}

function namesCredential(key: string): boolean {
	return CREDENTIAL_KEYS.has(comparable(key));
}

/**
 * A structured value as JSON, without the credentials in it. The marks of `@ExportRedacted()` name columns, and what an
 * integration or a plugin keeps inside one of them is known to nobody else.
 */
function toJsonCell(value: unknown): string {
	const masked = JSON.stringify(value, (key, nested) => {
		const isCredential = typeof nested === 'string' && nested !== '' && namesCredential(key);
		return isCredential ? MASKED_CREDENTIAL : nested;
	});
	return JSON.stringify(scrubUserCredentials(JSON.parse(masked), { keepPayRate: true }));
}

/** SQLite keeps some structured values as text: that text is masked as the value would be, and is left alone otherwise. */
function toTextCell(text: string): string {
	const value = parseStructured(text);
	const masked = value && toJsonCell(value);
	const isUnchanged = !masked || masked === JSON.stringify(value);
	return isUnchanged ? text : masked;
}

/** The object or list a text holds, or `undefined` for any other text. */
function parseStructured(text: string): object | undefined {
	const isStructured = text.startsWith('{') || text.startsWith('[');
	if (!isStructured) {
		return undefined;
	}
	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
}

/**
 * Turns the values of an exported row that have no text of their own into cells {@link fromArchiveCell} reads back.
 *
 * @param columns - The columns of the row's entity.
 * @param row - The row, after its secrets were masked.
 */
export function toArchiveCells(columns: ColumnMetadata[], row: Record<string, unknown>): Record<string, unknown> {
	const cells = { ...row };
	for (const { propertyName, relationMetadata, type } of columns) {
		const value = cells[propertyName];
		if (typeof value === 'string') {
			cells[propertyName] = toTextCell(value);
		}
		if (value === null || typeof value !== 'object' || value instanceof Date) {
			continue;
		}
		if (value instanceof Uint8Array) {
			cells[propertyName] = `${BINARY_PREFIX}${Buffer.from(value).toString('base64')}`;
		} else if (relationMetadata) {
			// An eager relation is loaded as the record it links to.
			cells[propertyName] = value['id'] ?? null;
		} else if (type !== 'simple-array') {
			cells[propertyName] = toJsonCell(value);
		}
	}
	return cells;
}

/** Whether a column takes a structured value, also where the database only has text for it. */
function holdsJson({ type, transformer }: ColumnMetadata): boolean {
	if (JSON_TYPES.includes(String(type))) {
		return true;
	}
	const transformers = [transformer ?? []].flat() as ValueTransformer[];
	return String(type) === 'text' && transformers.some((candidate) => candidate.to({}) === '{}');
}

/**
 * Reads a cell that {@link toArchiveCells} wrote.
 *
 * @param column - The column the cell belongs to.
 * @param cell - The cell.
 * @returns The value, or `undefined` for a cell that is plain text.
 */
export function fromArchiveCell(column: ColumnMetadata, cell: unknown): object | undefined {
	if (typeof cell !== 'string') {
		return undefined;
	}
	if (BINARY_TYPES.includes(String(column.type)) && cell.startsWith(BINARY_PREFIX)) {
		return Buffer.from(cell.slice(BINARY_PREFIX.length), 'base64');
	}
	return holdsJson(column) ? parseStructured(cell) : undefined;
}

/**
 * Whether an older archive lost the value of a cell, and the row can be written without it. A row the tenant already
 * has keeps its own value then.
 *
 * @param column - The column the cell belongs to.
 * @param cell - The cell.
 */
export function isLostCell(column: ColumnMetadata, cell: unknown): boolean {
	const mayBeLeftOut = column.isNullable || column.default !== undefined;
	return cell === LOST_VALUE && mayBeLeftOut && holdsJson(column);
}

/**
 * Whether a value read from an archive holds a credential the export masked.
 *
 * @param value - The value.
 */
export function holdsMaskedCredential(value: unknown): boolean {
	if (value === null || typeof value !== 'object' || value instanceof Uint8Array) {
		return false;
	}
	return Object.entries(value).some(([key, nested]) => {
		const isMasked = nested === MASKED_CREDENTIAL && namesCredential(key);
		return isMasked || holdsMaskedCredential(nested);
	});
}

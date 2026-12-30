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

/** Starts a cell that holds a structured value, which tells it from a text that only looks like one. */
const JSON_PREFIX = 'json:';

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

/** Whether a value kept under the name of a credential can be one. An empty value or a yes or no tells nothing. */
function mayBeCredential(value: unknown): boolean {
	if (value === null || value === undefined || value === '' || typeof value === 'boolean') {
		return false;
	}
	const isEmptyObject = typeof value === 'object' && Object.keys(value).length === 0;
	return !isEmptyObject;
}

/**
 * A structured value as JSON, without the credentials in it. The marks of `@ExportRedacted()` name columns, and what an
 * integration or a plugin keeps inside one of them is known to nobody else.
 */
function toJson(value: unknown): string {
	const masked = JSON.stringify(value, (key, nested) => {
		const isCredential = namesCredential(key) && mayBeCredential(nested);
		if (isCredential) {
			return MASKED_CREDENTIAL;
		}
		return nested;
	});
	return JSON.stringify(scrubUserCredentials(JSON.parse(masked), { keepPayRate: true }));
}

/**
 * Whether the entity declares a column as text. SQLite keeps some structured values in a text column too, which are
 * declared as what they hold. What a person wrote is never read as a structured value, even where it looks like one.
 */
function declaresText({ target, propertyName }: ColumnMetadata): boolean {
	return (
		typeof target === 'function' && Reflect.getMetadata('design:type', target.prototype, propertyName) === String
	);
}

/** Whether a column holds nothing but text, which the export writes as it is. */
export function holdsOrdinaryText(column: ColumnMetadata): boolean {
	return declaresText(column) && !holdsJson(column);
}

/** A text without the credentials of the structured value it holds. Any other text stays as it is. */
function maskText(text: string): string {
	const value = parseStructured(text);
	if (!value) {
		return text;
	}
	const masked = toJson(value);
	const isUnchanged = masked === JSON.stringify(value);
	if (isUnchanged) {
		return text;
	}
	return masked;
}

/** The object or list a text holds, or `undefined` for any other text. */
function parseStructured(text: string): object | undefined {
	const isStructured = text.startsWith('{') || text.startsWith('[');
	if (!isStructured) {
		return undefined;
	}
	return parseJson(text) as object | undefined;
}

function parseJson(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
}

/** Whether a text is marked in its cell: one that holds a structured value, and one that starts like a mark itself. */
function needsMark(text: string): boolean {
	return text.startsWith(JSON_PREFIX) || !!parseStructured(text);
}

/** Whether a column holds a list as text of its own, which the export does not mark. */
function isPlainList({ type }: ColumnMetadata): boolean {
	return type === 'simple-array';
}

/** The cell of a text, which a structured column can hold as well. */
function toTextCell(column: ColumnMetadata, text: string): string {
	if (holdsJson(column)) {
		return `${JSON_PREFIX}${toJson(maskText(text))}`;
	}
	const isMarked = !declaresText(column) && needsMark(text);
	if (isMarked) {
		return `${JSON_PREFIX}${maskText(text)}`;
	}
	return text;
}

/** The cell of a value that is not empty. */
function toCell(column: ColumnMetadata, value: unknown): unknown {
	if (typeof value === 'string') {
		return toTextCell(column, value);
	}
	if (holdsJson(column)) {
		return `${JSON_PREFIX}${toJson(value)}`;
	}
	const hasTextOfItsOwn = typeof value !== 'object' || value instanceof Date || isPlainList(column);
	if (hasTextOfItsOwn) {
		return value;
	}
	if (value instanceof Uint8Array) {
		return `${BINARY_PREFIX}${Buffer.from(value).toString('base64')}`;
	}
	if (column.relationMetadata) {
		// An eager relation is loaded as the record it links to.
		return value['id'] ?? null;
	}
	return `${JSON_PREFIX}${toJson(value)}`;
}

/**
 * Turns the values of an exported row that have no text of their own into cells {@link fromArchiveCell} reads back.
 *
 * @param columns - The columns of the row's entity.
 * @param row - The row, after its secrets were masked.
 */
export function toArchiveCells(columns: ColumnMetadata[], row: Record<string, unknown>): Record<string, unknown> {
	const cells = { ...row };
	for (const column of columns) {
		const value = cells[column.propertyName];
		const isEmpty = value === null || value === undefined;
		if (!isEmpty) {
			cells[column.propertyName] = toCell(column, value);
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
export function fromArchiveCell(column: ColumnMetadata, cell: unknown): unknown {
	if (typeof cell !== 'string') {
		return undefined;
	}
	if (BINARY_TYPES.includes(String(column.type)) && cell.startsWith(BINARY_PREFIX)) {
		return Buffer.from(cell.slice(BINARY_PREFIX.length), 'base64');
	}
	const takesValue = holdsJson(column) || column.isArray;
	const mayBeMarked = takesValue || !(declaresText(column) || isPlainList(column));
	if (!mayBeMarked || !cell.startsWith(JSON_PREFIX)) {
		return undefined;
	}
	const content = cell.slice(JSON_PREFIX.length);
	if (takesValue) {
		return parseJson(content);
	}
	if (needsMark(content)) {
		return content;
	}
	return undefined;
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
	if (typeof value === 'string') {
		return holdsMaskedCredential(parseStructured(value));
	}
	if (value === undefined || value === null || typeof value !== 'object' || value instanceof Uint8Array) {
		return false;
	}
	return Object.entries(value).some(([key, nested]) => {
		const isMasked = nested === MASKED_CREDENTIAL && namesCredential(key);
		return isMasked || holdsMaskedCredential(nested);
	});
}

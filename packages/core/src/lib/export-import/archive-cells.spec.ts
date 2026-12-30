import { ColumnMetadata } from 'typeorm/metadata/ColumnMetadata';
import { fromArchiveCell, holdsMaskedCredential, isLostCell, toArchiveCells } from './archive-cells';

const column = (values: Partial<Record<keyof ColumnMetadata, unknown>>) =>
	({ propertyName: 'value', type: 'simple-json', isNullable: true, ...values }) as unknown as ColumnMetadata;

const cellOf = (value: unknown, values: Partial<Record<keyof ColumnMetadata, unknown>> = {}) =>
	toArchiveCells([column(values)], { value })['value'];

/** As `JsonColumn({ forceType: 'text' })` declares it. */
const JSON_TEXT = { type: 'text', transformer: { to: (value: unknown) => JSON.stringify(value), from: JSON.parse } };

describe('the cells of an export archive', () => {
	it.each([
		['an object', { theme: 'dark', rows: [1, 2] }],
		['a list', ['a', 'b,c']],
		['an empty list', []],
		['an empty object', {}]
	])('hold %s as JSON', (_name, value) => {
		const cell = cellOf(value);

		expect(cell).toBe(JSON.stringify(value));
		expect(fromArchiveCell(column({}), cell)).toEqual(value);
		expect(fromArchiveCell(column(JSON_TEXT), cell)).toEqual(value);
	});

	it('hold binary content as base64', () => {
		const content = Buffer.from([0, 255, 128]);
		const cell = cellOf(content, { type: 'bytea' });

		expect(cell).toBe('base64:AP+A');
		expect(fromArchiveCell(column({ type: 'bytea' }), cell)).toEqual(content);
	});

	it('hold the id of a record that was loaded for a link', () => {
		expect(cellOf({ id: 'price-1', amount: 5 }, { relationMetadata: {} })).toBe('price-1');
	});

	it.each([['text'], [12], [true], [null], [undefined], [new Date(0)]])('leave %s as it is', (value) => {
		expect(cellOf(value)).toBe(value);
	});

	it('leave a plain list to its own column type', () => {
		expect(cellOf(['a', 'b'], { type: 'simple-array' })).toEqual(['a', 'b']);
	});

	it('mask a credential inside a structured value, and drop those of a user', () => {
		const value = {
			region: 'eu',
			connections: [{ api_key: 'live-key', clientSecret: 'live-secret' }],
			author: { id: 'user-1', email: 'marie@example.com', hash: 'digest', refreshToken: 'token' }
		};

		const masked = JSON.parse(String(cellOf(value)));

		expect(masked.region).toBe('eu');
		expect(masked.connections).toEqual([{ api_key: '********', clientSecret: '********' }]);
		expect(masked.author).toEqual({ id: 'user-1', email: 'marie@example.com' });
		expect(value.connections[0].api_key).toBe('live-key');
		expect(holdsMaskedCredential(masked)).toBe(true);
	});

	it('mask it in the text SQLite keeps instead, and leave any other text alone', () => {
		expect(cellOf('{ "apiKey": "live-key" }', { type: 'text' })).toBe('{"apiKey":"********"}');
		expect(cellOf('{ "theme":  "dark" }', { type: 'text' })).toBe('{ "theme":  "dark" }');
		expect(cellOf('[draft] apiKey', { type: 'text' })).toBe('[draft] apiKey');
	});

	it('are read as text where the column holds text', () => {
		expect(fromArchiveCell(column({ type: 'text' }), '[1, 2]')).toBeUndefined();
		expect(fromArchiveCell(column({}), '[not json')).toBeUndefined();
		expect(fromArchiveCell(column({}), 'plain')).toBeUndefined();
	});

	it('are left out where an older archive lost the value, unless the row needs one', () => {
		expect(isLostCell(column({}), '[object Object]')).toBe(true);
		expect(isLostCell(column({ isNullable: false, default: '{}' }), '[object Object]')).toBe(true);
		expect(isLostCell(column({ isNullable: false }), '[object Object]')).toBe(false);
		expect(isLostCell(column({ type: 'text' }), '[object Object]')).toBe(false);
	});
});

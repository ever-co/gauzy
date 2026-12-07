import { findReservedDataKey, RESERVED_DATA_KEYS } from './reserved-data-keys';

/**
 * A key of a request body that the validation pipe and the object builder behind it would drop without a word: the
 * walk finds it, with where it sits, so the request can be refused naming it.
 */
describe('findReservedDataKey', () => {
	const sixKeys = ['toString', 'valueOf', 'hasOwnProperty', 'constructor', 'prototype', '__proto__'];

	it('holds exactly the six names', () => {
		expect([...RESERVED_DATA_KEYS].sort()).toEqual([...sixKeys].sort());
	});

	it('names a key held by a free-form object of the body', () => {
		const body = JSON.parse('{ "name": "Acme", "metadata": { "toString": "x" } }');

		expect(findReservedDataKey(body)).toEqual({ key: 'toString', path: 'metadata.toString' });
	});

	describe.each(sixKeys)('the key %s', (key) => {
		const asJson = JSON.stringify(key);

		it('at the top of the body', () => {
			const body = JSON.parse(`{ "name": "Acme", ${asJson}: "x" }`);

			expect(findReservedDataKey(body)).toEqual({ key, path: key });
		});

		it('nested in an object', () => {
			const body = JSON.parse(`{ "metadata": { "settings": { ${asJson}: { "isAdmin": true } } } }`);

			expect(findReservedDataKey(body)).toEqual({ key, path: `metadata.settings.${key}` });
		});

		it('inside a list', () => {
			const body = JSON.parse(`{ "lines": [{ "sku": "A-1" }, { "options": [{ ${asJson}: null }] }] }`);

			expect(findReservedDataKey(body)).toEqual({ key, path: `lines[1].options[0].${key}` });
		});

		it('in a body that is itself a list', () => {
			const body = JSON.parse(`[{ "query": "{ a }" }, { "variables": { ${asJson}: 1 } }]`);

			expect(findReservedDataKey(body)).toEqual({ key, path: `[1].variables.${key}` });
		});
	});

	it('reads __proto__ as the key a raw JSON text holds, not as the object prototype', () => {
		const body = JSON.parse('{ "metadata": { "__proto__": { "isAdmin": true } } }');

		expect(findReservedDataKey(body)).toEqual({ key: '__proto__', path: 'metadata.__proto__' });
	});

	it('passes an ordinary body and leaves it exactly as it was', () => {
		const sent =
			'{ "name": "Marie", "email": "marie@example.com", "tags": ["a", "b"], "metadata": { "color": "#fff", "rows": [{ "sku": "A-1", "qty": 2 }] } }';
		const body = JSON.parse(sent);

		expect(findReservedDataKey(body)).toBeNull();
		expect(body).toEqual(JSON.parse(sent));
	});

	it('only refuses the exact names, never a value or a longer key', () => {
		const body = JSON.parse(
			'{ "field": "constructor", "tags": ["toString", "__proto__"], "toStringValue": 1, "Constructor": 2, "proto": 3, "prototypes": 4 }'
		);

		expect(findReservedDataKey(body)).toBeNull();
	});

	it('passes a body that is not an object', () => {
		expect(findReservedDataKey(undefined)).toBeNull();
		expect(findReservedDataKey(null)).toBeNull();
		expect(findReservedDataKey('toString')).toBeNull();
		expect(findReservedDataKey(42)).toBeNull();
	});

	it('reads a body nested deeper than the call stack', () => {
		const root: Record<string, unknown> = {};
		let level = root;
		for (let depth = 0; depth < 100_000; depth++) {
			const next: Record<string, unknown> = {};
			level.child = next;
			level = next;
		}
		level.child = JSON.parse('{ "valueOf": 1 }');

		expect(findReservedDataKey(root)?.key).toBe('valueOf');
	});

	it('reads an object it meets twice only once', () => {
		const shared: Record<string, unknown> = { sku: 'A-1' };
		shared.self = shared;

		expect(findReservedDataKey({ first: shared, second: shared })).toBeNull();
	});
});

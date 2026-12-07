import { findReservedDataKey, findReservedQueryKey, RESERVED_DATA_KEYS } from './reserved-data-keys';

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

/**
 * The query parser keeps `toString`, `valueOf`, `hasOwnProperty`, `constructor` and `prototype` as keys, which the
 * validation pipe then drops like a body's, and drops `__proto__` itself: the raw query is read for all six.
 */
describe('findReservedQueryKey', () => {
	it.each(['toString', 'valueOf', 'hasOwnProperty', 'constructor', 'prototype', '__proto__'])(
		'names the key %s in a parameter name, with the name as sent',
		(key) => {
			expect(findReservedQueryKey(`search=Acme&where[metadata][${key}]=1`)).toEqual({
				key,
				path: `where[metadata][${key}]`
			});
		}
	);

	it('names a reserved parameter at the top of the query', () => {
		expect(findReservedQueryKey('constructor=1')).toEqual({ key: 'constructor', path: 'constructor' });
		expect(findReservedQueryKey('__proto__[isAdmin]=true')).toEqual({
			key: '__proto__',
			path: '__proto__[isAdmin]'
		});
	});

	it('reads a name the way the query parser decodes it', () => {
		expect(findReservedQueryKey('%5F%5Fproto%5F%5F%5BisAdmin%5D=true')).toEqual({
			key: '__proto__',
			path: '__proto__[isAdmin]'
		});
		expect(findReservedQueryKey('where%5BtoString%5D')).toEqual({ key: 'toString', path: 'where[toString]' });
		expect(findReservedQueryKey('filter[a=b][valueOf]=1')).toEqual({
			key: 'valueOf',
			path: 'filter[a=b][valueOf]'
		});
		expect(findReservedQueryKey('%E0%A4%A[prototype]=1')).toEqual({
			key: 'prototype',
			path: '%E0%A4%A[prototype]'
		});
	});

	it('passes an ordinary query, values and dotted names included', () => {
		const query =
			'where[organizationId]=4b1d7c1e&relations[0]=tags&order[createdAt]=DESC&search=toString&tags[]=constructor&a.toString=1&bad=%E0%A4%A';

		expect(findReservedQueryKey(query)).toBeNull();
		expect(findReservedQueryKey('')).toBeNull();
	});
});

import {
	findReservedDataKey,
	findReservedFormKey,
	findReservedQueryKey,
	isReservedDataKey,
	RESERVED_DATA_KEYS
} from './reserved-data-keys';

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

		expect(findReservedDataKey(root)).toEqual({
			key: 'valueOf',
			path: `...child${'.child'.repeat(18)}.valueOf`
		});
	});

	it('spells out the last 20 keys of a deep path behind an ellipsis, however deep the key sits', () => {
		const depth = 1_000_000;
		const body = JSON.parse(`${'['.repeat(depth)}{ "toString": 1 }${']'.repeat(depth)}`);

		expect(findReservedDataKey(body)).toEqual({ key: 'toString', path: `...${'[0]'.repeat(19)}.toString` });
	});

	it('spells out a path of 20 keys whole, and cuts one of 21', () => {
		const twenty = JSON.parse(`${'{ "a": '.repeat(19)}{ "toString": 1 }${' }'.repeat(19)}`);
		const twentyOne = JSON.parse(`${'{ "a": '.repeat(20)}{ "toString": 1 }${' }'.repeat(20)}`);

		expect(findReservedDataKey(twenty)?.path).toBe(`a${'.a'.repeat(18)}.toString`);
		expect(findReservedDataKey(twentyOne)?.path).toBe(`...a${'.a'.repeat(18)}.toString`);
	});

	it('never reads the name the route reads the body by as a key of the body', () => {
		const body = JSON.parse('{ "name": "Acme" }');

		expect(findReservedDataKey(body, isReservedDataKey, 'prototype')).toBeNull();
		expect(findReservedDataKey(body, isReservedDataKey, 'constructor')).toBeNull();
		expect(findReservedDataKey(body, isReservedDataKey, '__proto__')).toBeNull();
	});

	it('starts the path with the name the route reads the body by', () => {
		const payload = JSON.parse('{ "prototype": 1 }');
		const lines = JSON.parse('[{ "sku": "A-1" }, { "toString": "x" }]');

		expect(findReservedDataKey(payload, isReservedDataKey, 'payload')).toEqual({
			key: 'prototype',
			path: 'payload.prototype'
		});
		expect(findReservedDataKey(lines, isReservedDataKey, 'lines')).toEqual({
			key: 'toString',
			path: 'lines[1].toString'
		});
		expect(findReservedDataKey(lines, isReservedDataKey, '')).toEqual({ key: 'toString', path: '[1].toString' });
	});

	it('counts the name the route reads the body by as the first of the 20 keys spelled out', () => {
		const nineteen = JSON.parse(`${'{ "a": '.repeat(18)}{ "toString": 1 }${' }'.repeat(18)}`);
		const twenty = JSON.parse(`${'{ "a": '.repeat(19)}{ "toString": 1 }${' }'.repeat(19)}`);

		expect(findReservedDataKey(nineteen, isReservedDataKey, 'payload')?.path).toBe(
			`payload${'.a'.repeat(18)}.toString`
		);
		expect(findReservedDataKey(twenty, isReservedDataKey, 'payload')?.path).toBe(`...a${'.a'.repeat(18)}.toString`);
	});

	it('names the key by its own path when a deeper branch beside it is read first', () => {
		const deepList = JSON.parse(`${'['.repeat(100_000)}1${']'.repeat(100_000)}`);
		const body = { order: { bad: JSON.parse('{ "toString": 1 }'), safe: deepList } };

		expect(findReservedDataKey(body)).toEqual({ key: 'toString', path: 'order.bad.toString' });
	});

	it('cuts a path holding a long key to its last 256 characters', () => {
		const longKey = 'k'.repeat(1_000);
		const body = JSON.parse(`{ "${longKey}": { "toString": 1 } }`);

		const path = findReservedDataKey(body)?.path ?? '';

		expect(path).toHaveLength(3 + 256);
		expect(path).toBe(`...${`${longKey}.toString`.slice(-256)}`);
	});

	it('reads a value shared under two keys under each of them', () => {
		const shared = { sku: 'A-1', rows: [{ qty: 2 }] };

		expect(findReservedDataKey({ first: shared, second: shared })).toBeNull();
	});

	it('looks only for the keys a filter asks for, past a reserved key it leaves out', () => {
		const body = JSON.parse('{ "notes": { "toString": "x" }, "lines": [{ "prototype": 1 }] }');
		const isPrototype = (key: string): boolean => key === 'prototype';

		expect(findReservedDataKey(body, isPrototype)).toEqual({ key: 'prototype', path: 'lines[0].prototype' });
		expect(findReservedDataKey(JSON.parse('{ "notes": { "toString": "x" } }'), isPrototype)).toBeNull();
	});

	it('hands a filter the object holding the key, so it can read the value', () => {
		const isConstructorWithValue = (key: string, holder: Readonly<Record<string, unknown>>): boolean =>
			key === 'constructor' && Boolean(holder[key]);

		expect(findReservedDataKey(JSON.parse('{ "a": { "constructor": 0 } }'), isConstructorWithValue)).toBeNull();
		expect(findReservedDataKey(JSON.parse('{ "a": { "constructor": "x" } }'), isConstructorWithValue)).toEqual({
			key: 'constructor',
			path: 'a.constructor'
		});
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

	it('finds a name split by brackets sent encoded, as the parser reads them', () => {
		expect(findReservedQueryKey('filter%5Ba=b%5D%5BvalueOf%5D=1')).toEqual({
			key: 'valueOf',
			path: 'filter[a=b][valueOf]'
		});
	});

	it('splits a name into the text before the first bracket and each balanced bracket group, as the parser does', () => {
		expect(findReservedQueryKey('note[constructor]=1')).toEqual({ key: 'constructor', path: 'note[constructor]' });
		expect(findReservedQueryKey('a[b]x[toString]=1')).toEqual({ key: 'toString', path: 'a[b]x[toString]' });
		expect(findReservedQueryKey('note]constructor=1')).toBeNull();
		expect(findReservedQueryKey('a[toString=1')).toBeNull();
		expect(findReservedQueryKey('a[b[toString]]=1')).toBeNull();
	});

	it('leaves a key past the five groups the query parser reads, which it keeps whole as one literal key', () => {
		expect(findReservedQueryKey('a[1][2][3][4][toString]=1')?.key).toBe('toString');
		expect(findReservedQueryKey('a[1][2][3][4][5][toString]=1')).toBeNull();
	});

	it('reads only the first 1000 parameters, as the parser does', () => {
		const ordinary = Array.from({ length: 1_000 }, (_, position) => `p${position}=1`).join('&');

		expect(findReservedQueryKey(`${ordinary}&constructor=1`)).toBeNull();
		expect(findReservedQueryKey(`constructor=1&${ordinary}`)?.key).toBe('constructor');
	});

	it('looks only for the keys a filter asks for, past a reserved key it leaves out', () => {
		const isProto = (key: string): boolean => key === '__proto__';

		expect(findReservedQueryKey('a[toString]=1&b[__proto__][c]=1', isProto)).toEqual({
			key: '__proto__',
			path: 'b[__proto__][c]'
		});
		expect(findReservedQueryKey('a[toString]=1&constructor=2', isProto)).toBeNull();
	});

	it('passes an ordinary query, values and dotted names included', () => {
		const query =
			'where[organizationId]=4b1d7c1e&relations[0]=tags&order[createdAt]=DESC&search=toString&tags[]=constructor&a.toString=1&bad=%E0%A4%A';

		expect(findReservedQueryKey(query)).toBeNull();
		expect(findReservedQueryKey('')).toBeNull();
	});
});

describe('findReservedFormKey', () => {
	it('finds a reserved field name of a form body, __proto__ included, with the name as its path', () => {
		expect(findReservedFormKey(Buffer.from('name=Acme&metadata[__proto__][isAdmin]=true'))).toEqual({
			key: '__proto__',
			path: 'metadata[__proto__][isAdmin]'
		});
		expect(findReservedFormKey(Buffer.from('name=Acme&metadata[color]=blue'))).toBeNull();
	});

	it('reads the 32 groups the form parser reads, past the five of the query parser', () => {
		const name = 'a[1][2][3][4][5][toString]=1';

		expect(findReservedFormKey(Buffer.from(name))?.key).toBe('toString');
		expect(findReservedQueryKey(name)).toBeNull();
	});

	it('decodes names in the charset the form parser read the form with', () => {
		const form = Buffer.from('caf%E9[%5F%5Fproto%5F%5F]=1');

		expect(findReservedFormKey(form, 'iso-8859-1')).toEqual({ key: '__proto__', path: 'café[__proto__]' });
		expect(findReservedFormKey(form, 'utf-8')).toBeNull();
	});

	it('looks only for the keys a filter asks for, past a reserved key it leaves out', () => {
		const isProto = (key: string): boolean => key === '__proto__';

		expect(findReservedFormKey(Buffer.from('a[valueOf]=1&__proto__[b]=1'), 'utf-8', isProto)).toEqual({
			key: '__proto__',
			path: '__proto__[b]'
		});
		expect(findReservedFormKey(Buffer.from('a[valueOf]=1'), 'utf-8', isProto)).toBeNull();
	});

	it('skips a leading byte order mark of a UTF-8 form, as the form parser does', () => {
		const form = Buffer.from('﻿__proto__[isAdmin]=true&name=Acme');

		expect(findReservedFormKey(form, 'utf-8')).toEqual({ key: '__proto__', path: '__proto__[isAdmin]' });
	});
});

import { FindOperator, In, InstanceChecker, LessThan, MoreThan } from 'typeorm';
import { ApiQuery, ApiQueryError, FilterNode, SortKey } from './query-ast';
import type { ApiQuerySchema } from './query-schema';
import { parseFilter } from './filter-parser';
import { parseSort } from './sort-parser';
import { toApiQuery } from './query-parser';
import {
	cursorToFilterNode,
	toFindManyOptions,
	toMikroOrmFindOptions,
	toMikroOrmWhere,
	toWhereClause
} from './query-translator';
import {
	DynamicQueryCondition,
	DynamicQueryField,
	DynamicQueryFieldResolver,
	DynamicQuerySort,
	findDynamicQueryField,
	isDynamicQueryFieldKey,
	registerDynamicQueryFields
} from './dynamic-query-fields';

/**
 * The dynamic-field hook of the query protocol.
 *
 * A contacts list declares its own fields; a tenant's custom fields are `cf.<key>`, which no declaration can list.
 * Unbound, `cf.` is what it always was. Bound, the parsers ask the resolver what `cf.<key>` is and the translator asks
 * it how each engine reads it.
 */

const contacts: ApiQuerySchema = {
	resource: 'contact',
	filterable: ['id', 'name', 'status'],
	sortable: ['name', 'createdAt'],
	kinds: { id: 'ID', name: 'STRING', status: 'ENUM' }
};

/** The fields of the contacts resource, as a custom-field package would answer them. */
const CONTACT_FIELDS: Readonly<Record<string, DynamicQueryField>> = {
	renewal: { kind: 'DATE', filterable: true, sortable: true },
	region: { kind: 'STRING', filterable: true, sortable: false },
	notes: { kind: 'STRING', filterable: false, sortable: true }
};

/** How a condition reads once a resolver wrote it: its key, operator, value and negation. */
function spelled(condition: DynamicQueryCondition): string {
	return `${condition.field.key}:${condition.op}:${condition.value}:${condition.negate}`;
}

/** A resolver over {@link CONTACT_FIELDS} that keys every condition on the record's id, as a semi-join does. */
function contactFieldResolver(): DynamicQueryFieldResolver & { resolve: jest.Mock } {
	return {
		resolve: jest.fn((resource: string, key: string) => {
			if (resource !== 'contact') {
				return undefined;
			}
			return CONTACT_FIELDS[key];
		}),
		toTypeOrmWhere: (condition: DynamicQueryCondition) => ({ id: In([spelled(condition)]) }),
		toMikroOrmWhere: (condition: DynamicQueryCondition) => ({ id: { $in: [spelled(condition)] } }),
		toTypeOrmOrder: (sort: DynamicQuerySort) => ({ [`${sort.field.key}Value`]: sort.direction }),
		toMikroOrmOrder: (sort: DynamicQuerySort) => ({ [`values.${sort.field.key}`]: sort.direction })
	};
}

/** The catalogue code a call raises, or `undefined` when it does not raise. */
function codeOf(call: () => unknown): string | undefined {
	try {
		call();
		return undefined;
	} catch (error) {
		return (error as ApiQueryError).code;
	}
}

/** A query with nothing in it but what a case sets. */
function query(overrides: Partial<ApiQuery> = {}): ApiQuery {
	return {
		resource: 'contact',
		sort: [],
		page: { mode: 'OFFSET', number: 1, limit: 10 },
		expand: [],
		withDeleted: false,
		context: {},
		legacy: false,
		...overrides
	};
}

/** The values an operator was built over, when it is one. */
function operatorValues(operator: unknown): unknown[] {
	return (operator as FindOperator<unknown[]>).value as unknown[];
}

const RENEWAL = { prefix: 'cf', key: 'renewal', resource: 'contact' };

const releases: Array<() => void> = [];

/** Binds the contacts resolver to `cf` for one case. */
function bindContactFields(): DynamicQueryFieldResolver & { resolve: jest.Mock } {
	const resolver = contactFieldResolver();
	releases.push(registerDynamicQueryFields('cf', resolver));
	return resolver;
}

afterEach(() => {
	while (releases.length > 0) {
		releases.pop()?.();
	}
});

describe('dynamic query fields, unbound', () => {
	it('refuses a cf. filter as an unknown field of a resource that lists its fields', () => {
		expect(codeOf(() => parseFilter({ 'cf.renewal': { lt: '2026-12-01' } }, contacts))).toBe(
			'QUERY_UNKNOWN_FILTER_FIELD'
		);
		expect(codeOf(() => toApiQuery({ filter: { 'cf.renewal': { lt: '2026-12-01' } } }, contacts))).toBe(
			'QUERY_UNKNOWN_FILTER_FIELD'
		);
	});

	it('refuses a cf. sort as a field the resource does not sort by', () => {
		expect(codeOf(() => parseSort('cf.renewal', contacts))).toBe('QUERY_SORT_NOT_ALLOWED');
	});

	it('passes a cf. path through as a declared path where nothing is declared, as before', () => {
		const node = parseFilter({ 'cf.renewal': 'x' });

		expect(node).toEqual({ kind: 'condition', path: ['cf', 'renewal'], op: 'eq', value: 'x' });
		expect(node).not.toHaveProperty('dynamic');
		expect(parseSort('cf.renewal')).toEqual([{ field: 'cf.renewal', direction: 'ASC' }]);
	});

	it('finds no dynamic field', () => {
		expect(findDynamicQueryField('cf.renewal', contacts)).toBeUndefined();
	});
});

describe('registerDynamicQueryFields', () => {
	it('refuses a second resolver for one prefix, and keeps the first', () => {
		const first = bindContactFields();

		expect(() => registerDynamicQueryFields('cf', contactFieldResolver())).toThrow(
			'Dynamic query fields "cf." are registered twice'
		);
		findDynamicQueryField('cf.renewal', contacts);
		expect(first.resolve).toHaveBeenCalledWith('contact', 'renewal');
	});

	it.each([['cf.'], ['CF'], [''], ['custom fields']])('refuses "%s", which is not a prefix', (prefix) => {
		expect(() => registerDynamicQueryFields(prefix, contactFieldResolver())).toThrow(
			'is not a dynamic query field prefix'
		);
	});

	it('unbinds the resolver again, and cf. is refused as before', () => {
		const release = registerDynamicQueryFields('cf', contactFieldResolver());
		release();

		expect(codeOf(() => parseFilter({ 'cf.renewal': { lt: '2026-12-01' } }, contacts))).toBe(
			'QUERY_UNKNOWN_FILTER_FIELD'
		);
	});

	it('leaves a newer resolver bound when an older one is released', () => {
		const releaseOld = registerDynamicQueryFields('cf', contactFieldResolver());
		releaseOld();
		const newer = bindContactFields();
		releaseOld();

		expect(findDynamicQueryField('cf.renewal', contacts)?.field).toBe(CONTACT_FIELDS['renewal']);
		expect(newer.resolve).toHaveBeenCalledTimes(1);
	});

	it('leaves the same resolver bound again when the release of its first binding runs twice', () => {
		const resolver = contactFieldResolver();
		const releaseFirst = registerDynamicQueryFields('cf', resolver);
		releaseFirst();
		releases.push(registerDynamicQueryFields('cf', resolver));
		releaseFirst();

		expect(findDynamicQueryField('cf.renewal', contacts)?.field).toBe(CONTACT_FIELDS['renewal']);
	});
});

describe('isDynamicQueryFieldKey: the keys a package may give its fields', () => {
	it.each([['renewal'], ['renewal_date'], ['R2'], ['r'.repeat(64)]])('accepts "%s"', (key) => {
		expect(isDynamicQueryFieldKey(key)).toBe(true);
	});

	it.each([['2nd_address'], ['_internal'], ['renewal-date'], ['renewal.date'], [''], ['r'.repeat(65)]])(
		'refuses "%s"',
		(key) => {
			expect(isDynamicQueryFieldKey(key)).toBe(false);
		}
	);

	it('refuses as the parsers do: a key it refuses is never asked of the resolver', () => {
		const resolver = bindContactFields();

		expect(isDynamicQueryFieldKey('_internal')).toBe(false);
		expect(codeOf(() => parseFilter({ 'cf._internal': 'x' }, contacts))).toBe('QUERY_UNKNOWN_FILTER_FIELD');
		expect(resolver.resolve).not.toHaveBeenCalled();
	});
});

describe('dynamic query fields, bound: the filter parser', () => {
	it('reads a known field with the kind its resolver gives, and marks the condition', () => {
		bindContactFields();

		expect(parseFilter({ 'cf.renewal': { lt: '2026-12-01' } }, contacts)).toEqual({
			kind: 'condition',
			path: ['cf', 'renewal'],
			op: 'lt',
			value: '2026-12-01',
			dynamic: RENEWAL
		});
	});

	it('checks the operator and the value against that kind', () => {
		bindContactFields();

		expect(codeOf(() => parseFilter({ 'cf.renewal': { like: '2026%' } }, contacts))).toBe(
			'QUERY_UNSUPPORTED_OPERATOR'
		);
		expect(codeOf(() => parseFilter({ 'cf.renewal': { lt: '2026-02-31' } }, contacts))).toBe(
			'VALIDATION_INVALID_DATE_RANGE'
		);
	});

	it('refuses a key the resolver does not know, or does not let be filtered on, as an unknown field', () => {
		const resolver = bindContactFields();

		expect(codeOf(() => parseFilter({ 'cf.vehicle': 'van' }, contacts))).toBe('QUERY_UNKNOWN_FILTER_FIELD');
		expect(resolver.resolve).toHaveBeenCalledWith('contact', 'vehicle');
		expect(codeOf(() => parseFilter({ 'cf.notes': 'late' }, contacts))).toBe('QUERY_UNKNOWN_FILTER_FIELD');
	});

	it('does not ask the resolver about a key that cannot name a field', () => {
		const resolver = bindContactFields();

		expect(codeOf(() => parseFilter({ 'cf.renewal-date': 'x' }, contacts))).toBe('QUERY_UNKNOWN_FILTER_FIELD');
		expect(resolver.resolve).not.toHaveBeenCalled();
	});

	it('leaves the declared fields beside it as they were', () => {
		bindContactFields();

		expect(parseFilter({ status: 'ACTIVE', 'cf.region': 'North' }, contacts)).toEqual({
			kind: 'and',
			children: [
				{ kind: 'condition', path: ['status'], op: 'eq', value: 'ACTIVE' },
				{
					kind: 'condition',
					path: ['cf', 'region'],
					op: 'eq',
					value: 'North',
					dynamic: { prefix: 'cf', key: 'region', resource: 'contact' }
				}
			]
		});
	});

	it('keeps a field the resource declares itself as a declared field', () => {
		const resolver = bindContactFields();
		const declaring: ApiQuerySchema = {
			...contacts,
			filterable: ['cf.renewal'],
			kinds: { 'cf.renewal': 'STRING' }
		};

		expect(parseFilter({ 'cf.renewal': 'soon' }, declaring)).toEqual({
			kind: 'condition',
			path: ['cf', 'renewal'],
			op: 'eq',
			value: 'soon'
		});
		expect(resolver.resolve).not.toHaveBeenCalled();
	});

	it('asks nothing where no resource is declared, and passes the path through as before', () => {
		const resolver = bindContactFields();

		expect(parseFilter({ 'cf.renewal': 'x' })).toEqual({
			kind: 'condition',
			path: ['cf', 'renewal'],
			op: 'eq',
			value: 'x'
		});
		expect(resolver.resolve).not.toHaveBeenCalled();
	});
});

describe('dynamic query fields, bound: the sort parser', () => {
	it('marks a key its resolver lets be sorted by, beside the declared keys', () => {
		bindContactFields();

		expect(parseSort('name,-cf.renewal', contacts)).toEqual([
			{ field: 'name', direction: 'ASC' },
			{ field: 'cf.renewal', direction: 'DESC', dynamic: RENEWAL }
		]);
	});

	it('refuses a key the resolver does not let be sorted by, or does not know', () => {
		bindContactFields();

		expect(codeOf(() => parseSort('cf.region', contacts))).toBe('QUERY_SORT_NOT_ALLOWED');
		expect(codeOf(() => parseSort('cf.vehicle', contacts))).toBe('QUERY_SORT_NOT_ALLOWED');
	});
});

describe('dynamic query fields, bound: the translator', () => {
	it('hands a TypeORM condition to the resolver, and merges it with the declared ones', () => {
		bindContactFields();
		const where = toWhereClause(
			parseFilter({ status: 'ACTIVE', 'cf.renewal': { lt: '2026-12-01' } }, contacts)
		) as Record<string, unknown>;

		expect(Object.keys(where)).toEqual(['status', 'id']);
		expect(operatorValues(where['id'])).toEqual(['renewal:lt:2026-12-01:false']);
	});

	it('combines two TypeORM conditions the resolver keys on one column with And', () => {
		bindContactFields();
		const where = toWhereClause(
			parseFilter({ 'cf.renewal': { gte: '2026-01-01', lt: '2026-12-01' }, 'cf.region': 'North' }, contacts)
		) as Record<string, unknown>;
		const combined = where['id'] as FindOperator<FindOperator<unknown>[]>;

		expect(InstanceChecker.isFindOperator(combined)).toBe(true);
		expect(combined.type).toBe('and');
		const parts = JSON.stringify(combined);
		expect(parts).toContain('renewal:gte:2026-01-01:false');
		expect(parts).toContain('renewal:lt:2026-12-01:false');
		expect(parts).toContain('region:eq:North:false');
	});

	it('tells the resolver a condition is negated', () => {
		bindContactFields();
		const condition = parseFilter({ 'cf.region': 'North' }, contacts) as FilterNode;
		const negated: FilterNode = { kind: 'and', negated: true, children: [condition] };

		expect(operatorValues((toWhereClause(negated) as Record<string, unknown>)['id'])).toEqual([
			'region:eq:North:true'
		]);
		expect(toMikroOrmWhere(negated)).toEqual({ id: { $in: ['region:eq:North:true'] } });
	});

	it('hands a MikroORM condition to the resolver, inside the tree', () => {
		bindContactFields();

		expect(
			toMikroOrmWhere(parseFilter({ status: 'ACTIVE', 'cf.renewal': { lt: '2026-12-01' } }, contacts))
		).toEqual({
			$and: [{ status: { $eq: 'ACTIVE' } }, { id: { $in: ['renewal:lt:2026-12-01:false'] } }]
		});
	});

	it('orders by the resolver fragment of each engine, in the order of the sort keys', () => {
		bindContactFields();
		const sorted = query({ sort: parseSort('-cf.renewal,name', contacts) });

		expect(Object.entries(toFindManyOptions(sorted).order)).toEqual([
			['renewalValue', 'DESC'],
			['name', 'ASC']
		]);
		expect(Object.entries(toMikroOrmFindOptions(sorted).orderBy)).toEqual([
			['values.renewal', 'DESC'],
			['name', 'ASC']
		]);
	});

	it('resumes a cursor on a dynamic sort through the resolver', () => {
		bindContactFields();
		const sort: SortKey[] = parseSort('cf.renewal', contacts);
		const resume = cursorToFilterNode({ sortValue: '2026-06-01', id: 'c-17' }, sort);

		expect(toMikroOrmWhere(resume)).toEqual({
			$or: [
				{ id: { $in: ['renewal:gt:2026-06-01:false'] } },
				{ $and: [{ id: { $in: ['renewal:eq:2026-06-01:false'] } }, { id: { $gt: 'c-17' } }] }
			]
		});
	});

	it('refuses a marked field whose resolver was unbound since the query was read', () => {
		const release = registerDynamicQueryFields('cf', contactFieldResolver());
		const filter = parseFilter({ 'cf.renewal': { lt: '2026-12-01' } }, contacts);
		const sort = parseSort('cf.renewal', contacts);
		release();

		expect(codeOf(() => toWhereClause(filter))).toBe('QUERY_UNKNOWN_FILTER_FIELD');
		expect(codeOf(() => toMikroOrmWhere(filter))).toBe('QUERY_UNKNOWN_FILTER_FIELD');
		expect(codeOf(() => toFindManyOptions(query({ sort })))).toBe('QUERY_SORT_NOT_ALLOWED');
	});
});

describe('dynamic query fields, bound: TypeORM fragments that meet on one path', () => {
	const withCustomer: ApiQuerySchema = { ...contacts, filterable: [...(contacts.filterable ?? []), 'customer.name'] };

	/** Binds a contacts resolver to `cf` whose TypeORM conditions are the fragments `write` gives. */
	function bindFieldsWriting(write: (condition: DynamicQueryCondition) => Record<string, unknown>): void {
		const resolver: DynamicQueryFieldResolver = { ...contactFieldResolver(), toTypeOrmWhere: write };
		releases.push(registerDynamicQueryFields('cf', resolver));
	}

	/** The operator at a path of a where clause. */
	function operatorAt(where: unknown, path: string[]): FindOperator<unknown> {
		const leaf = path.reduce((node, segment) => (node as Record<string, unknown>)[segment], where);
		return leaf as FindOperator<unknown>;
	}

	it('keeps both conditions two fragments put on one relation', () => {
		bindFieldsWriting((condition) => ({ customer: { id: In([spelled(condition)]) } }));
		const where = toWhereClause(
			parseFilter({ 'cf.renewal': { gte: '2026-01-01' }, 'cf.region': 'North' }, contacts)
		);
		const combined = operatorAt(where, ['customer', 'id']);

		expect(combined.type).toBe('and');
		expect(JSON.stringify(combined)).toContain('renewal:gte:2026-01-01:false');
		expect(JSON.stringify(combined)).toContain('region:eq:North:false');
	});

	it('keeps both bounds of a range two fragments put on one nested column', () => {
		bindFieldsWriting((condition) => {
			if (condition.op === 'gte') {
				return { values: { amount: MoreThan(10) } };
			}
			return { values: { amount: LessThan(20) } };
		});
		const where = toWhereClause(parseFilter({ 'cf.renewal': { gte: '2026-01-01', lt: '2026-12-01' } }, contacts));
		const combined = operatorAt(where, ['values', 'amount']);

		expect(combined.type).toBe('and');
		expect(JSON.stringify(combined)).toContain('"_type":"moreThan"');
		expect(JSON.stringify(combined)).toContain('"_type":"lessThan"');
	});

	it('keeps a plain value beside an operator on one column, as equality', () => {
		bindFieldsWriting((condition) => {
			if (condition.op === 'eq') {
				return { id: 'c-17' };
			}
			return { id: In([spelled(condition)]) };
		});
		const where = toWhereClause(
			parseFilter({ 'cf.renewal': { lt: '2026-12-01' }, 'cf.region': 'North' }, contacts)
		);
		const combined = operatorAt(where, ['id']);

		expect(combined.type).toBe('and');
		expect(JSON.stringify(combined)).toContain('renewal:lt:2026-12-01:false');
		expect(JSON.stringify(combined)).toContain('"_type":"equal","_value":"c-17"');
	});

	it('gives each alternative of a disjunction its own copy of a relation a fragment uses', () => {
		bindFieldsWriting((condition) => ({ customer: { id: In([spelled(condition)]) } }));
		const filter = parseFilter(
			{ 'cf.region': 'North', $or: [{ 'customer.name': 'Acme' }, { 'customer.name': 'Globex' }] },
			withCustomer
		);
		const alternatives = toWhereClause(filter) as unknown[];

		expect(alternatives.map((alternative) => operatorAt(alternative, ['customer', 'name']).value)).toEqual([
			'Acme',
			'Globex'
		]);
		expect(alternatives.map((alternative) => operatorAt(alternative, ['customer', 'id']).type)).toEqual([
			'in',
			'in'
		]);
	});

	it('refuses two conditions on one path that cannot both be kept', () => {
		bindFieldsWriting((condition) => {
			if (condition.op === 'eq') {
				return { id: ['c-17', 'c-18'] };
			}
			return { id: In([spelled(condition)]) };
		});
		const filter = parseFilter({ 'cf.renewal': { lt: '2026-12-01' }, 'cf.region': 'North' }, contacts);

		expect(() => toWhereClause(filter)).toThrow('Two conditions on "id" cannot be combined');
	});

	it('keeps both plain values two fragments put on one column at the top of a conjunction', () => {
		bindFieldsWriting((condition) => {
			if (condition.op === 'eq') {
				return { id: 'c-18' };
			}
			return { id: 'c-17' };
		});
		const where = toWhereClause(
			parseFilter({ 'cf.renewal': { lt: '2026-12-01' }, 'cf.region': 'North' }, contacts)
		);
		const combined = operatorAt(where, ['id']);

		expect(combined.type).toBe('and');
		expect(JSON.stringify(combined)).toContain('"_type":"equal","_value":"c-17"');
		expect(JSON.stringify(combined)).toContain('"_type":"equal","_value":"c-18"');
	});

	it.each([
		['before', { id: 'c-17', 'cf.region': 'North' }],
		['after', { 'cf.region': 'North', id: 'c-17' }]
	])('keeps a plain value a fragment puts on a column a declared condition uses, read %s it', (_order, raw) => {
		bindFieldsWriting(() => ({ id: 'c-18' }));
		const combined = operatorAt(toWhereClause(parseFilter(raw, contacts)), ['id']);

		expect(combined.type).toBe('and');
		expect(JSON.stringify(combined)).toContain('"_value":"c-17"');
		expect(JSON.stringify(combined)).toContain('"_value":"c-18"');
	});

	it('refuses a list a fragment puts on a column a declared condition uses', () => {
		bindFieldsWriting(() => ({ id: ['c-18', 'c-19'] }));
		const filter = parseFilter({ id: 'c-17', 'cf.region': 'North' }, contacts);

		expect(() => toWhereClause(filter)).toThrow('Two conditions on "id" cannot be combined');
	});
});

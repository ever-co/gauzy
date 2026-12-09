import {
	And,
	Between,
	Equal,
	FindOperator,
	ILike,
	In,
	InstanceChecker,
	IsNull,
	JsonContains,
	LessThan,
	LessThanOrEqual,
	Like,
	MoreThan,
	MoreThanOrEqual,
	Not
} from 'typeorm';
import {
	API_QUERY_LIMITS,
	ApiQuery,
	ApiQueryError,
	DynamicQueryFieldRef,
	FieldSelection,
	FilterNode,
	FilterOperator,
	SortKey
} from './query-ast';
import type { CursorPayload } from './cursor';
import type { ApiQuerySchema } from './query-schema';
import { toSkip } from './query-parser';
import { DynamicQueryFieldResolver, DynamicQuerySort, dynamicQueryFieldResolver } from './dynamic-query-fields';

/**
 * The one place a query becomes storage options.
 *
 * The parsers decide what a caller asked for; this module decides what that means to the engines.
 * Both ORMs are served from here, from the same filter tree, so a filter cannot mean one thing on
 * TypeORM and another on MikroORM — which is exactly the defect the platform carries today, where
 * the same `skip` is a page number on one branch and an offset on the other.
 *
 * Three decisions are load-bearing:
 *
 * 1. **The offset is computed here.** `page[number]` becomes `skip = (number − 1) × limit` before
 *    either engine sees it, so the historical `take × (skip − 1)` arithmetic in the list service is
 *    no longer where the semantics live, and a route that adopted the protocol cannot inherit the
 *    divergence.
 * 2. **A null test is never a bare `null`.** `isNull` becomes the engine's own null operator in both
 *    directions, because a bare `null` in a where clause was dropped by one driver version and read
 *    as `IS NULL` by the next — the ambiguity the platform closed deliberately.
 * 3. **A group is distributed for TypeORM and kept as a group for MikroORM.** TypeORM reads a
 *    disjunction as a list of conjunctions and has no cross-column boolean tree, so the filter is
 *    normalised into that shape; MikroORM understands the tree, so it is handed the tree. The
 *    distribution is bounded, so many groups cannot turn one query into a large one.
 */

/** The storage options a list read needs, in the shape the TypeORM branch consumes. */
export interface ApiFindOptions {
	/** The compiled filter, ready for `find` / `findAndCount`. */
	where?: Record<string, unknown> | Array<Record<string, unknown>>;
	/** The ordering, in the effective sort's key order. */
	order: Record<string, unknown>;
	/** The sparse fieldset, when the caller asked for one. */
	select?: Record<string, unknown>;
	/** The relations to load, as the nested object the engine expects. */
	relations: Record<string, unknown>;
	/** The rows to skip: `(number − 1) × limit`, or zero for a cursor page. */
	skip: number;
	/** The page size. */
	take: number;
	/** Whether soft-deleted rows are included. */
	withDeleted: boolean;
}

/**
 * The same read, in the shape the MikroORM branch consumes.
 *
 * `withDeleted` is carried as a flag rather than translated: soft deletes are expressed by this
 * platform's own filter on that engine, and inventing a find-option key for it here would guess at
 * something the repository pair already decides.
 */
export interface ApiMikroOrmFindOptions {
	where?: Record<string, unknown>;
	orderBy: Record<string, unknown>;
	populate: string[];
	fields?: string[];
	offset: number;
	limit: number;
	withDeleted: boolean;
}

/** The value a containment test takes: a JSON document or an array, never a scalar. */
type ContainmentOperand = readonly unknown[] | Record<string | number | symbol, unknown>;

/**
 * Whether a filter value is the shape a containment test is defined over.
 *
 * A `Date` is excluded on purpose: it is an object to `typeof`, but it is not a JSON document, and
 * passing one on would reach the engine as something its containment operator cannot take.
 */
function isContainmentOperand(value: unknown): value is ContainmentOperand {
	if (Array.isArray(value)) {
		return true;
	}
	return !!value && typeof value === 'object' && !(value instanceof Date);
}

/**
 * The error a containment filter whose operand is not a document is refused with.
 *
 * Both engines read this filter through {@link isContainmentOperand}, so the refusal is written once
 * and the two translations cannot answer the same filter differently.
 */
function invalidContainmentOperand(value: unknown): ApiQueryError {
	return new ApiQueryError(
		'VALIDATION_FAILED',
		`The "contains" filter takes a JSON document or an array, not a ${value === null ? 'null' : typeof value}.`,
		{ operator: 'contains' }
	);
}

/** One condition, translated for TypeORM. */
function typeOrmCondition(op: FilterOperator, value: unknown, negate: boolean): unknown {
	switch (op) {
		case 'eq':
			return negate ? Not(Equal(value)) : Equal(value);
		case 'ne':
			return negate ? Equal(value) : Not(Equal(value));
		case 'in':
			return negate ? Not(In(value as unknown[])) : In(value as unknown[]);
		case 'nin':
			return negate ? In(value as unknown[]) : Not(In(value as unknown[]));
		case 'isNull': {
			// Written as its own operator in both directions: "not null" is not the negation of a
			// comparison, it is a null test with the opposite answer, and the two differ for NULL rows.
			const wantsNull = (value === true) !== negate;
			return wantsNull ? IsNull() : Not(IsNull());
		}
		case 'like':
			return negate ? Not(Like(String(value))) : Like(String(value));
		case 'ilike':
			return negate ? Not(ILike(String(value))) : ILike(String(value));
		case 'gt':
			return negate ? Not(MoreThan(value)) : MoreThan(value);
		case 'gte':
			return negate ? Not(MoreThanOrEqual(value)) : MoreThanOrEqual(value);
		case 'lt':
			return negate ? Not(LessThan(value)) : LessThan(value);
		case 'lte':
			return negate ? Not(LessThanOrEqual(value)) : LessThanOrEqual(value);
		case 'between': {
			const bounds = value as readonly [unknown, unknown];
			return negate ? Not(Between(bounds[0], bounds[1])) : Between(bounds[0], bounds[1]);
		}
		case 'contains': {
			// Containment is defined over a document, not over a scalar: both engines translate it to
			// their storage's containment operator, which takes a JSON value or an array. A scalar
			// operand therefore has no translation, and is refused here with the protocol's own error
			// rather than handed to the engine to fail on.
			if (!isContainmentOperand(value)) {
				throw invalidContainmentOperand(value);
			}
			return negate ? Not(JsonContains(value)) : JsonContains(value);
		}
		default:
			throw new ApiQueryError('QUERY_UNSUPPORTED_OPERATOR', `The operator "${String(op)}" has no translation.`, {
				operator: String(op)
			});
	}
}

/**
 * The refusal for a path segment that names the prototype chain rather than a field.
 *
 * `__proto__` is the one key an assignment cannot create: writing it replaces an object's prototype,
 * and reading it returns `Object.prototype`, so the next write — or the `Object.assign` that merges two
 * conditions on one relation — would land on every object in the process. No field is called that, so
 * the path is refused outright rather than skipped: dropping a filter condition would widen the result.
 */
function prototypePathRefused(path: readonly string[]): ApiQueryError {
	return new ApiQueryError('VALIDATION_FAILED', `"${path.join('.')}" is not a field path.`, {
		path: path.join('.')
	});
}

/** A condition node of the filter tree. */
type FilterCondition = Extract<FilterNode, { kind: 'condition' }>;

/**
 * The parts of the TypeORM fragments dynamic-field resolvers wrote: their operators (plain values included, as the
 * `Equal` operators they mean), their relation objects and their lists.
 *
 * A resolver keys its conditions on paths of its choosing (a semi-join keys them on the record's id), so two of them,
 * or one of them and a declared field's condition, can meet on one path of one conjunction. Such a meeting keeps both
 * conditions: operators and plain values are combined with `And`, relation objects are merged key by key into a new
 * object, so the alternatives that share either one keep their own. Conditions of declared fields alone keep the merge
 * they always had.
 */
const dynamicParts = new WeakSet<object>();

/** The kinds of plain value a where clause compares a column with, which `Equal` carries as they are. */
const COMPARABLE_KINDS = new Set(['string', 'number', 'boolean', 'bigint']);

/** Whether a value is a relation object of a where clause: a plain object, not an operator, a list or a date. */
function isRelationObject(value: unknown): value is Record<string, unknown> {
	if (!value || typeof value !== 'object') {
		return false;
	}
	if (InstanceChecker.isFindOperator(value)) {
		return false;
	}
	if (Array.isArray(value)) {
		return false;
	}
	return !(value instanceof Date);
}

/** Whether a value is a plain value a column is compared with, which `Equal` carries as it is. */
function isComparableValue(value: unknown): boolean {
	return COMPARABLE_KINDS.has(typeof value) || value instanceof Date;
}

/**
 * One value of a resolver's TypeORM fragment as a dynamic part.
 *
 * A plain value becomes the `Equal` operator it means, so it can be noted as dynamic like an operator: a string or a
 * number cannot be noted, and would otherwise be replaced by the next condition on its column. A relation object is
 * copied with its values converted the same way. A list is noted as it is, so a condition meeting it is refused.
 */
function toDynamicPart(value: unknown, path: readonly string[]): unknown {
	if (InstanceChecker.isFindOperator(value)) {
		dynamicParts.add(value);
		return value;
	}
	if (isRelationObject(value)) {
		return toDynamicFragment(value, path);
	}
	if (isComparableValue(value)) {
		const equal = Equal(value);
		dynamicParts.add(equal);
		return equal;
	}
	if (Array.isArray(value)) {
		dynamicParts.add(value);
	}
	return value;
}

/** A resolver's TypeORM fragment, or a relation object of it, as a new object of dynamic parts. */
function toDynamicFragment(fragment: Record<string, unknown>, path: readonly string[]): Record<string, unknown> {
	const parts: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(fragment)) {
		const keyPath = [...path, key];
		if (key === '__proto__') {
			throw prototypePathRefused(keyPath);
		}
		parts[key] = toDynamicPart(value, keyPath);
	}
	dynamicParts.add(parts);
	return parts;
}

/** Whether a dynamic-field resolver wrote a value. */
function isDynamicPart(value: unknown): boolean {
	if (!value || typeof value !== 'object') {
		return false;
	}
	return dynamicParts.has(value);
}

/** Whether a value lands on a key that already holds a condition, and a resolver wrote either of the two. */
function isDynamicCollision(node: Record<string, unknown>, key: string, value: unknown): boolean {
	if (!Object.prototype.hasOwnProperty.call(node, key)) {
		return false;
	}
	return isDynamicPart(node[key]) || isDynamicPart(value);
}

/**
 * The error two conditions on one path are refused with when they cannot both be kept: a list, or a relation object
 * against an operator. Keeping one of them would widen the result, and the shape is the resolver's, not the caller's.
 */
function conflictingConditions(path: readonly string[]): Error {
	return new Error(
		`Two conditions on "${path.join('.')}" cannot be combined: a dynamic-field resolver wrote a shape that cannot be kept beside the other condition.`
	);
}

/** A condition as an operator: an operator as it is, a plain value as equality with it. */
function asOperator(value: unknown, path: readonly string[]): FindOperator<unknown> {
	if (InstanceChecker.isFindOperator(value)) {
		return value;
	}
	if (!isComparableValue(value)) {
		throw conflictingConditions(path);
	}
	return Equal(value);
}

/**
 * Two conditions that meet on one path, merged so that both hold.
 *
 * @throws Error when one of them is a list or another shape neither `And` nor a relation merge can keep.
 */
function mergeDynamicParts(existing: unknown, incoming: unknown, path: readonly string[]): unknown {
	if (isRelationObject(existing) && isRelationObject(incoming)) {
		return mergeDynamicRelations(existing, incoming, path);
	}
	const left = asOperator(existing, path);
	const right = asOperator(incoming, path);
	const combined = And(left, right);
	dynamicParts.add(combined);
	return combined;
}

/** Two relation objects merged key by key into a new one, leaving both as they were. */
function mergeDynamicRelations(
	existing: Record<string, unknown>,
	incoming: Record<string, unknown>,
	path: readonly string[]
): Record<string, unknown> {
	const merged: Record<string, unknown> = { ...existing };
	for (const [key, value] of Object.entries(incoming)) {
		const keyPath = [...path, key];
		if (key === '__proto__') {
			throw prototypePathRefused(keyPath);
		}
		if (Object.prototype.hasOwnProperty.call(merged, key)) {
			merged[key] = mergeDynamicParts(merged[key], value, keyPath);
			continue;
		}
		merged[key] = value;
	}
	dynamicParts.add(merged);
	return merged;
}

/**
 * The resolver of a dynamic field, for the translation of a filter condition or a sort key the parser marked as one.
 *
 * @param field The dynamic field.
 * @param refusal The code a filter (`QUERY_UNKNOWN_FILTER_FIELD`) or a sort (`QUERY_SORT_NOT_ALLOWED`) is refused with.
 * @throws ApiQueryError With `refusal` when the prefix has been unbound since the query was parsed: the field then
 *   means nothing, and translating it as a declared path would query a column that does not exist.
 */
function resolverOf(
	field: DynamicQueryFieldRef,
	refusal: 'QUERY_UNKNOWN_FILTER_FIELD' | 'QUERY_SORT_NOT_ALLOWED'
): DynamicQueryFieldResolver {
	const resolver = dynamicQueryFieldResolver(field.prefix);
	if (!resolver) {
		const path = `${field.prefix}.${field.key}`;
		throw new ApiQueryError(refusal, `"${path}" is not a field of "${field.resource}".`, { field: path });
	}
	return resolver;
}

/**
 * Assigns a value at a dotted path, creating the intermediate objects.
 *
 * @throws ApiQueryError `VALIDATION_FAILED` when a segment is `__proto__`; see {@link prototypePathRefused}.
 */
function setPath(target: Record<string, unknown>, path: readonly string[], value: unknown): Record<string, unknown> {
	let node = target;
	for (let index = 0; index < path.length - 1; index += 1) {
		const segment = path[index];
		if (segment === '__proto__') {
			throw prototypePathRefused(path);
		}
		const next = node[segment];
		if (!next || typeof next !== 'object') {
			node[segment] = {};
		}
		node = node[segment] as Record<string, unknown>;
	}
	const last = path[path.length - 1];
	if (last === '__proto__') {
		throw prototypePathRefused(path);
	}
	if (isDynamicCollision(node, last, value)) {
		node[last] = mergeDynamicParts(node[last], value, path);
		return target;
	}
	const existing = node[last];
	// Two conditions on the same relation share one relation object; two conditions on the same field
	// cannot, and silently keeping one of them would drop half the filter.
	if (existing && typeof existing === 'object' && !Array.isArray(existing)) {
		Object.assign(existing as Record<string, unknown>, value as Record<string, unknown>);
		return target;
	}
	node[last] = value;
	return target;
}

/** Merges the right conjunction into the left one. */
function mergeConjunctions(left: Record<string, unknown>, right: Record<string, unknown>): Record<string, unknown> {
	const merged: Record<string, unknown> = { ...left };
	for (const [key, value] of Object.entries(right)) {
		setPath(merged, [key], value);
	}
	return merged;
}

/** The error a filter that distributes too far is refused with. */
function disjunctionLimitExceeded(): ApiQueryError {
	return new ApiQueryError(
		'QUERY_NESTING_LIMIT_EXCEEDED',
		`The filter expands to more than ${API_QUERY_LIMITS.filterDisjunctions} conjunctions.`,
		{ limit: API_QUERY_LIMITS.filterDisjunctions }
	);
}

/**
 * One condition as a TypeORM where clause: a declared field's operator at its path, or the fragment a dynamic field's
 * resolver writes.
 */
function typeOrmConditionClause(node: FilterCondition, negate: boolean): Record<string, unknown> {
	if (!node.dynamic) {
		return setPath({}, node.path, typeOrmCondition(node.op, node.value, negate));
	}
	const resolver = resolverOf(node.dynamic, 'QUERY_UNKNOWN_FILTER_FIELD');
	const fragment = resolver.toTypeOrmWhere({ field: node.dynamic, op: node.op, value: node.value, negate });
	return toDynamicFragment(fragment, []);
}

/**
 * Distributes a filter into the list-of-conjunctions shape TypeORM reads as a disjunction.
 *
 * @param node The filter node.
 * @param negate Whether this node is reached under an odd number of negations.
 * @returns One entry per conjunction; a single entry for a filter without disjunctions.
 * @throws ApiQueryError `QUERY_NESTING_LIMIT_EXCEEDED` when distribution exceeds its bound.
 */
function toTypeOrmAlternatives(node: FilterNode, negate: boolean): Array<Record<string, unknown>> {
	if (node.kind === 'condition') {
		return [typeOrmConditionClause(node, negate)];
	}

	// De Morgan: negating a group flips the connective and negates each member. This is the only
	// place a negation is interpreted, so a caller cannot smuggle in a reading the grammar lacks.
	const flipped = negate !== (node.negated === true);
	const connective = flipped ? (node.kind === 'and' ? 'or' : 'and') : node.kind;
	const childNegate = flipped;

	if (connective === 'or') {
		const alternatives: Array<Record<string, unknown>> = [];
		for (const child of node.children) {
			const childAlternatives = toTypeOrmAlternatives(child, childNegate);
			if (alternatives.length + childAlternatives.length > API_QUERY_LIMITS.filterDisjunctions) {
				throw disjunctionLimitExceeded();
			}
			alternatives.push(...childAlternatives);
		}
		return alternatives;
	}

	let alternatives: Array<Record<string, unknown>> = [{}];
	for (const child of node.children) {
		const childAlternatives = toTypeOrmAlternatives(child, childNegate);
		if (alternatives.length * childAlternatives.length > API_QUERY_LIMITS.filterDisjunctions) {
			throw disjunctionLimitExceeded();
		}
		const distributed: Array<Record<string, unknown>> = [];
		for (const left of alternatives) {
			for (const right of childAlternatives) {
				distributed.push(mergeConjunctions(left, right));
			}
		}
		alternatives = distributed;
	}
	return alternatives;
}

/**
 * Compiles a filter into the where clause TypeORM reads.
 *
 * @param filter The filter tree, or `undefined` when the caller filtered on nothing.
 * @returns A single object for a filter without disjunctions, a list of conjunctions otherwise, or
 *   `undefined` when there is no filter to apply.
 */
export function toWhereClause(
	filter?: FilterNode
): Record<string, unknown> | Array<Record<string, unknown>> | undefined {
	if (!filter) {
		return undefined;
	}
	const alternatives = toTypeOrmAlternatives(filter, false);
	// An empty conjunction means "no condition", which is what a group with nothing in it means.
	const meaningful = alternatives.filter((alternative) => Object.keys(alternative).length > 0);
	if (meaningful.length === 0) {
		return undefined;
	}
	return meaningful.length === 1 ? meaningful[0] : meaningful;
}

/**
 * The MikroORM spelling of the operators the engine has.
 *
 * `between` and `isNull` are absent because that engine has no such operator: they are expressed as
 * a two-sided range and as equality with null, which {@link mikroOrmCondition} writes out.
 */
const MIKRO_ORM_OPERATOR: Partial<Record<FilterOperator, string>> = {
	eq: '$eq',
	ne: '$ne',
	in: '$in',
	nin: '$nin',
	like: '$like',
	ilike: '$ilike',
	gt: '$gt',
	gte: '$gte',
	lt: '$lt',
	lte: '$lte',
	contains: '$contains'
};

/** One condition, translated for MikroORM. */
function mikroOrmCondition(op: FilterOperator, value: unknown, negate: boolean): Record<string, unknown> {
	if (op === 'isNull') {
		// The engine spells a null test as equality with null, in both directions — which is why it is
		// written out rather than left to the generic mapping.
		return (value === true) !== negate ? { $eq: null } : { $ne: null };
	}
	if (op === 'between') {
		const bounds = value as readonly [unknown, unknown];
		const range = { $gte: bounds[0], $lte: bounds[1] };
		return negate ? { $not: range } : range;
	}
	if (op === 'eq' || op === 'ne' || op === 'in' || op === 'nin') {
		const flipped = negate ? (op === 'eq' ? 'ne' : op === 'ne' ? 'eq' : op === 'in' ? 'nin' : 'in') : op;
		return { [MIKRO_ORM_OPERATOR[flipped] as string]: value };
	}
	if (op === 'contains') {
		// The operand rule of the TypeORM branch, applied here too: this engine spells containment as
		// an array operator just as that one does, and one filter may not be refused by one branch and
		// accepted by the other.
		if (!isContainmentOperand(value)) {
			throw invalidContainmentOperand(value);
		}
		const containment = { [MIKRO_ORM_OPERATOR.contains as string]: value };
		return negate ? { $not: containment } : containment;
	}
	const mapped = { [MIKRO_ORM_OPERATOR[op] as string]: value };
	return negate ? { $not: mapped } : mapped;
}

/**
 * One condition as a MikroORM where clause: a declared field's operator at its path, or the fragment a dynamic field's
 * resolver writes.
 */
function mikroOrmConditionClause(node: FilterCondition, negate: boolean): Record<string, unknown> {
	if (!node.dynamic) {
		return setPath({}, node.path, mikroOrmCondition(node.op, node.value, negate));
	}
	const resolver = resolverOf(node.dynamic, 'QUERY_UNKNOWN_FILTER_FIELD');
	return resolver.toMikroOrmWhere({ field: node.dynamic, op: node.op, value: node.value, negate });
}

/**
 * Compiles a filter into the where clause MikroORM reads.
 *
 * The tree is passed through rather than distributed: that engine understands `$and` and `$or`
 * across columns, so there is no reason to expand a query into a shape with more parts than the
 * caller wrote.
 *
 * @param filter The filter tree, or `undefined` when the caller filtered on nothing.
 * @returns The where clause, or `undefined` when there is no filter to apply.
 */
export function toMikroOrmWhere(filter?: FilterNode): Record<string, unknown> | undefined {
	if (!filter) {
		return undefined;
	}
	const build = (node: FilterNode, negate: boolean): Record<string, unknown> | undefined => {
		if (node.kind === 'condition') {
			return mikroOrmConditionClause(node, negate);
		}
		const flipped = negate !== (node.negated === true);
		const sameKind = node.kind === 'and';
		const connective = flipped === sameKind ? '$or' : '$and';
		const children = node.children
			.map((child) => build(child, flipped))
			.filter((child): child is Record<string, unknown> => !!child && Object.keys(child).length > 0);
		if (children.length === 0) {
			return undefined;
		}
		if (children.length === 1) {
			return children[0];
		}
		return { [connective]: children };
	};

	const where = build(filter, false);
	return where && Object.keys(where).length > 0 ? where : undefined;
}

/** Builds the nested relation object the engines expect from a list of dotted paths. */
function toRelationsObject(paths: readonly string[]): Record<string, unknown> {
	const relations: Record<string, unknown> = {};
	for (const path of paths) {
		setPath(relations, path.split('.').filter((segment) => segment.length > 0), true);
	}
	return relations;
}

/** Builds the nested select object from a sparse fieldset. */
function toSelectObject(selection?: FieldSelection): Record<string, unknown> | undefined {
	if (!selection || selection.paths.length === 0) {
		return undefined;
	}
	const select: Record<string, unknown> = {};
	for (const path of selection.paths) {
		setPath(select, path.split('.').filter((segment) => segment.length > 0), true);
	}
	return select;
}

/** How one engine spells a dynamic field's sort key: the fragment its resolver writes for that engine. */
type DynamicOrderSpelling = (resolver: DynamicQueryFieldResolver, sort: DynamicQuerySort) => Record<string, unknown>;

const TYPEORM_DYNAMIC_ORDER: DynamicOrderSpelling = (resolver, sort) => resolver.toTypeOrmOrder(sort);

const MIKRO_ORM_DYNAMIC_ORDER: DynamicOrderSpelling = (resolver, sort) => resolver.toMikroOrmOrder(sort);

/** Adds a dynamic field's sort key to the ordering, after the keys before it. */
function addDynamicOrder(order: Record<string, unknown>, sort: DynamicQuerySort, spelling: DynamicOrderSpelling): void {
	const resolver = resolverOf(sort.field, 'QUERY_SORT_NOT_ALLOWED');
	const fragment = spelling(resolver, sort);
	for (const [path, direction] of Object.entries(fragment)) {
		setPath(order, [path], direction);
	}
}

/** Builds the ordering object, nesting a relation path the way the engines expect it. */
function toOrderObject(sort: readonly SortKey[], spelling: DynamicOrderSpelling): Record<string, unknown> {
	const order: Record<string, unknown> = {};
	for (const key of sort) {
		if (key.dynamic) {
			addDynamicOrder(order, { field: key.dynamic, direction: key.direction }, spelling);
			continue;
		}
		setPath(order, key.field.split('.').filter((segment) => segment.length > 0), key.direction);
	}
	return order;
}

/**
 * Compiles a normalised query into the options a TypeORM read takes.
 *
 * @param query The query, as the protocol pipeline produced it.
 * @param schema The resource's declaration, when the caller has it. Both builders accept it so a
 *   call site can switch between them without changing its arguments.
 * @returns The options.
 */
export function toFindManyOptions(query: ApiQuery, schema?: ApiQuerySchema): ApiFindOptions {
	void schema;
	return {
		where: toWhereClause(query.filter),
		order: toOrderObject(query.sort, TYPEORM_DYNAMIC_ORDER),
		select: toSelectObject(query.fields),
		relations: toRelationsObject(query.expand),
		skip: toSkip(query),
		take: query.page.limit,
		withDeleted: query.withDeleted
	};
}

/**
 * Compiles a normalised query into the options a MikroORM read takes.
 *
 * @param query The query, as the protocol pipeline produced it.
 * @param schema The resource's declaration, when the caller has it.
 * @returns The options.
 */
export function toMikroOrmFindOptions(query: ApiQuery, schema?: ApiQuerySchema): ApiMikroOrmFindOptions {
	void schema;
	return {
		where: toMikroOrmWhere(query.filter),
		orderBy: toOrderObject(query.sort, MIKRO_ORM_DYNAMIC_ORDER),
		populate: [...query.expand],
		fields: query.fields ? [...query.fields.paths] : undefined,
		offset: toSkip(query),
		limit: query.page.limit,
		withDeleted: query.withDeleted
	};
}

/** The comparison that reads past a sort value: below it for a descending key, above it otherwise. */
function operatorBeyond(key: SortKey): FilterOperator {
	if (key.direction === 'DESC') {
		return 'lt';
	}
	return 'gt';
}

/** A condition on a sort key's value; a dynamic field's key gives a condition its resolver translates. */
function sortValueCondition(key: SortKey, op: FilterOperator, value: unknown): FilterNode {
	if (!key.dynamic) {
		return { kind: 'condition', path: [key.field], op, value };
	}
	return { kind: 'condition', path: [key.dynamic.prefix, key.dynamic.key], op, value, dynamic: key.dynamic };
}

/**
 * Turns a cursor into the condition that resumes after it.
 *
 * A cursor points at a row by its sort value and its id, and resuming means "everything after that
 * pair in this order". The comparison is written as the tuple it is — the leading key greater, or
 * the leading key equal and the id greater — because comparing the sort value alone would skip or
 * repeat every row that shares it. That is also why a resource whose default sort can be duplicated
 * needs its id in the last key.
 *
 * A backward page is the same condition read under the reversed sort, which is why the direction
 * argument is the cursor's own: the caller reverses the ordering, not this condition.
 *
 * @param payload The decoded cursor.
 * @param sort The effective sort the cursor was minted under.
 * @returns A filter node to be AND-ed with the caller's own filter.
 * @throws ApiQueryError `QUERY_CURSOR_INVALID` when the sort cannot resume a cursor.
 */
export function cursorToFilterNode(payload: CursorPayload, sort: readonly SortKey[]): FilterNode {
	if (!sort || sort.length === 0) {
		throw new ApiQueryError('QUERY_CURSOR_INVALID', 'A cursor cannot resume a query with no sort order.');
	}

	const leading = sort[0];
	const beyond = sortValueCondition(leading, operatorBeyond(leading), payload.sortValue);
	const sameValue = sortValueCondition(leading, 'eq', payload.sortValue);
	const beyondId: FilterNode = { kind: 'condition', path: ['id'], op: 'gt', value: payload.id };

	return { kind: 'or', children: [beyond, { kind: 'and', children: [sameValue, beyondId] }] };
}

/**
 * The protocol pipeline, re-exported here because this is where a caller looks for the way a query
 * becomes storage work.
 *
 * The implementation lives in the pipeline module, which imports no storage library, so the whole
 * grammar stays runnable and testable without a database driver present.
 */
export { pageNumberFromOffset, parsePage, toApiQuery } from './query-parser';
export type { ApiQueryParams } from './query-parser';

import type { DynamicQueryFieldRef, FilterOperator } from './query-ast';
import type { ApiQueryFieldKind, ApiQuerySchema } from './query-schema';

/**
 * Fields a resource does not declare, answered when a query is read.
 *
 * A resource's query schema lists its own fields. Some fields exist per tenant instead, so no schema can list them: a
 * custom field is `cf.<key>`. A package binds a resolver to such a prefix, and the filter parser, the sort parser and
 * the query translator hand it every `<prefix>.<key>` path the schema does not declare, for both engines. That covers
 * every query read through the protocol pipeline (`toApiQuery`); a GraphQL connection built over the rows a service
 * returned (`buildConnection`) keeps its own declared lists. With no resolver bound, such a path is read as it always
 * was: refused as unknown by a resource that lists its fields, passed through by one that does not.
 */

/** What a resolver answers about one of its fields on one resource. */
export interface DynamicQueryField {
	/** The value kind, which decides the operators a filter on the field accepts. */
	readonly kind: ApiQueryFieldKind;
	readonly filterable: boolean;
	readonly sortable: boolean;
}

/** One filter condition on a dynamic field, as the translator hands it to the field's resolver. */
export interface DynamicQueryCondition {
	readonly field: DynamicQueryFieldRef;
	readonly op: FilterOperator;
	/** The value, already coerced to the field's kind. */
	readonly value: unknown;
	/** Whether the condition is reached under an odd number of negations. */
	readonly negate: boolean;
}

/** One sort key on a dynamic field, as the translator hands it to the field's resolver. */
export interface DynamicQuerySort {
	readonly field: DynamicQueryFieldRef;
	readonly direction: 'ASC' | 'DESC';
}

/** The package side of a prefix: which fields exist, and how each engine reads them. */
export interface DynamicQueryFieldResolver {
	/**
	 * The field of a resource by its key, or `undefined` when the resource has none by that key.
	 *
	 * Called while a query is parsed, synchronously. A resolver whose fields differ per tenant reads them from the
	 * request it serves. Only a key that passes {@link isDynamicQueryFieldKey} reaches it.
	 */
	resolve(resource: string, key: string): DynamicQueryField | undefined;
	/**
	 * One condition as a TypeORM where fragment, merged into the conjunction it belongs to. Two operators that
	 * fragments put on one column of one conjunction are combined with `And`, so a fragment may key its condition on
	 * the record's id.
	 */
	toTypeOrmWhere(condition: DynamicQueryCondition): Record<string, unknown>;
	/** One condition as a MikroORM where fragment. */
	toMikroOrmWhere(condition: DynamicQueryCondition): Record<string, unknown>;
	/** One sort key as a TypeORM order fragment, merged in the order of the sort keys. */
	toTypeOrmOrder(sort: DynamicQuerySort): Record<string, unknown>;
	/** One sort key as a MikroORM order fragment, merged in the order of the sort keys. */
	toMikroOrmOrder(sort: DynamicQuerySort): Record<string, unknown>;
}

/** A path a bound resolver answers: the field it names, and what the resolver says about it. */
export interface ResolvedDynamicQueryField {
	readonly ref: DynamicQueryFieldRef;
	readonly field: DynamicQueryField;
}

/** A prefix is one lower-camel word: `cf`. */
const PREFIX_PATTERN = /^[a-z][a-zA-Z0-9]*$/;

/** A key is one word of letters, digits and underscores, so it can never name a second path segment. */
const KEY_PATTERN = /^[A-Za-z][A-Za-z0-9_]*$/;

/** The width of the key columns dynamic fields are stored under. */
const KEY_MAX_LENGTH = 64;

/** One registration of a resolver: what its release closure removes, and nothing registered after it. */
interface DynamicQueryFieldBinding {
	readonly resolver: DynamicQueryFieldResolver;
}

/** The binding of each prefix. */
const bindings = new Map<string, DynamicQueryFieldBinding>();

/**
 * Binds a resolver to a prefix.
 *
 * @param prefix The first path segment of the fields, `cf` for `cf.<key>`.
 * @param resolver The package side of the prefix.
 * @returns A function that unbinds it again.
 * @throws Error when the prefix is malformed or already bound: two resolvers for one prefix would give two answers
 *   to what `cf.renewal` means, so the second one fails at boot instead of replacing the first.
 */
export function registerDynamicQueryFields(prefix: string, resolver: DynamicQueryFieldResolver): () => void {
	if (!PREFIX_PATTERN.test(prefix)) {
		throw new Error(`"${prefix}" is not a dynamic query field prefix: it is one lower-camel word.`);
	}
	if (bindings.has(prefix)) {
		throw new Error(`Dynamic query fields "${prefix}." are registered twice`);
	}
	const binding: DynamicQueryFieldBinding = { resolver };
	bindings.set(prefix, binding);
	return () => releaseBinding(prefix, binding);
}

/** Unbinds one registration, unless the prefix has been registered again since, even with the same resolver. */
function releaseBinding(prefix: string, binding: DynamicQueryFieldBinding): void {
	if (bindings.get(prefix) === binding) {
		bindings.delete(prefix);
	}
}

/**
 * The resolver bound to a prefix.
 *
 * @param prefix The prefix.
 * @returns The resolver, or `undefined` when none is bound.
 */
export function dynamicQueryFieldResolver(prefix: string): DynamicQueryFieldResolver | undefined {
	return bindings.get(prefix)?.resolver;
}

/**
 * Whether a key can name a dynamic field: a letter, then letters, digits and underscores, at most 64 characters.
 *
 * A path whose key fails this rule is refused as unknown without asking the resolver, so a package checks the keys it
 * gives its fields with this same rule, when they are defined.
 *
 * @param key The key, without its prefix.
 */
export function isDynamicQueryFieldKey(key: string): boolean {
	if (key.length > KEY_MAX_LENGTH) {
		return false;
	}
	return KEY_PATTERN.test(key);
}

/**
 * The dynamic field a path names on a resource, when a bound resolver answers it.
 *
 * @param path The dotted path a caller wrote: `cf.renewal`.
 * @param schema The resource's declaration. Without one there is no resource to ask about, so nothing is dynamic.
 * @returns The field, or `undefined` when no bound resolver answers the path.
 */
export function findDynamicQueryField(path: string, schema?: ApiQuerySchema): ResolvedDynamicQueryField | undefined {
	if (!schema) {
		return undefined;
	}
	const separator = path.indexOf('.');
	if (separator < 0) {
		return undefined;
	}
	const prefix = path.slice(0, separator);
	const key = path.slice(separator + 1);
	const resolver = dynamicQueryFieldResolver(prefix);
	if (!resolver) {
		return undefined;
	}
	if (!isDynamicQueryFieldKey(key)) {
		return undefined;
	}
	const field = resolver.resolve(schema.resource, key);
	if (!field) {
		return undefined;
	}
	return { ref: { prefix, key, resource: schema.resource }, field };
}

/** The dynamic field a path names, when its resolver allows the given use of it. */
function findDynamicFieldAllowing(
	use: 'filterable' | 'sortable',
	path: string,
	schema?: ApiQuerySchema
): ResolvedDynamicQueryField | undefined {
	const found = findDynamicQueryField(path, schema);
	if (!found) {
		return undefined;
	}
	if (!found.field[use]) {
		return undefined;
	}
	return found;
}

/**
 * The dynamic field a filter path names, when its resolver lets it be filtered on.
 *
 * @param path The dotted path.
 * @param schema The resource's declaration.
 */
export function findDynamicFilterField(path: string, schema?: ApiQuerySchema): ResolvedDynamicQueryField | undefined {
	return findDynamicFieldAllowing('filterable', path, schema);
}

/**
 * The dynamic field a sort key names, when its resolver lets it be sorted by.
 *
 * @param path The dotted field.
 * @param schema The resource's declaration.
 */
export function findDynamicSortField(path: string, schema?: ApiQuerySchema): ResolvedDynamicQueryField | undefined {
	return findDynamicFieldAllowing('sortable', path, schema);
}

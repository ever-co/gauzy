import { Utils, wrap } from '@mikro-orm/core';
import { TransformationType } from 'class-transformer';
import { FieldAccessMode, IFieldAccessDecision } from '@gauzy/contracts';
import { decisionAbout, FieldAccessDecisions, isReadable } from './field-access-policy';
import { maskFieldValue } from './field-mask';
import {
	collectVisibleWithFields,
	DEFAULT_PROJECTION_DEPTH,
	dropProperty,
	IProjectionWalkOptions,
	projectEntity,
	VisibilityPredicate
} from './visibility-metadata';

/**
 * The part of the projection a field access policy adds: which records of a response it is asked about, and what the
 * response looks like once it has answered.
 *
 * `@VisibleWith` is applied to the response in place. What the policy withholds is applied to a **copy** of the records
 * it concerns, for one reason: a mask is a new value on the record. The record may be an entity a unit of work still
 * manages, or one a service keeps in a cache, and a mask written on it would be stored in the first case and shown to
 * the next viewer in the second.
 *
 * A MikroORM entity cannot be copied and still serialize the same: which of its relations are served, and where a
 * circle of them ends, is part of what the entity manager knows about it. So the plain object it serializes to stands
 * for it, while the policy is still handed the entity. What the class of an entity keeps out of every response with
 * `@Exclude` is taken off that plain object: it is applied to the instances of the class, and this one has none.
 */

/** What a response is walked with. */
export interface IResponseProjectionOptions extends IProjectionWalkOptions {
	/**
	 * What the route answers with, for the records at the root of the response that carry no class of their own: a row
	 * read by a query of its own, or an entity already turned into a plain object.
	 */
	readonly recordType?: string;
	/** The field paths the request asked for by name: one the viewer may not read is refused, not left out. */
	readonly requested?: readonly string[];
}

/** What a response is walked with, and the class of its records when they are projected as another than their own. */
interface IResponseWalkOptions extends IResponseProjectionOptions {
	readonly entityType?: unknown;
}

/** One record of a response the policy is asked about. */
export interface IResponseRecord {
	/** The record as it was loaded, for the policy. */
	readonly record: object;
	/** The object of the response that carries it: the record itself, or what a MikroORM entity serializes to. */
	readonly node: object;
	readonly recordType: string;
	/** The fields the record carries, without the ones a permission already hides. */
	readonly fields: readonly string[];
	/** Whether it is one of the records the route answers with, rather than a relation of one. */
	readonly isRoot: boolean;
}

/** The place one object of a response holds another. */
interface IResponseLink {
	readonly parent: object;
	readonly key: string;
	readonly child: object;
}

/** The records of a response and how its objects hold one another. */
export interface IResponseRecords {
	/** The outermost object of the response; absent when the response is not an object. */
	readonly root?: object;
	readonly records: readonly IResponseRecord[];
	readonly links: readonly IResponseLink[];
}

/** The fields the policy withholds from one record: hidden or masked. */
export type WithheldFields = ReadonlyMap<string, IFieldAccessDecision>;

/** The names of the computed properties a class declares, by class: reading them walks the prototypes. */
const computedFieldsByPrototype = new WeakMap<object, readonly string[]>();

/**
 * The name of a record's class, or `undefined` for a plain object, which has none.
 *
 * @param record The record.
 */
export function classNameOf(record: object): string | undefined {
	return nameOfClass(classOf(record));
}

/** A record's class, read from its prototype: a plain object may carry a property named `constructor`. */
function classOf(record: object): unknown {
	return Object.getPrototypeOf(record)?.constructor;
}

function nameOfClass(type: unknown): string | undefined {
	return type === Object ? undefined : (type as { name?: string } | undefined)?.name || undefined;
}

/**
 * Finds the records of a response: one record, a list, or a pagination envelope around either, with the relations that
 * were loaded, as deep as the projection goes.
 *
 * @param value The value a handler returned.
 * @param canSee The caller's permission predicate.
 * @param options Walk options.
 * @returns The records with the fields no permission hides, and the links between the objects of the response.
 */
export function responseRecordsOf(
	value: unknown,
	canSee: VisibilityPredicate,
	options: IResponseWalkOptions = {}
): IResponseRecords {
	const maxDepth = options.maxDepth ?? DEFAULT_PROJECTION_DEPTH;
	const roots = new Set<unknown>(rootsOf(value));
	const records: IResponseRecord[] = [];
	const links: IResponseLink[] = [];
	const depths = new Map<object, number>();
	const served = new Map<object, object>();
	// Level by level, so an object two others hold is reached at its shallowest and its own relations are not cut short.
	const queue: { node: object; record: object }[] = [];

	/** The object that stands for an entity in the response, one for each entity; any other object is its own. */
	const nodeFor = (item: object): object => {
		if (!Utils.isEntity(item)) {
			return item;
		}
		if (!served.has(item)) {
			served.set(item, serializedOf(item));
		}
		return served.get(item);
	};
	const reach = (node: object, record: object, depth: number): void => {
		if (depths.has(node)) {
			return;
		}
		depths.set(node, depth);
		const entries = entriesOf(node);
		if (!entries) {
			queue.push({ node, record });
			return;
		}
		// A list is not a record: its entries stand where the list stands.
		const loaded = entriesOf(record) ?? entries;
		entries.forEach((entry, index) => follow(node, String(index), entry, loaded[index], depth));
	};
	const follow = (parent: object, key: string, item: unknown, loaded: unknown, depth: number): void => {
		if (!isWalked(item)) {
			return;
		}
		const child = nodeFor(item);
		// Kept even when the child is too deep to be walked from here: it may be reached another way.
		links.push({ parent, key, child });
		if (depth <= maxDepth) {
			// What an entity serializes to holds plain objects, and the entity holds the records they came from.
			reach(child, isWalked(loaded) ? loaded : item, depth);
		}
	};

	const root = isWalked(value) ? nodeFor(value) : undefined;
	if (root) {
		reach(root, value as object, 0);
	}
	for (const { node, record } of queue) {
		const isRoot = roots.has(record);
		const type = (isRoot && options.entityType) || classOf(record);
		const gated = collectVisibleWithFields(type).filter((field) => !canSee(field.permission));
		if (node !== record) {
			// This object was made here, so nothing else projects it.
			projectEntity(node, gated, canSee);
		}
		const hidden = new Set(gated.map((field) => field.property));
		const own = Object.keys(node).filter((name) => !hidden.has(name));
		const computed = computedFieldsOf(node).filter((name) => !hidden.has(name));
		const recordType = nameOfClass(type) ?? (isRoot ? options.recordType : undefined);
		if (recordType) {
			records.push({ record, node, recordType, fields: [...new Set([...own, ...computed])], isRoot });
		}
		for (const field of own) {
			follow(node, field, valueOf(node, field), valueOf(record, field), depths.get(node) + 1);
		}
	}

	return { root, records, links };
}

/**
 * The fields of a record a policy's answer withholds.
 *
 * @param fields The fields it was asked about.
 * @param decisions What it answered.
 */
export function withheldFieldsOf(
	fields: readonly string[],
	decisions: FieldAccessDecisions | null | undefined
): WithheldFields {
	const withheld = new Map<string, IFieldAccessDecision>();
	for (const field of fields) {
		const decision = decisionAbout(decisions, field);
		if (!isReadable(decision)) {
			withheld.set(field, decision);
		}
	}
	return withheld;
}

/**
 * A response without what the policy withholds.
 *
 * @param value The response.
 * @param response What {@link responseRecordsOf} found in it.
 * @param withheld The fields withheld, by the object of the response that carries them.
 * @returns The response itself when nothing is withheld. Otherwise a response in which the records concerned, and
 * whatever holds them, are copies: a hidden field is absent and a masked one carries its mask.
 */
export function withholdFields<T>(
	value: T,
	{ root, links }: IResponseRecords,
	withheld: ReadonlyMap<object, WithheldFields>
): T {
	if (withheld.size === 0) {
		return value;
	}

	const copies = copiesOf([...withheld.keys()], links);
	for (const { parent, key, child } of links) {
		const holder = copies.get(parent);
		const copy = copies.get(child);
		if (holder && copy) {
			setValue(holder, key, copy);
		}
	}
	for (const [node, fields] of withheld) {
		withholdFromCopy(node, copies.get(node), fields);
	}

	return (copies.get(root) ?? value) as T;
}

/** A copy of each object given and of everything that holds it, directly or not. */
function copiesOf(changed: readonly object[], links: readonly IResponseLink[]): Map<object, object> {
	const holders = new Map<object, object[]>();
	for (const { parent, child } of links) {
		if (!holders.has(child)) {
			holders.set(child, []);
		}
		holders.get(child).push(parent);
	}
	const copies = new Map<object, object>();
	const pending = [...changed];
	for (const node of pending) {
		if (!copies.has(node)) {
			copies.set(node, copyOf(node));
			pending.push(...(holders.get(node) ?? []));
		}
	}
	return copies;
}

/** Hides and masks the withheld fields of a copy. What is masked is the original's: a copy may not compute it alike. */
function withholdFromCopy(node: object, copy: object, fields: WithheldFields): void {
	for (const [field, decision] of fields) {
		if (decision.mode === FieldAccessMode.MASKED) {
			setValue(copy, field, maskFieldValue(valueOf(node, field), decision.maskKeep));
		} else {
			dropProperty(copy, field);
		}
	}
}

/**
 * A copy of one object of a response, of the same class, so that what serializes the original serializes it too. Every
 * property of it can be set, whatever the original allows: a cached record may be frozen.
 */
function copyOf(node: object): object {
	const entries = entriesOf(node);
	if (entries) {
		return [...entries];
	}
	const copy = Object.create(Object.getPrototypeOf(node));
	for (const key of Reflect.ownKeys(node)) {
		Object.defineProperty(copy, key, {
			value: valueOf(node, key),
			enumerable: Object.prototype.propertyIsEnumerable.call(node, key),
			configurable: true,
			writable: true
		});
	}
	return copy;
}

function valueOf(node: object, key: string | symbol): unknown {
	return (node as Record<string | symbol, unknown>)[key];
}

/** Sets a value on a copy, which stays as enumerable as it was: a computed property is not. */
function setValue(copy: object, key: string, value: unknown): void {
	const enumerable = Object.getOwnPropertyDescriptor(copy, key)?.enumerable ?? false;
	Object.defineProperty(copy, key, { value, enumerable, configurable: true, writable: true });
}

/** What a MikroORM entity serializes to, without the fields `@Exclude` keeps out of a response, at any depth. */
function serializedOf(entity: object): object {
	const plain = wrap(entity).toJSON();
	dropExcluded(plain, entity);
	return plain;
}

/**
 * Takes the excluded fields off what an entity serialized to, and off the relations it holds.
 *
 * @param node The plain object, or a list of them.
 * @param loaded What it was made from. The value of a JSON column is handed over as it is, and has no class.
 */
function dropExcluded(node: unknown, loaded: unknown): void {
	if (!isWalked(node) || !isWalked(loaded) || node === loaded) {
		return;
	}
	const entries = entriesOf(node);
	if (entries) {
		const records = entriesOf(loaded) ?? [];
		entries.forEach((entry, index) => dropExcluded(entry, records[index]));
		return;
	}
	for (const field of excludedFieldsOf(classOf(loaded))) {
		dropProperty(node, field);
	}
	for (const field of Object.keys(node)) {
		dropExcluded(valueOf(node, field), valueOf(loaded, field));
	}
}

/** The fields a class keeps out of what its instances are written as. */
function excludedFieldsOf(type: unknown): readonly string[] {
	// Not part of what class-transformer exports. Loaded where it is needed: without it no record is served.
	const { defaultMetadataStorage } = require('class-transformer/cjs/storage');
	return typeof type === 'function'
		? defaultMetadataStorage.getExcludedProperties(type, TransformationType.CLASS_TO_PLAIN)
		: [];
}

/** The records a route answers with: the list, the items of a page, or the value itself. */
function rootsOf(value: unknown): readonly unknown[] {
	if (Array.isArray(value)) {
		return value;
	}
	return isPage(value) ? value.items : [value];
}

/** Whether a value is a page of records. A record may have `items` of its own: it has a class, or an `id`. */
function isPage(value: unknown): value is { items: unknown[] } {
	if (!value || typeof value !== 'object' || classNameOf(value) || 'id' in value) {
		return false;
	}
	return Array.isArray((value as { items?: unknown }).items);
}

/** Whether an object may hold records: not a date, not the bytes of a file, not a relation that was not loaded. */
function isWalked(value: unknown): value is object {
	if (!value || typeof value !== 'object' || value instanceof Date || ArrayBuffer.isView(value)) {
		return false;
	}
	return !Utils.isCollection(value) || value.isInitialized();
}

/** The entries of a list or of a loaded MikroORM collection; `undefined` for anything else. */
function entriesOf(node: object): readonly unknown[] | undefined {
	if (Array.isArray(node)) {
		return node;
	}
	return Utils.isCollection(node) ? node.getItems() : undefined;
}

/** The computed properties the class of a record declares, without the ones MikroORM adds for itself. */
function computedFieldsOf(record: object): readonly string[] {
	const prototype = Object.getPrototypeOf(record);
	if (!prototype || prototype === Object.prototype) {
		return [];
	}
	const known = computedFieldsByPrototype.get(prototype);
	if (known) {
		return known;
	}
	const names = new Set<string>();
	for (let level = prototype; level && level !== Object.prototype; level = Object.getPrototypeOf(level)) {
		for (const [name, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(level))) {
			if (descriptor.get && !name.startsWith('__')) {
				names.add(name);
			}
		}
	}
	const computed = [...names];
	computedFieldsByPrototype.set(prototype, computed);
	return computed;
}

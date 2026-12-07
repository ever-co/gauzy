/**
 * Key names a request may not carry, at any depth.
 *
 * The object builder the validation pipe runs (class-transformer 0.5.1, the last release) leaves out `toString`,
 * `valueOf` and `hasOwnProperty` of every plain object it builds and throws on a bare `constructor`, and the pipe
 * itself deletes `constructor`, `prototype` and `__proto__` before that. A key with one of these names was therefore
 * lost without the caller being told; it is refused instead, naming the key.
 */
export const RESERVED_DATA_KEYS: ReadonlySet<string> = new Set([
	'toString',
	'valueOf',
	'hasOwnProperty',
	'constructor',
	'prototype',
	'__proto__'
]);

/** A reserved key found in a request, and where it sits: `metadata.toString`, `lines[0].valueOf`. */
export interface ReservedDataKey {
	readonly key: string;
	readonly path: string;
}

/** One step from the body down to a value: a key of an object, or a position in a list. */
interface PathStep {
	readonly segment: string | number;
	readonly parent?: PathStep;
}

/** An object or a list still to be read, with the way down to it. */
interface PendingValue {
	readonly value: object;
	readonly path?: PathStep;
}

export function isReservedDataKey(key: string): boolean {
	return RESERVED_DATA_KEYS.has(key);
}

function isObjectOrList(value: unknown): value is object {
	return typeof value === 'object' && value !== null;
}

function appendSegment(path: string, segment: string | number): string {
	if (typeof segment === 'number') {
		return `${path}[${segment}]`;
	}
	if (path === '') {
		return segment;
	}
	return `${path}.${segment}`;
}

/** The path is only spelled out for the key that is refused, so reading a large body builds no text. */
function pathText(step: PathStep): string {
	const segments: Array<string | number> = [];
	for (let current: PathStep | undefined = step; current; current = current.parent) {
		segments.push(current.segment);
	}
	return segments.reverse().reduce<string>(appendSegment, '');
}

function queueIfUnread(
	value: unknown,
	segment: string | number,
	parent: PathStep | undefined,
	pending: PendingValue[],
	read: WeakSet<object>
): void {
	if (!isObjectOrList(value)) {
		return;
	}
	if (read.has(value)) {
		return;
	}
	read.add(value);
	pending.push({ value, path: { segment, parent } });
}

function queueItems(
	entry: PendingValue,
	list: readonly unknown[],
	pending: PendingValue[],
	read: WeakSet<object>
): void {
	list.forEach((item, position) => queueIfUnread(item, position, entry.path, pending, read));
}

/** Answers the first reserved key of the object, or queues each of its values to be read. */
function reservedKeyOf(entry: PendingValue, pending: PendingValue[], read: WeakSet<object>): ReservedDataKey | null {
	const record = entry.value as Record<string, unknown>;
	for (const key of Object.keys(record)) {
		if (isReservedDataKey(key)) {
			return { key, path: pathText({ segment: key, parent: entry.path }) };
		}
		queueIfUnread(record[key], key, entry.path, pending, read);
	}
	return null;
}

/**
 * The first reserved key of a parsed request body, at any depth, in objects and lists alike. The walk keeps its own
 * list of what is left to read and reads each object once, so neither a body nested deeper than the call stack nor a
 * cycle stops it. The body is only read, never changed.
 *
 * @param body The parsed body (`JSON.parse` keeps a `__proto__` key as a key of its own, so it is found too).
 * @returns The key and its path, or `null` when the body holds none.
 */
export function findReservedDataKey(body: unknown): ReservedDataKey | null {
	if (!isObjectOrList(body)) {
		return null;
	}
	const pending: PendingValue[] = [{ value: body }];
	const read = new WeakSet<object>([body]);
	for (let entry = pending.pop(); entry; entry = pending.pop()) {
		if (Array.isArray(entry.value)) {
			queueItems(entry, entry.value, pending, read);
			continue;
		}
		const found = reservedKeyOf(entry, pending, read);
		if (found) {
			return found;
		}
	}
	return null;
}

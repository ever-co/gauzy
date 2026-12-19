import { HttpStatus, Paramtype } from '@nestjs/common';
import { ApiErrorCode, ApiException } from '../core/errors';

/**
 * Key names the API can lose without telling the caller, at any depth.
 *
 * The object builder the validation pipe runs (class-transformer 0.5.1, the last release) leaves out `toString`,
 * `valueOf` and `hasOwnProperty` of every plain object it builds and skips `constructor`, the pipe itself deletes
 * `constructor`, `prototype` and `__proto__` before that, and the query and form parsers drop `__proto__`. A request
 * is refused, naming the key, only where one of them would lose it; a route that keeps such a key keeps receiving it.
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

/** Where in the request a reserved key was found, named as the framework names the part a route reads: `body`, `query`. */
export type ReservedDataKeyLocation = Paramtype;

/**
 * Whether a key of an object of the body is one to report. The object holding it is read too, since whether some keys
 * are lost depends on their value.
 */
export type ReservedKeyFilter = (key: string, holder: Readonly<Record<string, unknown>>) => boolean;

/** An object or a list of the body: how many keys deep it sits, and the key or position it sits under. */
interface BodyValue {
	readonly value: object;
	readonly depth: number;
	readonly segment: string | number;
}

/** A value the walk read, and the first reserved key it holds, if any. */
interface ReadValue {
	readonly entry: BodyValue;
	readonly reservedKey?: string;
}

/** A refusal spells out at most the last this many keys of a path, behind an ellipsis. */
const PATH_SEGMENTS_SHOWN = 20;

/** And at most the last this many characters of it, since one key may be long. */
const PATH_CHARACTERS_SHOWN = 256;

const ELIDED_PATH_START = '...';

export function isReservedDataKey(key: string): boolean {
	return RESERVED_DATA_KEYS.has(key);
}

/** The second walk looks for an object already found, not for a key. */
function isNoKey(): boolean {
	return false;
}

function isObjectOrList(value: unknown): value is object {
	return typeof value === 'object' && value !== null;
}

function queueIfObjectOrList(value: unknown, depth: number, segment: string | number, pending: BodyValue[]): void {
	if (isObjectOrList(value)) {
		pending.push({ value, depth, segment });
	}
}

function queueItems(list: readonly unknown[], depth: number, pending: BodyValue[]): void {
	list.forEach((item, position) => queueIfObjectOrList(item, depth, position, pending));
}

/** Queues the values of the object, and answers the first of its keys that the filter reports. */
function queueValues(
	record: Record<string, unknown>,
	depth: number,
	pending: BodyValue[],
	isWantedKey: ReservedKeyFilter
): string | undefined {
	let reservedKey: string | undefined;
	for (const key of Object.keys(record)) {
		const isFirstReserved = reservedKey === undefined && isWantedKey(key, record);
		if (isFirstReserved) {
			reservedKey = key;
		}
		queueIfObjectOrList(record[key], depth, key, pending);
	}
	return reservedKey;
}

/** Queues the objects and lists under the entry, and answers what was read of it. */
function readValue(entry: BodyValue, pending: BodyValue[], isWantedKey: ReservedKeyFilter): ReadValue {
	const depth = entry.depth + 1;
	if (Array.isArray(entry.value)) {
		queueItems(entry.value, depth, pending);
		return { entry };
	}
	const reservedKey = queueValues(entry.value as Record<string, unknown>, depth, pending, isWantedKey);
	return { entry, reservedKey };
}

/**
 * Reads the objects and lists of the body until `isWanted` answers yes, and answers that one. The walk keeps its own
 * list of what is left to read, so a body nested deeper than the call stack does not stop it, and it reads a parser's
 * output, which is a tree, so it keeps no record of what it has read. It finishes everything under a value before it
 * reads anything beside it.
 */
function walkUntil(
	root: BodyValue,
	isWanted: (read: ReadValue) => boolean,
	isWantedKey: ReservedKeyFilter
): ReadValue | null {
	const pending: BodyValue[] = [root];
	for (let entry = pending.pop(); entry; entry = pending.pop()) {
		const read = readValue(entry, pending, isWantedKey);
		if (isWanted(read)) {
			return read;
		}
	}
	return null;
}

function holdsReservedKey(read: ReadValue): boolean {
	return read.reservedKey !== undefined;
}

/** Depth 0 is the body itself, which no key leads to, unless the route reads the body by a name. */
function shallowestKeyDepth(root: BodyValue): number {
	if (root.segment === '') {
		return 1;
	}
	return 0;
}

/** The depth of the first key a refusal spells out. */
function firstShownDepth(root: BodyValue, holder: BodyValue): number {
	const firstWanted = holder.depth + 2 - PATH_SEGMENTS_SHOWN;
	const shallowest = shallowestKeyDepth(root);
	return Math.max(shallowest, firstWanted);
}

/**
 * The keys leading to the holder from the first shown depth, read on a second walk that keeps one key per shown level.
 * Since the walk finishes everything under a value before anything beside it, the last value read at each level above
 * the holder, when the holder is reached, is its own ancestor. Levels below the holder's, which a deeper branch beside
 * it reaches, are never on its path and are not kept.
 */
function segmentsTo(root: BodyValue, holder: BodyValue, firstShown: number): Array<string | number> {
	const segments: Array<string | number> = [];
	const isHolder = ({ entry }: ReadValue): boolean => {
		const isShownLevel = entry.depth >= firstShown && entry.depth <= holder.depth;
		if (isShownLevel) {
			segments[entry.depth - firstShown] = entry.segment;
		}
		return entry.value === holder.value;
	};
	walkUntil(root, isHolder, isNoKey);
	return segments;
}

function appendSegment(path: string, segment: string | number): string {
	if (typeof segment === 'number') {
		return `${path}[${segment}]`;
	}
	const isFirstKey = path === '' || path === ELIDED_PATH_START;
	if (isFirstKey) {
		return `${path}${segment}`;
	}
	return `${path}.${segment}`;
}

/** The path as a refusal shows it: its last characters behind an ellipsis when it is long. */
function shownPath(path: string): string {
	if (path.length <= PATH_CHARACTERS_SHOWN) {
		return path;
	}
	const tail = path.slice(-PATH_CHARACTERS_SHOWN);
	return `${ELIDED_PATH_START}${tail}`;
}

/** The path of the reserved key the holder holds, with its last keys only, behind an ellipsis when it is deeper. */
function pathOf(root: BodyValue, holder: BodyValue, key: string): string {
	const firstShown = firstShownDepth(root, holder);
	const segments = segmentsTo(root, holder, firstShown);
	segments.push(key);
	let start = '';
	if (firstShown > shallowestKeyDepth(root)) {
		start = ELIDED_PATH_START;
	}
	const path = segments.reduce<string>(appendSegment, start);
	return shownPath(path);
}

/**
 * The first reserved key of a parsed request body, at any depth, in objects and lists alike. The body is only read,
 * never changed. Its path is only worked out for a body that holds one, on a second walk that keeps the keys of the
 * last levels only, so reading a body costs no more memory than the list of what is left to read.
 *
 * @param body The parsed body (`JSON.parse` keeps a `__proto__` key as a key of its own, so it is found too).
 * @param isWantedKey The reserved keys to look for, all six unless it says otherwise.
 * @param name The name the route reads the body by (`@Body('lines')`), which the path then starts with. The name is
 * never read as a key of the body. An empty name, with which the framework reads the whole request body, is no name.
 * @returns The key and its path, or `null` when the body holds none.
 */
export function findReservedDataKey(
	body: unknown,
	isWantedKey: ReservedKeyFilter = isReservedDataKey,
	name = ''
): ReservedDataKey | null {
	if (!isObjectOrList(body)) {
		return null;
	}
	const root: BodyValue = { value: body, depth: 0, segment: name };
	const found = walkUntil(root, holdsReservedKey, isWantedKey);
	if (!found?.reservedKey) {
		return null;
	}
	const path = pathOf(root, found.entry, found.reservedKey);
	return { key: found.reservedKey, path };
}

/** The query parser reads this many parameters at most and ignores the rest; the form parser refuses more. */
const PARAMETER_LIMIT = 1000;

/** How many bracket groups of a query parameter's name the query parser reads as keys (its default depth). */
const QUERY_KEY_DEPTH = 5;

/** How many bracket groups of a form field's name the form parser reads as keys; it refuses a deeper name. */
const FORM_KEY_DEPTH = 32;

/** The query parser's charset, and the form parser's unless the form names Latin-1, the only other one it reads. */
const UTF8 = 'utf-8';
const LATIN1 = 'iso-8859-1';

const PERCENT_ESCAPE = /%[0-9a-f]{2}/gi;

const BYTE_ORDER_MARK = '﻿';

/** The character a `%XX` escape stands for in Latin-1, where each byte is one character. */
function latin1CharacterOf(escape: string): string {
	const byte = Number.parseInt(escape.slice(1), 16);
	return String.fromCharCode(byte);
}

/**
 * A name read as the parser reads it in its charset: `+` is a space, each `%XX` is one character in Latin-1, and in
 * UTF-8 text that does not decode stays as sent.
 */
function decodeParameterText(text: string, charset: string): string {
	const spaced = text.replace(/\+/g, ' ');
	if (charset === LATIN1) {
		return spaced.replace(PERCENT_ESCAPE, latin1CharacterOf);
	}
	try {
		return decodeURIComponent(spaced);
	} catch {
		return spaced;
	}
}

/** Brackets sent encoded are brackets to the parser, before it looks for where a name ends. */
function withPlainBrackets(text: string): string {
	const opened = text.replace(/%5B/gi, '[');
	return opened.replace(/%5D/gi, ']');
}

/** Where the name of a parameter ends; as for the parser, `a[b=c]=d` is named `a[b=c]`. */
function nameEndOf(parameter: string): number {
	const bracketEquals = parameter.indexOf(']=');
	if (bracketEquals !== -1) {
		return bracketEquals + 1;
	}
	const equals = parameter.indexOf('=');
	if (equals !== -1) {
		return equals;
	}
	return parameter.length;
}

/** Where the bracket group opened at `open` closes, counting the groups nested in it, or -1 when it never does. */
function closingBracketOf(name: string, open: number): number {
	let level = 0;
	for (let position = open; position < name.length; position++) {
		const character = name[position];
		if (character === '[') {
			level++;
		}
		if (character === ']') {
			level--;
		}
		if (level === 0) {
			return position;
		}
	}
	return -1;
}

/**
 * The keys the parser makes of a parameter name: the text before the first `[`, then the content of each balanced
 * `[...]` group, up to `depth` groups. A group that never closes, and whatever follows the last group read, become one
 * literal key that starts with `[`, so never a reserved name, and are not listed.
 */
function keysOfParameterName(name: string, depth: number): string[] {
	const firstOpen = name.indexOf('[');
	if (firstOpen === -1) {
		return [name];
	}
	const keys = [name.slice(0, firstOpen)];
	let open = firstOpen;
	while (open !== -1 && keys.length <= depth) {
		const close = closingBracketOf(name, open);
		if (close === -1) {
			return keys;
		}
		keys.push(name.slice(open + 1, close));
		open = name.indexOf('[', close + 1);
	}
	return keys;
}

/** The first reserved key the parser would make of the names of these parameters, with the name as its path. */
function findReservedParameterKey(
	rawParameters: string,
	depth: number,
	charset: string,
	isWantedKey: (key: string) => boolean
): ReservedDataKey | null {
	const plain = withPlainBrackets(rawParameters);
	const parameters = plain.split('&', PARAMETER_LIMIT);
	for (const parameter of parameters) {
		const nameEnd = nameEndOf(parameter);
		const name = decodeParameterText(parameter.slice(0, nameEnd), charset);
		const keys = keysOfParameterName(name, depth);
		const key = keys.find(isWantedKey);
		if (key !== undefined) {
			return { key, path: shownPath(name) };
		}
	}
	return null;
}

/**
 * The first reserved key of a raw query string, in the name of any of its parameters. The raw text is read because the
 * query parser drops a `__proto__` key without a word, before anything else could read it. Names are split as the
 * parser splits them, so a name such as `note]constructor` stays one key and is not refused.
 *
 * @param rawQuery The query string as sent, without its `?`.
 * @param isWantedKey The reserved keys to look for, all six unless it says otherwise.
 * @returns The key, with the parameter's name as its path (`metadata[toString]`), or `null` when the query holds none.
 */
export function findReservedQueryKey(
	rawQuery: string,
	isWantedKey: (key: string) => boolean = isReservedDataKey
): ReservedDataKey | null {
	return findReservedParameterKey(rawQuery, QUERY_KEY_DEPTH, UTF8, isWantedKey);
}

/** The text of a form as the form parser reads it: Latin-1 byte for byte, or UTF-8 without a leading byte order mark. */
function formTextOf(rawForm: Buffer, charset: string): string {
	if (charset === LATIN1) {
		return rawForm.toString('latin1');
	}
	const text = rawForm.toString('utf8');
	if (text.startsWith(BYTE_ORDER_MARK)) {
		return text.slice(BYTE_ORDER_MARK.length);
	}
	return text;
}

/**
 * The first reserved key of a form body as sent, in the name of any of its fields, read for the same reason as a query
 * string: the form parser drops a `__proto__` key without a word. The bytes are read in the charset the parser read
 * them with, so `caf%E9[%5F%5Fproto%5F%5F]` is found in a Latin-1 form, where the parser reads `café[__proto__]`.
 *
 * @param rawForm The form body as sent (`application/x-www-form-urlencoded`).
 * @param charset The charset the form parser read it with: `utf-8`, its default, or `iso-8859-1`.
 * @param isWantedKey The reserved keys to look for, all six unless it says otherwise.
 * @returns The key, with the field's name as its path (`metadata[__proto__]`), or `null` when the form holds none.
 */
export function findReservedFormKey(
	rawForm: Buffer,
	charset = UTF8,
	isWantedKey: (key: string) => boolean = isReservedDataKey
): ReservedDataKey | null {
	const text = formTextOf(rawForm, charset);
	return findReservedParameterKey(text, FORM_KEY_DEPTH, charset, isWantedKey);
}

export function reservedKeyRefusal(found: ReservedDataKey, location: ReservedDataKeyLocation): ApiException {
	const message = `The key "${found.key}" at ${found.path} is a reserved name and cannot be accepted. Rename the key and send the request again.`;
	return new ApiException(HttpStatus.BAD_REQUEST, ApiErrorCode.VALIDATION_RESERVED_KEY, message, {
		key: found.key,
		path: found.path,
		location
	});
}

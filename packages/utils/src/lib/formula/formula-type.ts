/**
 * The types a formula computes with.
 *
 * `number` is an exact decimal; `date` is a calendar day; `datetime` an instant in UTC; `duration` a length of time.
 * `null` is the type of the literal `null` alone: an empty value of any field keeps its field's type.
 */

/** The kinds of a single value. */
export type FormulaScalarKind = 'number' | 'text' | 'boolean' | 'date' | 'datetime' | 'duration';

/** A single value. */
export interface IFormulaScalarType {
	kind: FormulaScalarKind;
}

/** The type of the literal `null`. */
export interface IFormulaNullType {
	kind: 'null';
}

/** Several values of one type: a multi-value field, or one field read across the rows of a lines field. */
export interface IFormulaListType {
	kind: 'list';
	element: FormulaType;
}

/** A record and its fields: the record a formula runs on, a referenced record, or a row of a lines field. */
export interface IFormulaRecordType {
	kind: 'record';
	fields: Readonly<Record<string, FormulaType>>;
}

/** Any type a formula may compute with. */
export type FormulaType = IFormulaScalarType | IFormulaNullType | IFormulaListType | IFormulaRecordType;

/** The kinds of a single value, which a formula can compare and join into a text. */
export const FORMULA_SCALAR_KINDS: readonly FormulaScalarKind[] = [
	'number',
	'text',
	'boolean',
	'date',
	'datetime',
	'duration'
];

/** The types, ready to use in a schema. */
export const FormulaTypes = {
	number: { kind: 'number' } as IFormulaScalarType,
	text: { kind: 'text' } as IFormulaScalarType,
	boolean: { kind: 'boolean' } as IFormulaScalarType,
	date: { kind: 'date' } as IFormulaScalarType,
	datetime: { kind: 'datetime' } as IFormulaScalarType,
	duration: { kind: 'duration' } as IFormulaScalarType,
	null: { kind: 'null' } as IFormulaNullType,

	/**
	 * @param element The type of each value.
	 * @returns The list type.
	 */
	list(element: FormulaType): IFormulaListType {
		return { kind: 'list', element };
	},

	/**
	 * @param fields The type of each field, by key.
	 * @returns The record type.
	 */
	record(fields: Readonly<Record<string, FormulaType>>): IFormulaRecordType {
		return { kind: 'record', fields };
	}
};

/** How each kind is named in a message. */
const KIND_NAMES: Readonly<Record<FormulaType['kind'], string>> = {
	number: 'a number',
	text: 'a text',
	boolean: 'a yes-or-no value',
	date: 'a date',
	datetime: 'a date and time',
	duration: 'a duration',
	null: 'an empty value',
	list: 'a list',
	record: 'a record'
};

/**
 * @param kind The kind of a type or a value.
 * @returns How a message names it: "a number", "a list".
 */
export function describeFormulaKind(kind: FormulaType['kind']): string {
	return KIND_NAMES[kind];
}

/** How many lists inside lists a message names before it says only "list". */
const DESCRIBED_LIST_DEPTH = 4;

/** How many lists inside lists two types are compared through: a schema that nests deeper refers to itself. */
const COMPARED_LIST_DEPTH = 32;

/**
 * @param type A type.
 * @returns How a message names it: "a number", "a list of date". A list nested past a few levels is named "list",
 * so a schema whose list refers to itself still gets its message.
 */
export function describeFormulaType(type: FormulaType): string {
	return describeNestedType(type, 0);
}

/**
 * @param type A type.
 * @param depth How many lists it is inside.
 * @returns How a message names it.
 */
function describeNestedType(type: FormulaType, depth: number): string {
	if (type.kind !== 'list') {
		return describeFormulaKind(type.kind);
	}

	if (depth >= DESCRIBED_LIST_DEPTH) {
		return describeFormulaKind('list');
	}

	return `a list of ${describeNestedType(type.element, depth + 1).replace(/^an? /, '')}`;
}

/**
 * @param type A type.
 * @param kinds The kinds accepted.
 * @returns True when the type is one of them.
 */
export function isFormulaKind(type: FormulaType, ...kinds: ReadonlyArray<FormulaType['kind']>): boolean {
	return kinds.includes(type.kind);
}

/**
 * @param left A type.
 * @param right Another type.
 * @returns True when the two are the same type.
 */
export function sameFormulaType(left: FormulaType, right: FormulaType): boolean {
	return sameNestedType(left, right, 0);
}

/**
 * @param left A type.
 * @param right Another type.
 * @param depth How many lists the two are inside.
 * @returns True when the two are the same type; false past {@link COMPARED_LIST_DEPTH} lists unless they are one.
 */
function sameNestedType(left: FormulaType, right: FormulaType, depth: number): boolean {
	if (left === right) {
		return true;
	}

	if (left.kind !== right.kind) {
		return false;
	}

	if (left.kind === 'list' && right.kind === 'list') {
		const tooDeep = depth >= COMPARED_LIST_DEPTH;

		return !tooDeep && sameNestedType(left.element, right.element, depth + 1);
	}

	// Two record types are the same when one is the other: a formula never compares records field by field.
	if (left.kind === 'record') {
		return left === right;
	}

	return true;
}

/**
 * The type two values share, as the two results of `if` must.
 *
 * @param left A type.
 * @param right Another type.
 * @returns The shared type: the other one when either is the literal `null`, or null when they differ.
 */
export function unifyFormulaTypes(left: FormulaType, right: FormulaType): FormulaType | null {
	if (left.kind === 'null') {
		return right;
	}

	if (right.kind === 'null') {
		return left;
	}

	if (sameFormulaType(left, right)) {
		return left;
	}

	return null;
}

/**
 * @param record A record type.
 * @param key A field key.
 * @returns The field's type, or null when the record has no such field of its own. The prototype is never read, so
 * `constructor` is not a field.
 */
export function formulaFieldType(record: IFormulaRecordType, key: string): FormulaType | null {
	if (!Object.prototype.hasOwnProperty.call(record.fields, key)) {
		return null;
	}

	return record.fields[key];
}

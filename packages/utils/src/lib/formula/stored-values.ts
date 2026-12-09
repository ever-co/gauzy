import {
	FORMULA_DIGIT_LIMITS,
	FORMULA_MAX_INTEGER_DIGITS,
	FORMULA_MAX_SCALE,
	FORMULA_MAX_TEXT_LENGTH
} from './formula.constants';
import { dayNumberOfInstant, isInstantInRange, parseIsoDate, parseIsoDateTime } from './calendar';
import { parseBoundedDecimal } from './decimal';
import { FormulaErrorCode, IFormulaFault, formulaFault, isFormulaFault } from './formula-error';
import { IFormulaCallContext } from './formula-function';
import { FormulaType, FormulaTypes, IFormulaRecordType, describeFormulaType, formulaFieldType } from './formula-type';
import {
	FormulaComputed,
	FormulaValue,
	booleanValue,
	dateTimeValue,
	dateValue,
	fittedDuration,
	fittedNumber,
	listValue,
	readStoredBoolean,
	textValue
} from './formula-value';

/**
 * Reading a record's values the way the schema types them.
 *
 * The values come from a database, a form or an API body, so each is read strictly: a value of another kind than
 * its field's is a fault naming the field, never a guess. Only own properties are read, so a path cannot reach
 * anything through the prototype of a value.
 */

/** Takes steps from the evaluation's budget. */
type SpendSteps = IFormulaCallContext['spend'];

/** What reading a path gave: the value, or the fault and the part of the path it is about. */
export type StoredPathOutcome = { ok: true; value: FormulaValue } | { ok: false; fault: IFormulaFault; path: string };

/** One step along a path: the type reached, and what the record holds there. */
interface IPathStep {
	type: FormulaType;
	raw: unknown;
}

/**
 * @param container A record's values, or anything else.
 * @param key A field key.
 * @returns The value of the field, or undefined when the container is not an object or has no such field of its own.
 * The prototype is never read: a path is authored and the values are live.
 */
function ownValue(container: unknown, key: string): unknown {
	if (container === null || typeof container !== 'object') {
		return undefined;
	}

	if (!Object.prototype.hasOwnProperty.call(container, key)) {
		return undefined;
	}

	return (container as Record<string, unknown>)[key];
}

/**
 * @param path The field path.
 * @param type The type the schema gives it.
 * @returns The fault for a stored value of another kind.
 */
function invalidFieldValue(path: string, type: FormulaType): IFormulaFault {
	return formulaFault(
		FormulaErrorCode.INVALID_FIELD_VALUE,
		`The field "${path}" does not hold ${describeFormulaType(type)}.`
	);
}

/**
 * The built-in objects that hold something else than fields: a value of one of them where a record is expected is a
 * value of another kind. A record may be a plain object, one without a prototype, or an instance of a class.
 */
const NOT_RECORDS: ReadonlyArray<abstract new (...args: never[]) => object> = [Array, Date, RegExp, Map, Set, Promise];

/**
 * @param raw A stored value.
 * @returns True for an object holding fields.
 */
function isRecordObject(raw: unknown): raw is Readonly<Record<string, unknown>> {
	if (raw === null || typeof raw !== 'object') {
		return false;
	}

	return !NOT_RECORDS.some((kind) => raw instanceof kind) && !ArrayBuffer.isView(raw);
}

/**
 * @param list A stored list.
 * @param index The slot to read.
 * @returns The value the list holds itself in that slot; a hole, or a slot only its prototype holds, reads as empty.
 * A list is read one slot at a time, each checked before the next is read, up to the length counted before the
 * budget was charged for it.
 */
function ownSlot(list: readonly unknown[], index: number): unknown {
	return ownValue(list, String(index));
}

/**
 * @param raw A stored value.
 * @returns True for nothing, or for an object holding fields.
 */
function isEmptyOrRecord(raw: unknown): boolean {
	if (raw === null || raw === undefined) {
		return true;
	}

	return isRecordObject(raw);
}

/**
 * @param raw A stored date: `YYYY-MM-DD`, or a `Date`, read in UTC.
 * @returns Its day number, or null for anything else or a day outside the years 1 to 9999.
 */
function storedDay(raw: unknown): number | null {
	if (raw instanceof Date) {
		const instant = raw.getTime();

		if (!isInstantInRange(instant)) {
			return null;
		}

		return dayNumberOfInstant(instant);
	}

	if (typeof raw === 'string') {
		return parseIsoDate(raw);
	}

	return null;
}

/**
 * @param raw A stored date and time: a `Date`, an ISO 8601 text with its offset, or milliseconds since 1970.
 * @returns Its instant, or null for anything else or an instant whose day in UTC falls outside the years 1 to 9999.
 */
function storedInstant(raw: unknown): number | null {
	if (raw instanceof Date) {
		const instant = raw.getTime();

		if (!isInstantInRange(instant)) {
			return null;
		}

		return instant;
	}

	if (typeof raw === 'string') {
		return parseIsoDateTime(raw);
	}

	if (typeof raw === 'number' && isInstantInRange(raw)) {
		return raw;
	}

	return null;
}

/**
 * @param read What a reader made of a stored value, null when it could not read it.
 * @param build The value it becomes.
 * @param path The field path, for the fault.
 * @param type The type the schema gives the field.
 * @returns The value, or the fault for a value of another kind.
 */
function storedFromReader<T>(
	read: T | null,
	build: (value: T) => FormulaValue,
	path: string,
	type: FormulaType
): FormulaComputed {
	if (read === null) {
		return invalidFieldValue(path, type);
	}

	return build(read);
}

/**
 * @param raw A stored number, or a duration in seconds.
 * @param type The number or duration type.
 * @param path The field path, for the fault.
 * @returns The value, or the fault for a value that is not an exact decimal or has more digits than a formula
 * carries. The digits are counted before the value is built, so a stored text of any length costs one reading.
 */
function storedDecimal(raw: unknown, type: FormulaType, path: string): FormulaComputed {
	const read = parseBoundedDecimal(raw, FORMULA_DIGIT_LIMITS);

	if (read.ok === false) {
		return storedDecimalFault(read.reason, path, type);
	}

	if (type.kind === 'duration') {
		return fittedDuration(read.decimal);
	}

	return fittedNumber(read.decimal);
}

/**
 * @param reason Why a stored decimal was not read.
 * @param path The field path.
 * @param type The number or duration type.
 * @returns The fault naming the field.
 */
function storedDecimalFault(
	reason: 'NOT_A_DECIMAL' | 'TOO_MANY_DIGITS',
	path: string,
	type: FormulaType
): IFormulaFault {
	if (reason === 'NOT_A_DECIMAL') {
		return invalidFieldValue(path, type);
	}

	return formulaFault(
		FormulaErrorCode.INVALID_FIELD_VALUE,
		`The field "${path}" holds more than ${FORMULA_MAX_INTEGER_DIGITS} digits before the decimal point or ${FORMULA_MAX_SCALE} after it.`
	);
}

/**
 * @param raw A stored text.
 * @param type The text type.
 * @param path The field path, for the fault.
 * @returns The value, or the fault for a value that is not a text or is longer than {@link FORMULA_MAX_TEXT_LENGTH}.
 * The length is read before the text is used, so a stored text of any length costs one reading.
 */
function storedText(raw: unknown, type: FormulaType, path: string): FormulaComputed {
	if (typeof raw !== 'string') {
		return invalidFieldValue(path, type);
	}

	if (raw.length > FORMULA_MAX_TEXT_LENGTH) {
		return formulaFault(
			FormulaErrorCode.TEXT_TOO_LONG,
			`The field "${path}" holds more than ${FORMULA_MAX_TEXT_LENGTH} UTF-16 code units.`
		);
	}

	return textValue(raw);
}

/**
 * @param raw A stored list.
 * @param element The type of each value.
 * @param path The field path, for the fault.
 * @param spend Takes steps from the budget, one per value.
 * @returns The list value, or the fault for a value of another kind or a spent budget.
 */
function storedList(raw: unknown, element: FormulaType, path: string, spend: SpendSteps): FormulaComputed {
	if (!Array.isArray(raw)) {
		return invalidFieldValue(path, FormulaTypes.list(element));
	}

	const length = raw.length;
	const spent = spend(length);

	if (spent !== null) {
		return spent;
	}

	const items: FormulaValue[] = [];

	for (let index = 0; index < length; index += 1) {
		const value = storedValue(ownSlot(raw, index), element, path, spend);

		if (isFormulaFault(value)) {
			return value;
		}

		items.push(value);
	}

	return listValue(items, element);
}

/**
 * @param raw A value as the record holds it.
 * @param type The type the schema gives the field.
 * @param path The field path, for the fault.
 * @param spend Takes steps from the budget.
 * @returns The value; empty for a field with nothing in it.
 */
function storedValue(raw: unknown, type: FormulaType, path: string, spend: SpendSteps): FormulaComputed {
	if (raw === null || raw === undefined) {
		return null;
	}

	switch (type.kind) {
		case 'number':
		case 'duration':
			return storedDecimal(raw, type, path);
		case 'text':
			return storedText(raw, type, path);
		case 'boolean':
			return storedFromReader(readStoredBoolean(raw), booleanValue, path, type);
		case 'date':
			return storedFromReader(storedDay(raw), dateValue, path, type);
		case 'datetime':
			return storedFromReader(storedInstant(raw), dateTimeValue, path, type);
		case 'list':
			return storedList(raw, type.element, path, spend);
		case 'record':
			if (!isRecordObject(raw)) {
				return invalidFieldValue(path, type);
			}

			return { type: 'record', fields: raw };
		case 'null':
			// A field typed as the literal null holds nothing; anything stored there is a value of another kind.
			return invalidFieldValue(path, type);
		default:
			return null;
	}
}

/**
 * @param rowsType The type of the rows: a list of records.
 * @param fieldType The type of the field on each row.
 * @param rows What the record holds for the rows.
 * @param segment The field read on each row.
 * @param holder Names the path to the rows, for the fault; called only to build one.
 * @param spend Takes steps from the budget, one per row.
 * @returns The field of every row, or the fault for rows that are not a list of records or a spent budget.
 */
function stepAcrossRows(
	rowsType: FormulaType,
	fieldType: FormulaType,
	rows: unknown,
	segment: string,
	holder: () => string,
	spend: SpendSteps
): IPathStep | IFormulaFault {
	const listType = FormulaTypes.list(fieldType);

	if (rows === null || rows === undefined) {
		return { type: listType, raw: rows };
	}

	if (!Array.isArray(rows)) {
		return invalidFieldValue(holder(), rowsType);
	}

	const length = rows.length;
	const spent = spend(length);

	if (spent !== null) {
		return spent;
	}

	const fields: unknown[] = [];

	for (let index = 0; index < length; index += 1) {
		const row = ownSlot(rows, index);

		if (!isEmptyOrRecord(row)) {
			return invalidFieldValue(holder(), rowsType);
		}

		fields.push(ownValue(row, segment));
	}

	return { type: listType, raw: fields };
}

/**
 * @param type The type reached so far.
 * @param raw What the record holds there.
 * @param segment The next segment.
 * @param holder Names the path to the field holding the next segment, for the fault; called only to build one.
 * @param spend Takes steps from the budget.
 * @returns The next step, null when the schema has no such field, or the fault when the record holds something else
 * than a record, or rows, there.
 */
function stepAlongPath(
	type: FormulaType,
	raw: unknown,
	segment: string,
	holder: () => string,
	spend: SpendSteps
): IPathStep | IFormulaFault | null {
	if (type.kind === 'record') {
		const fieldType = formulaFieldType(type, segment);

		if (fieldType === null) {
			return null;
		}

		if (!isEmptyOrRecord(raw)) {
			return invalidFieldValue(holder(), type);
		}

		return { type: fieldType, raw: ownValue(raw, segment) };
	}

	if (type.kind !== 'list' || type.element.kind !== 'record') {
		return null;
	}

	const fieldType = formulaFieldType(type.element, segment);

	if (fieldType === null) {
		return null;
	}

	return stepAcrossRows(type, fieldType, raw, segment, holder, spend);
}

/**
 * @param segments A path.
 * @param count How many of its segments to keep.
 * @returns The path up to there, as a fault names it: `customer.region`.
 */
function pathOf(segments: readonly string[], count: number): string {
	return segments.slice(0, count).join('.');
}

/**
 * Reads a path from a record's values: fields, referenced records, and a field across the rows of a list.
 *
 * The values are live objects: a getter of a class instance, or a proxy, can throw while it is read. The language
 * returns its errors rather than throwing them, so such an exception becomes a fault naming the path.
 *
 * @param segments The path.
 * @param schema The record's type.
 * @param values The record's values.
 * @param spend Takes steps from the budget, one per row or value of a list.
 * @returns The value the path holds, empty when the record holds nothing there, or the fault and the part of the path
 * it is about.
 */
export function readStoredPath(
	segments: readonly string[],
	schema: IFormulaRecordType,
	values: Readonly<Record<string, unknown>>,
	spend: SpendSteps
): StoredPathOutcome {
	try {
		return readPathSegments(segments, schema, values, spend);
	} catch {
		const path = pathOf(segments, segments.length);
		const fault = formulaFault(FormulaErrorCode.INVALID_FIELD_VALUE, `The field "${path}" could not be read.`);

		return { ok: false, fault, path };
	}
}

/**
 * @param segments The path.
 * @param schema The record's type.
 * @param values The record's values.
 * @param spend Takes steps from the budget, one per row or value of a list.
 * @returns What {@link readStoredPath} returns; an exception a value throws while it is read is not caught here.
 */
function readPathSegments(
	segments: readonly string[],
	schema: IFormulaRecordType,
	values: Readonly<Record<string, unknown>>,
	spend: SpendSteps
): StoredPathOutcome {
	let type: FormulaType = schema;
	let raw: unknown = values;

	for (let index = 0; index < segments.length; index += 1) {
		const holder = (): string => pathOf(segments, index);
		const step = stepAlongPath(type, raw, segments[index], holder, spend);

		if (step === null) {
			const walked = pathOf(segments, index + 1);
			const fault = formulaFault(FormulaErrorCode.UNKNOWN_FIELD, `The field "${walked}" does not exist.`);

			return { ok: false, fault, path: walked };
		}

		if (isFormulaFault(step)) {
			return { ok: false, fault: step, path: holder() };
		}

		type = step.type;
		raw = step.raw;
	}

	const path = pathOf(segments, segments.length);
	const value = storedValue(raw, type, path, spend);

	if (isFormulaFault(value)) {
		return { ok: false, fault: value, path };
	}

	return { ok: true, value };
}

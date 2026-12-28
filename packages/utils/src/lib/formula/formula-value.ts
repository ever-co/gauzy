import type { FormulaPlainValue } from '@gauzy/contracts';
import { FORMULA_MAX_INTEGER_DIGITS, FORMULA_MAX_SCALE, FORMULA_MAX_TEXT_LENGTH } from './formula.constants';
import { formatIsoDate } from './calendar';
import { IDecimal, compareDecimals, formatDecimal, integerDigitCount, roundDecimal } from './decimal';
import { FormulaErrorCode, IFormulaFault, formulaFault, isFormulaFault } from './formula-error';
import { FormulaType, describeFormulaKind } from './formula-type';

/**
 * The values a formula computes with. `null` is the empty value: a field with nothing in it, or a result that could
 * not be computed from one.
 */

/** An exact number. */
export interface IFormulaNumberValue {
	type: 'number';
	value: IDecimal;
}

/** A text. */
export interface IFormulaTextValue {
	type: 'text';
	value: string;
}

/** Yes or no. */
export interface IFormulaBooleanValue {
	type: 'boolean';
	value: boolean;
}

/** A calendar day. */
export interface IFormulaDateValue {
	type: 'date';

	/** Days since 1970-01-01. */
	day: number;
}

/** An instant. */
export interface IFormulaDateTimeValue {
	type: 'datetime';

	/** Milliseconds since 1970-01-01T00:00:00Z. */
	instant: number;
}

/** A length of time. */
export interface IFormulaDurationValue {
	type: 'duration';

	/** Its exact length in seconds. */
	seconds: IDecimal;
}

/** Several values. */
export interface IFormulaListValue {
	type: 'list';

	/** The type of each value, which an empty list still has: the sum of no hours is no time, not the number 0. */
	element: FormulaType;

	items: FormulaValue[];
}

/** A record, as the values it was given. */
export interface IFormulaRecordValue {
	type: 'record';
	fields: Readonly<Record<string, unknown>>;
}

/** Any value a formula computes with. */
export type FormulaValue =
	| null
	| IFormulaNumberValue
	| IFormulaTextValue
	| IFormulaBooleanValue
	| IFormulaDateValue
	| IFormulaDateTimeValue
	| IFormulaDurationValue
	| IFormulaListValue
	| IFormulaRecordValue;

/** What a computation gives before it is placed in the formula: a value, or why it could not be computed. */
export type FormulaComputed = FormulaValue | IFormulaFault;

/** A value as a caller stores or sends it, declared in `@gauzy/contracts`. */
export type { FormulaPlainValue };

/**
 * @param value An exact number.
 * @returns The number value.
 */
export function numberValue(value: IDecimal): IFormulaNumberValue {
	return { type: 'number', value };
}

/**
 * @param value A text.
 * @returns The text value.
 */
export function textValue(value: string): IFormulaTextValue {
	return { type: 'text', value };
}

/**
 * @param value Yes or no.
 * @returns The yes-or-no value.
 */
export function booleanValue(value: boolean): IFormulaBooleanValue {
	return { type: 'boolean', value };
}

/**
 * @param day Days since 1970-01-01.
 * @returns The date value.
 */
export function dateValue(day: number): IFormulaDateValue {
	return { type: 'date', day };
}

/**
 * @param instant Milliseconds since 1970-01-01T00:00:00Z.
 * @returns The date and time value.
 */
export function dateTimeValue(instant: number): IFormulaDateTimeValue {
	return { type: 'datetime', instant };
}

/**
 * @param seconds An exact length in seconds.
 * @returns The duration value.
 */
export function durationValue(seconds: IDecimal): IFormulaDurationValue {
	return { type: 'duration', seconds };
}

/**
 * @param items The values.
 * @param element The type of each value.
 * @returns The list value.
 */
export function listValue(items: FormulaValue[], element: FormulaType): IFormulaListValue {
	return { type: 'list', element, items };
}

/**
 * @param value A single value.
 * @returns Its text, as `&` writes it: a number without trailing zeroes, a date `YYYY-MM-DD`, a date and time in ISO
 * 8601 UTC, a duration in seconds, yes or no as `true` or `false`, and nothing for the empty value.
 */
export function formulaValueText(value: FormulaValue): string {
	if (value === null) {
		return '';
	}

	switch (value.type) {
		case 'number':
			return formatDecimal(value.value);
		case 'duration':
			return formatDecimal(value.seconds);
		case 'text':
			return value.value;
		case 'boolean':
			return String(value.value);
		case 'date':
			return formatIsoDate(value.day);
		case 'datetime':
			return new Date(value.instant).toISOString();
		default:
			return '';
	}
}

/**
 * A computed value in the form a caller stores or sends: numbers and durations (in seconds) as exact decimal texts,
 * dates as `YYYY-MM-DD`, dates and times as ISO 8601 UTC texts, lists as arrays and records as the values they were
 * given.
 *
 * @param value A computed value.
 * @returns The plain value.
 */
export function formulaValueToPlain(value: FormulaValue): FormulaPlainValue {
	if (value === null) {
		return null;
	}

	switch (value.type) {
		case 'boolean':
			return value.value;
		case 'list':
			return value.items.map(formulaValueToPlain);
		case 'record':
			return value.fields;
		default:
			return formulaValueText(value);
	}
}

/**
 * @param decimal An exact result.
 * @returns The result within the digits a formula carries: rounded half away from zero past
 * {@link FORMULA_MAX_SCALE} digits after the point, or the fault when it has more than
 * {@link FORMULA_MAX_INTEGER_DIGITS} before it.
 */
function fitted(decimal: IDecimal): IDecimal | IFormulaFault {
	const rounded = roundDecimal(decimal, FORMULA_MAX_SCALE);

	if (integerDigitCount(rounded) > FORMULA_MAX_INTEGER_DIGITS) {
		return formulaFault(
			FormulaErrorCode.NUMBER_OVERFLOW,
			`A result has at most ${FORMULA_MAX_INTEGER_DIGITS} digits before the decimal point.`
		);
	}

	return rounded;
}

/**
 * @param decimal An exact result.
 * @returns The number value within the digits a formula carries, or the overflow fault.
 */
export function fittedNumber(decimal: IDecimal): IFormulaNumberValue | IFormulaFault {
	const value = fitted(decimal);

	if (isFormulaFault(value)) {
		return value;
	}

	return numberValue(value);
}

/**
 * @param seconds An exact length in seconds.
 * @returns The duration value within the digits a formula carries, or the overflow fault.
 */
export function fittedDuration(seconds: IDecimal): IFormulaDurationValue | IFormulaFault {
	const value = fitted(seconds);

	if (isFormulaFault(value)) {
		return value;
	}

	return durationValue(value);
}

/**
 * @returns The fault for a text an operation would make longer than {@link FORMULA_MAX_TEXT_LENGTH}.
 */
export function formulaTextTooLong(): IFormulaFault {
	return formulaFault(
		FormulaErrorCode.TEXT_TOO_LONG,
		`A text holds at most ${FORMULA_MAX_TEXT_LENGTH} UTF-16 code units.`
	);
}

/**
 * @param text A text an operation built.
 * @returns The text value, or the fault when it is longer than {@link FORMULA_MAX_TEXT_LENGTH}.
 */
export function fittedText(text: string): IFormulaTextValue | IFormulaFault {
	if (text.length > FORMULA_MAX_TEXT_LENGTH) {
		return formulaTextTooLong();
	}

	return textValue(text);
}

/**
 * @param value A value.
 * @returns How a message names its kind: "a number", "an empty value".
 */
export function describeFormulaValue(value: FormulaValue): string {
	if (value === null) {
		return describeFormulaKind('null');
	}

	return describeFormulaKind(value.type);
}

/**
 * @param left A number.
 * @param right Another number.
 * @returns -1, 0 or 1.
 */
function compareNumbers(left: number, right: number): -1 | 0 | 1 {
	if (left === right) {
		return 0;
	}

	if (left < right) {
		return -1;
	}

	return 1;
}

/**
 * @param left A text.
 * @param right Another text.
 * @returns -1, 0 or 1, by UTF-16 code unit: the same order on every device, whatever its language.
 */
function compareTexts(left: string, right: string): -1 | 0 | 1 {
	if (left === right) {
		return 0;
	}

	if (left < right) {
		return -1;
	}

	return 1;
}

/**
 * Orders two values of the same kind.
 *
 * @param left A value, not empty.
 * @param right Another value, not empty.
 * @returns -1, 0 or 1, or null when the two are of different kinds or of a kind without an order.
 */
export function compareFormulaValues(left: FormulaValue, right: FormulaValue): -1 | 0 | 1 | null {
	if (left === null || right === null) {
		return null;
	}

	if (left.type === 'number' && right.type === 'number') {
		return compareDecimals(left.value, right.value);
	}

	if (left.type === 'duration' && right.type === 'duration') {
		return compareDecimals(left.seconds, right.seconds);
	}

	if (left.type === 'text' && right.type === 'text') {
		return compareTexts(left.value, right.value);
	}

	if (left.type === 'boolean' && right.type === 'boolean') {
		return compareNumbers(Number(left.value), Number(right.value));
	}

	if (left.type === 'date' && right.type === 'date') {
		return compareNumbers(left.day, right.day);
	}

	if (left.type === 'datetime' && right.type === 'datetime') {
		return compareNumbers(left.instant, right.instant);
	}

	return null;
}

/** What a stored yes-or-no value may be written as: the forms databases and forms send. */
const TRUE_FORMS: readonly unknown[] = [true, 1, '1', 'true', 'TRUE'];
const FALSE_FORMS: readonly unknown[] = [false, 0, '0', 'false', 'FALSE'];

/**
 * @param raw A stored yes-or-no value.
 * @returns The value, or null when it is not one of the forms a yes-or-no value is stored as.
 */
export function readStoredBoolean(raw: unknown): boolean | null {
	if (TRUE_FORMS.includes(raw)) {
		return true;
	}

	if (FALSE_FORMS.includes(raw)) {
		return false;
	}

	return null;
}

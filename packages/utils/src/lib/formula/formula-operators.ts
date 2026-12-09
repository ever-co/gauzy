import { FORMULA_MAX_SCALE, FORMULA_MAX_TEXT_LENGTH, FORMULA_TEXT_CHARACTERS_PER_STEP } from './formula.constants';
import { instantOfMilliseconds } from './calendar';
import {
	IDecimal,
	addDecimals,
	decimalOf,
	divideDecimals,
	multiplyDecimals,
	negateDecimal,
	roundDecimal,
	subtractDecimals
} from './decimal';
import { FormulaErrorCode, IFormulaFault, formulaFault, isFormulaFault } from './formula-error';
import { IFormulaCallContext } from './formula-function';
import {
	FormulaComputed,
	FormulaValue,
	booleanValue,
	compareFormulaValues,
	dateTimeValue,
	describeFormulaValue,
	durationValue,
	fittedDuration,
	fittedNumber,
	formulaTextTooLong,
	formulaValueText,
	textValue
} from './formula-value';

/**
 * The operators of the language, on values already computed.
 *
 * An empty operand leaves the result of a comparison or a calculation empty: an unknown amount gives an unknown
 * total, never one computed as if the amount were zero.
 */

/** A value that is not empty. */
type PresentValue = NonNullable<FormulaValue>;

/** The arithmetic of one operator: the result, or undefined when it does not combine the two kinds. */
type Arithmetic = (left: PresentValue, right: PresentValue) => FormulaComputed | undefined;

/** Takes steps from the evaluation's budget. */
type SpendSteps = IFormulaCallContext['spend'];

/** Milliseconds in a second, as a decimal. */
const MILLISECONDS_PER_SECOND: IDecimal = { units: BigInt(1000), scale: 0 };

/**
 * @param message A plain sentence saying which kinds do not fit.
 * @returns The fault.
 */
export function formulaTypeMismatch(message: string): IFormulaFault {
	return formulaFault(FormulaErrorCode.TYPE_MISMATCH, message);
}

/**
 * @param value A value.
 * @param operator The operator or function that needs a condition, named in the fault.
 * @returns Yes, no or empty, or the fault for a value that is not a condition.
 */
export function conditionOf(value: FormulaValue, operator: string): boolean | null | IFormulaFault {
	if (value === null) {
		return null;
	}

	if (value.type !== 'boolean') {
		return formulaTypeMismatch(`"${operator}" needs a yes-or-no value, not ${describeFormulaValue(value)}.`);
	}

	return value.value;
}

/**
 * @param value A value.
 * @returns Its opposite; empty for an empty value.
 */
export function negateValue(value: FormulaValue): FormulaComputed {
	if (value === null) {
		return null;
	}

	if (value.type === 'number') {
		return fittedNumber(negateDecimal(value.value));
	}

	if (value.type === 'duration') {
		return durationValue(negateDecimal(value.seconds));
	}

	return formulaTypeMismatch(`"-" needs a number or a duration, not ${describeFormulaValue(value)}.`);
}

/**
 * @param operator A comparison operator.
 * @param order How the left value compares with the right one.
 * @returns Whether the comparison holds.
 */
function comparisonHolds(operator: string, order: -1 | 0 | 1): boolean {
	switch (operator) {
		case '=':
			return order === 0;
		case '!=':
			return order !== 0;
		case '<':
			return order < 0;
		case '<=':
			return order <= 0;
		case '>':
			return order > 0;
		default:
			return order >= 0;
	}
}

/**
 * @param left A value.
 * @param right Another value.
 * @returns The characters a comparison of the two reads: those of both texts, none for values of other kinds.
 */
function comparedCharacters(left: FormulaValue, right: FormulaValue): number {
	if (left === null || right === null) {
		return 0;
	}

	if (left.type !== 'text' || right.type !== 'text') {
		return 0;
	}

	return left.value.length + right.value.length;
}

/**
 * Two texts are compared code unit by code unit, so a comparison pays for their characters as other text work does;
 * values of other kinds compare without a charge.
 *
 * @param left A value.
 * @param right Another value.
 * @param spend Takes steps from the budget for the characters of two texts.
 * @returns How the two compare, as {@link compareFormulaValues} orders them, or the fault of a spent budget.
 */
export function compareWithinBudget(
	left: FormulaValue,
	right: FormulaValue,
	spend: SpendSteps
): -1 | 0 | 1 | null | IFormulaFault {
	const spent = spendTextSteps(spend, comparedCharacters(left, right));

	if (spent !== null) {
		return spent;
	}

	return compareFormulaValues(left, right);
}

/**
 * @param operator The comparison operator.
 * @param left Its left value.
 * @param right Its right value.
 * @param spend Takes steps from the budget for the characters of two texts compared.
 * @returns Yes or no; empty when a side is empty, as an unknown value compares as unknown.
 */
export function compareValues(
	operator: string,
	left: FormulaValue,
	right: FormulaValue,
	spend: SpendSteps
): FormulaComputed {
	if (left === null || right === null) {
		return null;
	}

	const order = compareWithinBudget(left, right, spend);

	if (isFormulaFault(order)) {
		return order;
	}

	const equality = operator === '=' || operator === '!=';
	const unordered = left.type === 'boolean' && !equality;

	if (order === null || unordered) {
		return formulaTypeMismatch(
			`"${operator}" cannot compare ${describeFormulaValue(left)} with ${describeFormulaValue(right)}.`
		);
	}

	return booleanValue(comparisonHolds(operator, order));
}

/**
 * @param value A value.
 * @returns True unless it holds several values: a list or a record.
 */
function isSingleValue(value: FormulaValue): boolean {
	if (value === null) {
		return true;
	}

	return value.type !== 'list' && value.type !== 'record';
}

/**
 * Text work costs steps as nodes and rows do: one for every {@link FORMULA_TEXT_CHARACTERS_PER_STEP} characters an
 * operation reads or writes, so a long text cannot make a formula run longer than its budget allows.
 *
 * @param spend Takes steps from the budget.
 * @param characters The characters the operation reads or writes.
 * @returns The fault once the budget is spent, otherwise null.
 */
export function spendTextSteps(spend: SpendSteps, characters: number): IFormulaFault | null {
	return spend(Math.floor(characters / FORMULA_TEXT_CHARACTERS_PER_STEP));
}

/**
 * @param left The left value.
 * @param right The right value.
 * @param spend Takes steps from the budget for the characters joined.
 * @returns The two as one text; an empty side adds nothing, so a missing middle name leaves the rest of a name. The
 * fault for a text longer than {@link FORMULA_MAX_TEXT_LENGTH}, found before the text is built, or a spent budget.
 */
export function concatenateValues(left: FormulaValue, right: FormulaValue, spend: SpendSteps): FormulaComputed {
	for (const side of [left, right]) {
		if (!isSingleValue(side)) {
			return formulaTypeMismatch(`"&" joins single values, not ${describeFormulaValue(side)}.`);
		}
	}

	const leftText = formulaValueText(left);
	const rightText = formulaValueText(right);
	const length = leftText.length + rightText.length;

	if (length > FORMULA_MAX_TEXT_LENGTH) {
		return formulaTextTooLong();
	}

	const spent = spendTextSteps(spend, length);

	if (spent !== null) {
		return spent;
	}

	return textValue(`${leftText}${rightText}`);
}

/**
 * @param dividend The decimal divided.
 * @param divisor The decimal dividing it.
 * @returns The quotient at {@link FORMULA_MAX_SCALE} digits after the point, rounded half away from zero, or the
 * fault for a zero divisor.
 */
export function divideExactly(dividend: IDecimal, divisor: IDecimal): IDecimal | IFormulaFault {
	const result = divideDecimals(dividend, divisor, FORMULA_MAX_SCALE);

	if (result === null) {
		return formulaFault(FormulaErrorCode.DIVISION_BY_ZERO, 'The formula divides by zero.');
	}

	return result;
}

/**
 * @param instant An instant.
 * @param seconds The length of time to move it by, negative to go back.
 * @returns The instant moved, to the nearest millisecond, or the fault when it leaves the calendar.
 */
function shiftInstant(instant: number, seconds: IDecimal): FormulaComputed {
	const milliseconds = roundDecimal(multiplyDecimals(seconds, MILLISECONDS_PER_SECOND), 0);
	const shifted = instantOfMilliseconds(BigInt(instant) + milliseconds.units);

	if (shifted === null) {
		return formulaFault(
			FormulaErrorCode.INVALID_DATE,
			'The result is a date and time outside the years 1 to 9999.'
		);
	}

	return dateTimeValue(shifted);
}

/** `+` on each pair of kinds it combines. */
const add: Arithmetic = (left, right) => {
	if (left.type === 'number' && right.type === 'number') {
		return fittedNumber(addDecimals(left.value, right.value));
	}

	if (left.type === 'duration' && right.type === 'duration') {
		return fittedDuration(addDecimals(left.seconds, right.seconds));
	}

	if (left.type === 'datetime' && right.type === 'duration') {
		return shiftInstant(left.instant, right.seconds);
	}

	if (left.type === 'duration' && right.type === 'datetime') {
		return shiftInstant(right.instant, left.seconds);
	}

	return undefined;
};

/** `-` on each pair of kinds it combines. */
const subtract: Arithmetic = (left, right) => {
	if (left.type === 'number' && right.type === 'number') {
		return fittedNumber(subtractDecimals(left.value, right.value));
	}

	if (left.type === 'duration' && right.type === 'duration') {
		return fittedDuration(subtractDecimals(left.seconds, right.seconds));
	}

	if (left.type === 'datetime' && right.type === 'duration') {
		return shiftInstant(left.instant, negateDecimal(right.seconds));
	}

	if (left.type === 'datetime' && right.type === 'datetime') {
		return durationValue(decimalOf(BigInt(left.instant) - BigInt(right.instant), 3));
	}

	return undefined;
};

/** `*` on each pair of kinds it combines. */
const multiply: Arithmetic = (left, right) => {
	if (left.type === 'number' && right.type === 'number') {
		return fittedNumber(multiplyDecimals(left.value, right.value));
	}

	if (left.type === 'duration' && right.type === 'number') {
		return fittedDuration(multiplyDecimals(left.seconds, right.value));
	}

	if (left.type === 'number' && right.type === 'duration') {
		return fittedDuration(multiplyDecimals(left.value, right.seconds));
	}

	return undefined;
};

/**
 * @param dividend The decimal divided.
 * @param divisor The decimal dividing it.
 * @param build The value the quotient becomes.
 * @returns The value, or the fault for a zero divisor or an overflow.
 */
function divided(
	dividend: IDecimal,
	divisor: IDecimal,
	build: (decimal: IDecimal) => FormulaComputed
): FormulaComputed {
	const result = divideExactly(dividend, divisor);

	if (isFormulaFault(result)) {
		return result;
	}

	return build(result);
}

/** `/` on each pair of kinds it combines. */
const divide: Arithmetic = (left, right) => {
	if (left.type === 'number' && right.type === 'number') {
		return divided(left.value, right.value, fittedNumber);
	}

	if (left.type === 'duration' && right.type === 'number') {
		return divided(left.seconds, right.value, fittedDuration);
	}

	if (left.type === 'duration' && right.type === 'duration') {
		return divided(left.seconds, right.seconds, fittedNumber);
	}

	return undefined;
};

/** The arithmetic of each operator. */
const ARITHMETIC: ReadonlyMap<string, Arithmetic> = new Map([
	['+', add],
	['-', subtract],
	['*', multiply],
	['/', divide]
]);

/**
 * @param operator The arithmetic operator.
 * @param left Its left value.
 * @param right Its right value.
 * @returns The result; empty when a side is empty.
 */
export function calculateValues(operator: string, left: FormulaValue, right: FormulaValue): FormulaComputed {
	if (left === null || right === null) {
		return null;
	}

	const operation = ARITHMETIC.get(operator);
	let result: FormulaComputed | undefined;

	if (operation !== undefined) {
		result = operation(left, right);
	}

	if (result === undefined) {
		return formulaTypeMismatch(
			`"${operator}" cannot combine ${describeFormulaValue(left)} with ${describeFormulaValue(right)}.`
		);
	}

	return result;
}

/**
 * Where something was found in a formula's text: character offsets, `end` exclusive.
 */
export interface IFormulaPosition {
	start: number;
	end: number;
}

/**
 * Why a formula was refused or could not be computed.
 *
 * The code is what a screen translates; the message is a plain English sentence for logs and for a caller with no
 * translation of its own.
 */
export enum FormulaErrorCode {
	/** The formula is longer than the platform accepts. */
	FORMULA_TOO_LONG = 'FORMULA_TOO_LONG',
	/** A character that is not part of the language. */
	UNEXPECTED_CHARACTER = 'UNEXPECTED_CHARACTER',
	/** A text that is opened with a double quote and never closed. */
	UNTERMINATED_TEXT = 'UNTERMINATED_TEXT',
	/** A backslash followed by a character that has no meaning after it. */
	INVALID_ESCAPE = 'INVALID_ESCAPE',
	/** The formula holds nothing but white space. */
	EMPTY_FORMULA = 'EMPTY_FORMULA',
	/** A token in a place the grammar does not allow, or a missing one. */
	UNEXPECTED_TOKEN = 'UNEXPECTED_TOKEN',
	/** Parentheses, calls or prefix operators nest deeper than the platform accepts. */
	FORMULA_TOO_DEEP = 'FORMULA_TOO_DEEP',
	/** Two comparisons in a row, such as `a < b < c`. */
	CHAINED_COMPARISON = 'CHAINED_COMPARISON',
	/** A number with more digits than a formula carries. */
	NUMBER_OUT_OF_RANGE = 'NUMBER_OUT_OF_RANGE',
	/** A path that names no field of the record, of a referenced record or of a row. */
	UNKNOWN_FIELD = 'UNKNOWN_FIELD',
	/** A call of a function the catalogue does not hold. */
	UNKNOWN_FUNCTION = 'UNKNOWN_FUNCTION',
	/** A call with fewer or more values than its function takes. */
	ARGUMENT_COUNT = 'ARGUMENT_COUNT',
	/** A value of a kind its operator or function cannot use. */
	TYPE_MISMATCH = 'TYPE_MISMATCH',
	/** A division by zero; the result is left empty by the caller. */
	DIVISION_BY_ZERO = 'DIVISION_BY_ZERO',
	/** A result with more digits before its decimal point than a formula carries. */
	NUMBER_OVERFLOW = 'NUMBER_OVERFLOW',
	/** A text longer than a formula holds: stored in a field, or the result of an operation. */
	TEXT_TOO_LONG = 'TEXT_TOO_LONG',
	/** A field whose value is not of the field's type. */
	INVALID_FIELD_VALUE = 'INVALID_FIELD_VALUE',
	/** A date that is not a day of the calendar, or falls outside the years 1 to 9999. */
	INVALID_DATE = 'INVALID_DATE',
	/** A value a function cannot use, such as a step of zero. */
	INVALID_ARGUMENT = 'INVALID_ARGUMENT',
	/** The formula took more steps than its budget allows and was stopped. */
	STEP_BUDGET_EXCEEDED = 'STEP_BUDGET_EXCEEDED',
	/** A function threw instead of returning its result or a fault: a mistake in the function, not in the formula. */
	FUNCTION_FAILED = 'FUNCTION_FAILED'
}

/**
 * Why a value could not be computed, before it is placed in the formula: what a function returns, and what the
 * evaluator turns into an {@link IFormulaError} at the call.
 */
export interface IFormulaFault {
	code: FormulaErrorCode;

	/** A plain sentence saying what is wrong. */
	message: string;
}

/**
 * One reason a formula was refused or could not be computed.
 */
export interface IFormulaError extends IFormulaFault {
	/** The part of the formula the error is about. */
	position: IFormulaPosition;

	/** The field path the error names, when it is about a field. */
	path?: string;
}

/** A step of the formula language that succeeded. */
export interface IFormulaSuccess<T> {
	ok: true;
	value: T;
}

/** A step of the formula language that failed, with every reason it found. */
export interface IFormulaFailure {
	ok: false;
	errors: IFormulaError[];
}

/**
 * What every step of the formula language returns: a value, or the errors that stopped it. Nothing in the language
 * throws for a mistake in a formula or in the values it reads.
 */
export type FormulaOutcome<T> = IFormulaSuccess<T> | IFormulaFailure;

/**
 * @param value The value the step produced.
 * @returns The successful outcome.
 */
export function formulaSuccess<T>(value: T): IFormulaSuccess<T> {
	return { ok: true, value };
}

/**
 * @param error The reason the step stopped.
 * @returns The failed outcome carrying that one reason.
 */
export function formulaFailure(error: IFormulaError): IFormulaFailure {
	return { ok: false, errors: [error] };
}

/**
 * @param code Why the step stopped.
 * @param message A plain sentence saying what is wrong.
 * @param position The part of the formula the error is about.
 * @returns The error.
 */
export function formulaError(code: FormulaErrorCode, message: string, position: IFormulaPosition): IFormulaError {
	return { code, message, position };
}

/**
 * @param code Why the value could not be computed.
 * @param message A plain sentence saying what is wrong.
 * @returns The fault.
 */
export function formulaFault(code: FormulaErrorCode, message: string): IFormulaFault {
	return { code, message };
}

/** Every code a fault may carry. */
const FORMULA_ERROR_CODES: ReadonlySet<string> = new Set(Object.values(FormulaErrorCode));

/**
 * @param value A computed value, or the fault that took its place.
 * @returns True for the fault: a code of {@link FormulaErrorCode} and a message, read as properties so that a fault
 * built by a class, with getters, is one too. No value of the language carries a `code`.
 */
export function isFormulaFault(value: unknown): value is IFormulaFault {
	if (value === null || typeof value !== 'object') {
		return false;
	}

	const candidate = value as Partial<Record<keyof IFormulaFault, unknown>>;
	const knownCode = typeof candidate.code === 'string' && FORMULA_ERROR_CODES.has(candidate.code);

	return knownCode && typeof candidate.message === 'string';
}

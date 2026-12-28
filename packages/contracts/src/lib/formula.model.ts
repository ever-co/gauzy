/**
 * The formula language as data: what a parsed formula, a type, an error and a stored result look like.
 *
 * The language itself (tokenizer, parser, type checker and evaluator) is `@gauzy/utils`, which builds on these shapes
 * and exports them again. They live here so that an API answer, an SDK and a port name them without the engine.
 */

/* -------------------------------------------------------------------------------------------------
 * Errors
 * ---------------------------------------------------------------------------------------------- */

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
export const FormulaErrorCode = {
	/** The formula is longer than the platform accepts. */
	FORMULA_TOO_LONG: 'FORMULA_TOO_LONG',
	/** A character that is not part of the language. */
	UNEXPECTED_CHARACTER: 'UNEXPECTED_CHARACTER',
	/** A text that is opened with a double quote and never closed. */
	UNTERMINATED_TEXT: 'UNTERMINATED_TEXT',
	/** A backslash followed by a character that has no meaning after it. */
	INVALID_ESCAPE: 'INVALID_ESCAPE',
	/** The formula holds nothing but white space. */
	EMPTY_FORMULA: 'EMPTY_FORMULA',
	/** A token in a place the grammar does not allow, or a missing one. */
	UNEXPECTED_TOKEN: 'UNEXPECTED_TOKEN',
	/** Parentheses, calls or prefix operators nest deeper than the platform accepts. */
	FORMULA_TOO_DEEP: 'FORMULA_TOO_DEEP',
	/** Two comparisons in a row, such as `a < b < c`. */
	CHAINED_COMPARISON: 'CHAINED_COMPARISON',
	/** A number with more digits than a formula carries. */
	NUMBER_OUT_OF_RANGE: 'NUMBER_OUT_OF_RANGE',
	/** A path that names no field of the record, of a referenced record or of a row. */
	UNKNOWN_FIELD: 'UNKNOWN_FIELD',
	/** A call of a function the catalogue does not hold. */
	UNKNOWN_FUNCTION: 'UNKNOWN_FUNCTION',
	/** A call with fewer or more values than its function takes. */
	ARGUMENT_COUNT: 'ARGUMENT_COUNT',
	/** A value of a kind its operator or function cannot use. */
	TYPE_MISMATCH: 'TYPE_MISMATCH',
	/** A division by zero; the result is left empty by the caller. */
	DIVISION_BY_ZERO: 'DIVISION_BY_ZERO',
	/** A result with more digits before its decimal point than a formula carries. */
	NUMBER_OVERFLOW: 'NUMBER_OVERFLOW',
	/** A text longer than a formula holds: stored in a field, or the result of an operation. */
	TEXT_TOO_LONG: 'TEXT_TOO_LONG',
	/** A field whose value is not of the field's type. */
	INVALID_FIELD_VALUE: 'INVALID_FIELD_VALUE',
	/** A date that is not a day of the calendar, or falls outside the years 1 to 9999. */
	INVALID_DATE: 'INVALID_DATE',
	/** A value a function cannot use, such as a step of zero. */
	INVALID_ARGUMENT: 'INVALID_ARGUMENT',
	/** The formula took more steps than its budget allows and was stopped. */
	STEP_BUDGET_EXCEEDED: 'STEP_BUDGET_EXCEEDED',
	/** A function threw instead of returning its result or a fault: a mistake in the function, not in the formula. */
	FUNCTION_FAILED: 'FUNCTION_FAILED'
} as const;

/** Why a formula was refused or could not be computed. */
export type FormulaErrorCode = (typeof FormulaErrorCode)[keyof typeof FormulaErrorCode];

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

/* -------------------------------------------------------------------------------------------------
 * The parsed form
 *
 * Every node is plain data, so a parsed formula can be stored, sent to the browser and compared as JSON.
 * ---------------------------------------------------------------------------------------------- */

/** Operators written between two values, from the loosest to the tightest binding. */
export type FormulaBinaryOperator = 'or' | 'and' | '=' | '!=' | '<' | '<=' | '>' | '>=' | '&' | '+' | '-' | '*' | '/';

/** Operators written before one value. */
export type FormulaUnaryOperator = '-' | 'not';

/** What every node carries. */
interface IFormulaNodeBase {
	/** The part of the formula the node was read from. */
	position: IFormulaPosition;

	/**
	 * The part of the formula from the opening to the closing parenthesis, when the node was written between some. An
	 * error about the node itself points at `position`; a node around it spans the parentheses too.
	 */
	group?: IFormulaPosition;
}

/** A number as written: `12.50`, or `10%` with `percent` set. */
export interface IFormulaNumberNode extends IFormulaNodeBase {
	kind: 'number';

	/** The digits as written, without the percent sign. */
	digits: string;

	/** True when the number was written with a percent sign and stands for a hundredth of its digits. */
	percent: boolean;
}

/** A text between double quotes. */
export interface IFormulaTextNode extends IFormulaNodeBase {
	kind: 'text';
	value: string;
}

/** `true` or `false`. */
export interface IFormulaBooleanNode extends IFormulaNodeBase {
	kind: 'boolean';
	value: boolean;
}

/** `null`, the empty value. */
export interface IFormulaNullNode extends IFormulaNodeBase {
	kind: 'null';
}

/** A field, or a field of a referenced record or of a list's rows: `customer.region`. */
export interface IFormulaPathNode extends IFormulaNodeBase {
	kind: 'path';
	segments: string[];
}

/** A function call: `round(total, 0.05)`. */
export interface IFormulaCallNode extends IFormulaNodeBase {
	kind: 'call';

	/** The function name in lower case: names are matched whatever their letter case. */
	name: string;

	args: FormulaNode[];
}

/** An operator before one value: `-amount`, `not done`. */
export interface IFormulaUnaryNode extends IFormulaNodeBase {
	kind: 'unary';
	operator: FormulaUnaryOperator;
	operand: FormulaNode;
}

/** An operator between two values. */
export interface IFormulaBinaryNode extends IFormulaNodeBase {
	kind: 'binary';
	operator: FormulaBinaryOperator;
	left: FormulaNode;
	right: FormulaNode;
}

/** One node of a parsed formula. */
export type FormulaNode =
	| IFormulaNumberNode
	| IFormulaTextNode
	| IFormulaBooleanNode
	| IFormulaNullNode
	| IFormulaPathNode
	| IFormulaCallNode
	| IFormulaUnaryNode
	| IFormulaBinaryNode;

/* -------------------------------------------------------------------------------------------------
 * Types and values
 *
 * `number` is an exact decimal; `date` is a calendar day; `datetime` an instant in UTC; `duration` a length of time.
 * `null` is the type of the literal `null` alone: an empty value of any field keeps its field's type.
 * ---------------------------------------------------------------------------------------------- */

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

/** A value as a caller stores or sends it; an exact number is its decimal text, so no digit is lost. */
export type FormulaPlainValue = string | boolean | null | FormulaPlainValue[] | Readonly<Record<string, unknown>>;

/* -------------------------------------------------------------------------------------------------
 * The function catalogue
 * ---------------------------------------------------------------------------------------------- */

/**
 * The functions every formula may call, by the family a formula editor and the documentation list them under. The
 * engine implements exactly these names, which a spec of `@gauzy/utils` holds it to.
 */
export const FORMULA_FUNCTION_FAMILIES = {
	LOGIC: ['if', 'coalesce', 'is_blank'],
	NUMBER: ['abs', 'round', 'round_up', 'round_down', 'min', 'max'],
	TEXT: ['len', 'lower', 'upper', 'trim', 'left', 'right', 'contains', 'starts_with', 'ends_with'],
	DATE: [
		'today',
		'date',
		'year',
		'month',
		'day',
		'add_days',
		'add_months',
		'days_between',
		'months_between',
		'years_between'
	],
	DURATION: ['hours', 'minutes', 'to_hours', 'to_minutes'],
	LIST: ['sum', 'count', 'average']
} as const;

/** A family of functions. */
export type FormulaFunctionFamily = keyof typeof FORMULA_FUNCTION_FAMILIES;

/** The name of a function every formula may call. */
export type FormulaFunctionName = (typeof FORMULA_FUNCTION_FAMILIES)[FormulaFunctionFamily][number];

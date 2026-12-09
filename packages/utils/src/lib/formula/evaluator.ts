import {
	FORMULA_DEFAULT_STEP_BUDGET,
	FORMULA_MAX_DEPTH,
	FORMULA_MAX_INTEGER_DIGITS,
	FORMULA_MAX_LENGTH,
	FORMULA_MAX_SCALE,
	FORMULA_MAX_TEXT_LENGTH
} from './formula.constants';
import { dayNumberOfInstant, parseIsoDate } from './calendar';
import { IDecimal, decimalOf, integerDigitCount, parseDecimal } from './decimal';
import {
	FormulaNode,
	IFormulaBinaryNode,
	IFormulaCallNode,
	IFormulaNumberNode,
	IFormulaPathNode,
	IFormulaUnaryNode
} from './formula-ast';
import {
	FormulaErrorCode,
	FormulaOutcome,
	IFormulaError,
	IFormulaFault,
	IFormulaPosition,
	formulaError,
	formulaFailure,
	formulaFault,
	formulaSuccess,
	isFormulaFault
} from './formula-error';
import { FormulaArgument, FormulaFunctions, IFormulaCallContext, formulaArityMismatch } from './formula-function';
import { calculateValues, compareValues, concatenateValues, conditionOf, negateValue } from './formula-operators';
import { IFormulaRecordType } from './formula-type';
import { FORMULA_FUNCTIONS, resolveFormulaFunction } from './functions';
import {
	FormulaComputed,
	FormulaValue,
	IFormulaListValue,
	booleanValue,
	fittedDuration,
	fittedNumber,
	formulaTextTooLong,
	listValue,
	textValue
} from './formula-value';
import { readStoredPath } from './stored-values';

/**
 * How many steps an evaluation may take, and how many it took. One budget may be given to several evaluations to
 * bound them together, as the formulas of one record or one document.
 */
export interface IFormulaStepBudget {
	readonly limit: number;
	used: number;
}

/**
 * What a formula is evaluated with besides its values.
 */
export interface IFormulaEvaluationOptions {
	/** The record the formula runs on: what each field holds. */
	schema: IFormulaRecordType;

	/**
	 * Functions a formula may call besides those of the language (`FORMULA_FUNCTIONS`), by lower-case name. A name of
	 * the language keeps its built-in meaning.
	 */
	functions?: FormulaFunctions;

	/**
	 * Today, written `YYYY-MM-DD`, in the time zone the caller means. The current date in UTC when left out; a browser
	 * and a server that must agree pass the same day.
	 */
	today?: string;

	/** The step budget; a fresh one of {@link FORMULA_DEFAULT_STEP_BUDGET} steps when left out. */
	budget?: IFormulaStepBudget;
}

/** What a node evaluates to: a value, or the error that stopped it, placed in the formula. */
type Evaluated = FormulaValue | IFormulaError;

/** What the evaluator carries while it walks a formula. */
interface IEvaluationState {
	readonly schema: IFormulaRecordType;
	readonly functions: FormulaFunctions | undefined;
	readonly values: Readonly<Record<string, unknown>>;
	readonly context: IFormulaCallContext;
	depth: number;
}

/** The fault codes that are about a field, and name it. */
const FIELD_FAULTS: readonly FormulaErrorCode[] = [
	FormulaErrorCode.UNKNOWN_FIELD,
	FormulaErrorCode.INVALID_FIELD_VALUE,
	FormulaErrorCode.TEXT_TOO_LONG
];

/**
 * @param limit The steps the budget allows.
 * @returns A budget with no step taken.
 */
export function createFormulaStepBudget(limit: number = FORMULA_DEFAULT_STEP_BUDGET): IFormulaStepBudget {
	return { limit, used: 0 };
}

/**
 * @param budget A budget.
 * @param steps The steps to take from it.
 * @returns The fault once the budget is spent, otherwise null.
 */
function spendSteps(budget: IFormulaStepBudget, steps: number): IFormulaFault | null {
	budget.used += steps;

	if (budget.used > budget.limit) {
		return formulaFault(
			FormulaErrorCode.STEP_BUDGET_EXCEEDED,
			`The formula needs more than ${budget.limit} steps to compute and was stopped.`
		);
	}

	return null;
}

/**
 * @param fault A fault.
 * @returns True when it is already placed in the formula, as the error of a nested node is.
 */
function isPlaced(fault: IFormulaFault): fault is IFormulaError {
	return Object.prototype.hasOwnProperty.call(fault, 'position');
}

/**
 * @param computed A value, or a fault.
 * @param position Where the node that computed it is.
 * @returns The value, or the fault placed at that node; a fault already placed keeps its own position.
 */
function placed(computed: FormulaComputed, position: IFormulaPosition): Evaluated {
	if (!isFormulaFault(computed)) {
		return computed;
	}

	if (isPlaced(computed)) {
		return computed;
	}

	return { code: computed.code, message: computed.message, position };
}

/**
 * @param node A number literal.
 * @returns Its value; a hundredth of it when written with a percent sign.
 */
function evaluateNumber(node: IFormulaNumberNode): FormulaComputed {
	const digits = parseDecimal(node.digits);

	if (digits === null) {
		return formulaFault(FormulaErrorCode.NUMBER_OUT_OF_RANGE, `"${node.digits}" is not a number.`);
	}

	if (node.percent) {
		return fittedNumber(decimalOf(digits.units, digits.scale + 2));
	}

	return fittedNumber(digits);
}

/**
 * @param node The path.
 * @param state The evaluator.
 * @returns The value the path holds, empty when the record holds nothing there.
 */
function evaluatePath(node: IFormulaPathNode, state: IEvaluationState): Evaluated {
	const read = readStoredPath(node.segments, state.schema, state.values, state.context.spend);

	if (read.ok === true) {
		return read.value;
	}

	const error: IFormulaError = { code: read.fault.code, message: read.fault.message, position: node.position };

	if (FIELD_FAULTS.includes(read.fault.code)) {
		error.path = read.path;
	}

	return error;
}

/**
 * @param node The prefix operation.
 * @param state The evaluator.
 * @returns Its value; empty for an empty operand.
 */
function evaluateUnary(node: IFormulaUnaryNode, state: IEvaluationState): Evaluated {
	const operand = evaluateNode(node.operand, state);

	if (isFormulaFault(operand)) {
		return operand;
	}

	if (node.operator === '-') {
		return placed(negateValue(operand), node.position);
	}

	const condition = conditionOf(operand, 'not');

	if (isFormulaFault(condition)) {
		return placed(condition, node.position);
	}

	if (condition === null) {
		return null;
	}

	return booleanValue(!condition);
}

/**
 * @param node One side of an `and` or `or`.
 * @param operator The operator.
 * @param state The evaluator.
 * @returns Yes, no or empty, or the error.
 */
function evaluateCondition(
	node: FormulaNode,
	operator: string,
	state: IEvaluationState
): boolean | null | IFormulaError {
	const value = evaluateNode(node, state);

	if (isFormulaFault(value)) {
		return value;
	}

	const condition = conditionOf(value, operator);

	if (isFormulaFault(condition)) {
		return { code: condition.code, message: condition.message, position: node.position };
	}

	return condition;
}

/**
 * `and` and `or` in three-valued logic: an empty side leaves the result empty unless the other side decides it, so
 * a condition over a field with nothing in it is never true by accident. The right side is not computed when the
 * left one decides.
 *
 * @param node The `and` or `or`.
 * @param state The evaluator.
 * @returns Yes, no or empty.
 */
function evaluateLogical(node: IFormulaBinaryNode, state: IEvaluationState): Evaluated {
	// `or` is decided by a side that is true, `and` by a side that is false.
	const deciding = node.operator === 'or';
	const left = evaluateCondition(node.left, node.operator, state);

	if (isFormulaFault(left)) {
		return left;
	}

	if (left === deciding) {
		return booleanValue(deciding);
	}

	const right = evaluateCondition(node.right, node.operator, state);

	if (isFormulaFault(right)) {
		return right;
	}

	if (right === deciding) {
		return booleanValue(deciding);
	}

	if (left === null || right === null) {
		return null;
	}

	return booleanValue(!deciding);
}

/**
 * @param node The binary operation.
 * @param state The evaluator.
 * @returns Its value.
 */
function evaluateBinary(node: IFormulaBinaryNode, state: IEvaluationState): Evaluated {
	if (node.operator === 'and' || node.operator === 'or') {
		return evaluateLogical(node, state);
	}

	const left = evaluateNode(node.left, state);

	if (isFormulaFault(left)) {
		return left;
	}

	const right = evaluateNode(node.right, state);

	if (isFormulaFault(right)) {
		return right;
	}

	switch (node.operator) {
		case '=':
		case '!=':
		case '<':
		case '<=':
		case '>':
		case '>=':
			return placed(compareValues(node.operator, left, right, state.context.spend), node.position);
		case '&':
			return placed(concatenateValues(left, right, state.context.spend), node.position);
		default:
			return placed(calculateValues(node.operator, left, right), node.position);
	}
}

/**
 * Runs a function of the catalogue. A function returns a fault for what it cannot compute; one that throws breaks
 * that contract, and its exception is turned into a fault so that it never reaches the evaluator's caller.
 *
 * @param name The function's name, for the fault.
 * @param run Runs the function.
 * @returns What the function returned, or the fault for an exception it threw.
 */
function guarded(name: string, run: () => FormulaComputed): FormulaComputed {
	try {
		return run();
	} catch {
		return formulaFault(
			FormulaErrorCode.FUNCTION_FAILED,
			`The function "${name}" failed while computing its result.`
		);
	}
}

/** The lists of one result already fitted, so that a list held in several places is walked once. */
type FittedLists = Map<IFormulaListValue, FormulaComputed>;

/**
 * @param name The function's name.
 * @returns The fault for a result that is not a value of the language.
 */
function notAValue(name: string): IFormulaFault {
	return formulaFault(
		FormulaErrorCode.FUNCTION_FAILED,
		`The function "${name}" returned something that is not a value.`
	);
}

/**
 * @param value A number or a duration.
 * @param decimal Its decimal.
 * @param fit Builds the value within the digits a formula carries.
 * @returns The value as it is when it fits, otherwise what `fit` makes of it: rounded, or the overflow fault.
 */
function fittedDecimal(
	value: FormulaValue,
	decimal: IDecimal,
	fit: (decimal: IDecimal) => FormulaComputed
): FormulaComputed {
	const withinScale = decimal.scale <= FORMULA_MAX_SCALE;
	const withinDigits = integerDigitCount(decimal) <= FORMULA_MAX_INTEGER_DIGITS;

	if (withinScale && withinDigits) {
		return value;
	}

	return fit(decimal);
}

/**
 * A list a function returns may hold itself, or share a list in several places, so its lists are walked at most
 * {@link FORMULA_MAX_DEPTH} deep, as deep as a formula nests, and each once.
 *
 * @param name The function's name, for the fault.
 * @param list A list the function returned, or one inside it.
 * @param lists The lists of the result already fitted.
 * @param depth How many lists it is inside.
 * @returns The list as it is when every value fits, a copy with its numbers rounded, or the first fault.
 */
function fittedList(name: string, list: IFormulaListValue, lists: FittedLists, depth: number): FormulaComputed {
	const known = lists.get(list);

	if (known !== undefined) {
		return known;
	}

	if (depth >= FORMULA_MAX_DEPTH) {
		return formulaFault(
			FormulaErrorCode.FUNCTION_FAILED,
			`The function "${name}" returned lists nested more than ${FORMULA_MAX_DEPTH} deep.`
		);
	}

	const items: FormulaValue[] = [];
	let changed = false;

	for (const item of list.items) {
		const fitted = fittedItem(name, item, lists, depth + 1);

		if (isFormulaFault(fitted)) {
			return fitted;
		}

		if (fitted !== item) {
			changed = true;
		}

		items.push(fitted);
	}

	let result: IFormulaListValue = list;

	if (changed) {
		result = listValue(items, list.element);
	}

	lists.set(list, result);

	return result;
}

/**
 * @param name The function's name, for the fault.
 * @param item A value of a list, empty or not.
 * @param lists The lists of the result already fitted.
 * @param depth How many lists it is inside.
 * @returns The value fitted, empty for an empty one.
 */
function fittedItem(name: string, item: FormulaValue, lists: FittedLists, depth: number): FormulaComputed {
	if (item === null) {
		return null;
	}

	return fittedValue(name, item, lists, depth);
}

/**
 * @param name The function's name, for the fault.
 * @param value A value the function returned, or one of its lists holds.
 * @param lists The lists of the result already fitted.
 * @param depth How many lists it is inside.
 * @returns The value as it is when it fits, the value rounded, or the fault for a value past the limits or for
 * something that is not a value of the language.
 */
function fittedValue(
	name: string,
	value: NonNullable<FormulaValue>,
	lists: FittedLists,
	depth: number
): FormulaComputed {
	switch (value.type) {
		case 'number':
			return fittedDecimal(value, value.value, fittedNumber);
		case 'duration':
			return fittedDecimal(value, value.seconds, fittedDuration);
		case 'text':
			if (value.value.length > FORMULA_MAX_TEXT_LENGTH) {
				return formulaTextTooLong();
			}

			return value;
		case 'list':
			return fittedList(name, value, lists, depth);
		// A record carries the values it was given, unread, as a record read from a field does: a value is checked
		// against the schema when a path reads it, so a field no formula reads is never refused.
		case 'record':
		case 'boolean':
		case 'date':
		case 'datetime':
			return value;
		default:
			return notAValue(name);
	}
}

/**
 * A feature function's result is held to the limits every result of the language keeps, as the operators refit
 * theirs, down to each value of its lists; a list or a value that fits comes out as it is.
 *
 * @param name The function's name, for the fault.
 * @param computed What the function returned.
 * @returns The result within the digits and the text length a formula carries, or the fault for a value past them
 * or for something that is not a value of the language.
 */
function fittedResult(name: string, computed: FormulaComputed): FormulaComputed {
	if (computed === null || isFormulaFault(computed)) {
		return computed;
	}

	return fittedValue(name, computed, new Map(), 0);
}

/**
 * @param name The function's name.
 * @param run Calls the function.
 * @returns What it returned: a built-in's result as it is, since every built-in fits its own, and a feature
 * function's result fitted; the fault for an exception either threw.
 */
function called(name: string, run: () => FormulaComputed): FormulaComputed {
	return guarded(name, () => {
		const computed = run();

		if (FORMULA_FUNCTIONS.has(name)) {
			return computed;
		}

		return fittedResult(name, computed);
	});
}

/**
 * @param node The call.
 * @param state The evaluator.
 * @returns The value the function computed, placed at the call when it faulted.
 */
function evaluateCall(node: IFormulaCallNode, state: IEvaluationState): Evaluated {
	const definition = resolveFormulaFunction(node.name, state.functions);

	if (definition === undefined) {
		return formulaError(FormulaErrorCode.UNKNOWN_FUNCTION, `There is no function "${node.name}".`, node.position);
	}

	const arityMismatch = formulaArityMismatch(definition, node.args.length);

	if (arityMismatch !== null) {
		return formulaError(FormulaErrorCode.ARGUMENT_COUNT, arityMismatch, node.position);
	}

	if (definition.lazy === true) {
		const args = node.args.map(
			(argument): FormulaArgument =>
				() =>
					evaluateNode(argument, state)
		);

		return placed(
			called(node.name, () => definition.evaluate(args, state.context)),
			node.position
		);
	}

	const values: FormulaValue[] = [];

	for (const argument of node.args) {
		const value = evaluateNode(argument, state);

		if (isFormulaFault(value)) {
			return value;
		}

		values.push(value);
	}

	const emptyArgument = values.includes(null);

	if (emptyArgument && definition.acceptsEmpty !== true) {
		return null;
	}

	return placed(
		called(node.name, () => definition.evaluate(values, state.context)),
		node.position
	);
}

/**
 * @param node Any node.
 * @param state The evaluator.
 * @returns Its value, by the node's kind.
 */
function evaluateNodeOfKind(node: FormulaNode, state: IEvaluationState): Evaluated {
	const position = node.position;

	switch (node.kind) {
		case 'number':
			return placed(evaluateNumber(node), position);
		case 'text':
			return textValue(node.value);
		case 'boolean':
			return booleanValue(node.value);
		case 'null':
			return null;
		case 'path':
			return evaluatePath(node, state);
		case 'unary':
			return evaluateUnary(node, state);
		case 'binary':
			return evaluateBinary(node, state);
		case 'call':
			return evaluateCall(node, state);
		default:
			return formulaError(
				FormulaErrorCode.UNEXPECTED_TOKEN,
				'This part of the formula is not understood.',
				position
			);
	}
}

/**
 * @param node Any node.
 * @param state The evaluator.
 * @returns Its value, one step taken from the budget.
 */
function evaluateNode(node: FormulaNode, state: IEvaluationState): Evaluated {
	// No formula the parser accepts is deeper than it is long; a deeper tree was built by hand and is refused before it
	// can exhaust the stack.
	if (state.depth >= FORMULA_MAX_LENGTH) {
		return formulaError(
			FormulaErrorCode.FORMULA_TOO_DEEP,
			'The formula is nested too deeply to compute.',
			node.position
		);
	}

	const spent = state.context.spend(1);

	if (spent !== null) {
		return placed(spent, node.position);
	}

	state.depth += 1;
	const value = evaluateNodeOfKind(node, state);
	state.depth -= 1;

	return value;
}

/**
 * @param today Today as the caller wrote it, or nothing.
 * @returns Its day number, today in UTC when it is left out, or null when it is not a date.
 */
function todayOf(today: string | undefined): number | null {
	if (today === undefined) {
		return dayNumberOfInstant(Date.now());
	}

	return parseIsoDate(today);
}

/**
 * Computes a formula over a record's values.
 *
 * Nothing is read but the values given, and nothing is written. Every node, every row of a list and every
 * `FORMULA_TEXT_CHARACTERS_PER_STEP` characters of text work take a step from the budget, so no formula runs longer
 * than its budget allows, and no text it reads or builds is longer than `FORMULA_MAX_TEXT_LENGTH`. An empty field
 * gives an empty value, which leaves the operations that use it empty; a division by zero, a stored value of the wrong
 * kind, a text that is too long or a spent budget stops the evaluation with an error at the part of the formula that
 * caused it.
 *
 * @param ast The formula, as {@link compileFormula} returns it.
 * @param values The record's values, by field key; referenced records and lines as nested objects and arrays.
 * @param options The schema, the functions, today and the budget.
 * @returns The value, or the error that stopped the evaluation.
 */
export function evaluateFormula(
	ast: FormulaNode,
	values: Readonly<Record<string, unknown>>,
	options: IFormulaEvaluationOptions
): FormulaOutcome<FormulaValue> {
	const today = todayOf(options.today);

	if (today === null) {
		return formulaFailure(
			formulaError(FormulaErrorCode.INVALID_ARGUMENT, 'Today must be given as a date written YYYY-MM-DD.', {
				start: 0,
				end: 0
			})
		);
	}

	const budget = options.budget ?? createFormulaStepBudget();
	const state: IEvaluationState = {
		schema: options.schema,
		functions: options.functions,
		values,
		context: { today, spend: (steps) => spendSteps(budget, steps) },
		depth: 0
	};
	const value = evaluateNode(ast, state);

	if (isFormulaFault(value)) {
		return formulaFailure(value);
	}

	return formulaSuccess(value);
}

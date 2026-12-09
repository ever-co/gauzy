import { FORMULA_MAX_LENGTH } from './formula.constants';
import {
	FormulaBinaryOperator,
	FormulaNode,
	IFormulaBinaryNode,
	IFormulaCallNode,
	IFormulaPathNode,
	IFormulaUnaryNode
} from './formula-ast';
import { FormulaErrorCode, FormulaOutcome, IFormulaError, IFormulaPosition, formulaSuccess } from './formula-error';
import {
	FormulaFunctionSignatures,
	IFormulaArgumentMismatch,
	formulaArityMismatch,
	isFormulaArgumentMismatch
} from './formula-function';
import {
	FORMULA_SCALAR_KINDS,
	FormulaScalarKind,
	FormulaType,
	FormulaTypes,
	IFormulaRecordType,
	describeFormulaType,
	formulaFieldType,
	isFormulaKind
} from './formula-type';
import { resolveFormulaFunction } from './functions';
import { parseFormula } from './parser';

/**
 * What a formula is checked against.
 */
export interface IFormulaCheckContext {
	/** The record the formula runs on: its fields, referenced records and lines fields. */
	schema: IFormulaRecordType;

	/**
	 * Functions a formula may call besides those of the language (`FORMULA_FUNCTIONS`), by lower-case name. A name of
	 * the language keeps its built-in meaning.
	 */
	functions?: FormulaFunctionSignatures;
}

/**
 * What the check found out about a formula that passed it.
 */
export interface IFormulaCheck {
	/** The type of the formula's result. */
	type: FormulaType;

	/** Every field path the formula reads, once each, in the order they first appear. */
	references: string[];
}

/** A formula that parsed and passed the check, ready to evaluate. */
export interface ICompiledFormula extends IFormulaCheck {
	ast: FormulaNode;
}

/** What the checker carries while it walks a formula. */
interface ICheckerState {
	readonly schema: IFormulaRecordType;
	readonly functions: FormulaFunctionSignatures | undefined;
	readonly errors: IFormulaError[];
	readonly references: Set<string>;
	depth: number;
}

/**
 * A type the walk computed, or null when the node is already reported, so that one mistake is reported once rather
 * than again by every node above it.
 */
type CheckedType = FormulaType | null;

/** The kinds that have an order. */
const ORDERED_KINDS: readonly FormulaScalarKind[] = ['number', 'text', 'date', 'datetime', 'duration'];

/** One combination an arithmetic operator accepts, and the kind of its result. */
interface IArithmeticRule {
	operator: FormulaBinaryOperator;
	left: FormulaScalarKind;
	right: FormulaScalarKind;
	result: FormulaScalarKind;
}

/** Every combination the arithmetic operators accept. */
const ARITHMETIC_RULES: readonly IArithmeticRule[] = [
	{ operator: '+', left: 'number', right: 'number', result: 'number' },
	{ operator: '+', left: 'duration', right: 'duration', result: 'duration' },
	{ operator: '+', left: 'datetime', right: 'duration', result: 'datetime' },
	{ operator: '+', left: 'duration', right: 'datetime', result: 'datetime' },
	{ operator: '-', left: 'number', right: 'number', result: 'number' },
	{ operator: '-', left: 'duration', right: 'duration', result: 'duration' },
	{ operator: '-', left: 'datetime', right: 'duration', result: 'datetime' },
	{ operator: '-', left: 'datetime', right: 'datetime', result: 'duration' },
	{ operator: '*', left: 'number', right: 'number', result: 'number' },
	{ operator: '*', left: 'duration', right: 'number', result: 'duration' },
	{ operator: '*', left: 'number', right: 'duration', result: 'duration' },
	{ operator: '/', left: 'number', right: 'number', result: 'number' },
	{ operator: '/', left: 'duration', right: 'number', result: 'duration' },
	{ operator: '/', left: 'duration', right: 'duration', result: 'number' }
];

/** The kinds an arithmetic operand may have. */
const ARITHMETIC_KINDS: readonly FormulaScalarKind[] = ['number', 'duration', 'datetime'];

/**
 * @param rule One accepted combination.
 * @param operator The operator of an operation.
 * @param left The type of its left side.
 * @param right The type of its right side.
 * @returns True when the operation is that combination.
 */
function appliesTo(
	rule: IArithmeticRule,
	operator: FormulaBinaryOperator,
	left: FormulaType,
	right: FormulaType
): boolean {
	const sameOperator = rule.operator === operator;
	const sameLeft = rule.left === left.kind;
	const sameRight = rule.right === right.kind;

	return sameOperator && sameLeft && sameRight;
}

/**
 * @param state The checker.
 * @param code Why the node is refused.
 * @param message A plain sentence saying what is wrong.
 * @param position The part of the formula at fault.
 * @param path The field path the error names, when it names one.
 * @returns Null, the type of a node that is reported.
 */
function report(
	state: ICheckerState,
	code: FormulaErrorCode,
	message: string,
	position: IFormulaPosition,
	path?: string
): null {
	const error: IFormulaError = { code, message, position };

	if (path !== undefined) {
		error.path = path;
	}

	state.errors.push(error);

	return null;
}

/**
 * @param current The type reached so far along a path.
 * @param segment The next segment.
 * @returns The type of the segment's field; read across the rows when the current type is a list of records. Null
 * when there is no such field.
 */
function stepInto(current: FormulaType, segment: string): FormulaType | null {
	if (current.kind === 'record') {
		return formulaFieldType(current, segment);
	}

	if (current.kind === 'list' && current.element.kind === 'record') {
		const field = formulaFieldType(current.element, segment);

		if (field === null) {
			return null;
		}

		return FormulaTypes.list(field);
	}

	return null;
}

/**
 * @param type The type of a field read across the rows of a list.
 * @returns True when each row holds several values of it, which would make a list of lists.
 */
function holdsListOnEachRow(type: FormulaType): boolean {
	return type.kind === 'list' && type.element.kind === 'list';
}

/**
 * @param node A path.
 * @param index The index of a segment.
 * @returns The path up to that segment, which an error names.
 */
function pathPrefix(node: IFormulaPathNode, index: number): string {
	return node.segments.slice(0, index + 1).join('.');
}

/**
 * Resolves a path through the schema: fields, referenced records, and fields read across the rows of a list.
 *
 * @param node The path.
 * @param state The checker.
 * @returns The type at the end of the path.
 */
function checkPath(node: IFormulaPathNode, state: ICheckerState): CheckedType {
	let current: FormulaType = state.schema;

	for (let index = 0; index < node.segments.length; index += 1) {
		const acrossRows = current.kind === 'list';
		const next = stepInto(current, node.segments[index]);

		if (next === null) {
			const walked = pathPrefix(node, index);

			return report(
				state,
				FormulaErrorCode.UNKNOWN_FIELD,
				`The field "${walked}" does not exist.`,
				node.position,
				walked
			);
		}

		if (acrossRows && holdsListOnEachRow(next)) {
			const walked = pathPrefix(node, index);

			return report(
				state,
				FormulaErrorCode.TYPE_MISMATCH,
				`The field "${walked}" holds several values on each row, which a formula cannot read across rows.`,
				node.position,
				walked
			);
		}

		current = next;
	}

	state.references.add(node.segments.join('.'));

	return current;
}

/**
 * @param node The unary operation.
 * @param state The checker.
 * @returns The type of its result.
 */
function checkUnary(node: IFormulaUnaryNode, state: ICheckerState): CheckedType {
	const operand = checkNode(node.operand, state);

	if (operand === null) {
		return null;
	}

	if (node.operator === 'not') {
		if (!isFormulaKind(operand, 'boolean', 'null')) {
			return report(
				state,
				FormulaErrorCode.TYPE_MISMATCH,
				`"not" needs a yes-or-no value, not ${describeFormulaType(operand)}.`,
				node.position
			);
		}

		return FormulaTypes.boolean;
	}

	if (!isFormulaKind(operand, 'number', 'duration', 'null')) {
		return report(
			state,
			FormulaErrorCode.TYPE_MISMATCH,
			`"-" needs a number or a duration, not ${describeFormulaType(operand)}.`,
			node.position
		);
	}

	return operand;
}

/**
 * @param node The `and` or `or`.
 * @param left The type of its left side.
 * @param right The type of its right side.
 * @param state The checker.
 * @returns Yes or no, or null when a side is not a condition.
 */
function checkLogical(
	node: IFormulaBinaryNode,
	left: FormulaType,
	right: FormulaType,
	state: ICheckerState
): CheckedType {
	const sides: Array<[FormulaType, FormulaNode]> = [
		[left, node.left],
		[right, node.right]
	];

	for (const [type, side] of sides) {
		if (!isFormulaKind(type, 'boolean', 'null')) {
			return report(
				state,
				FormulaErrorCode.TYPE_MISMATCH,
				`"${node.operator}" joins yes-or-no values, not ${describeFormulaType(type)}.`,
				side.position
			);
		}
	}

	return FormulaTypes.boolean;
}

/**
 * @param node The comparison.
 * @param left The type of its left side.
 * @param right The type of its right side.
 * @param state The checker.
 * @returns Yes or no, or null when the two sides cannot be compared.
 */
function checkComparison(
	node: IFormulaBinaryNode,
	left: FormulaType,
	right: FormulaType,
	state: ICheckerState
): CheckedType {
	const equality = node.operator === '=' || node.operator === '!=';
	let kinds = ORDERED_KINDS;

	if (equality) {
		kinds = FORMULA_SCALAR_KINDS;
	}

	const leftAccepted = isFormulaKind(left, ...kinds, 'null');
	const rightAccepted = isFormulaKind(right, ...kinds, 'null');
	const sidesAccepted = leftAccepted && rightAccepted;
	const anEmptySide = left.kind === 'null' || right.kind === 'null';
	const kindsAgree = anEmptySide || left.kind === right.kind;

	if (sidesAccepted && kindsAgree) {
		return FormulaTypes.boolean;
	}

	return report(
		state,
		FormulaErrorCode.TYPE_MISMATCH,
		`"${node.operator}" cannot compare ${describeFormulaType(left)} with ${describeFormulaType(right)}.`,
		node.position
	);
}

/**
 * @param node The `&`.
 * @param left The type of its left side.
 * @param right The type of its right side.
 * @param state The checker.
 * @returns Text, or null when a side is not a single value.
 */
function checkConcatenation(
	node: IFormulaBinaryNode,
	left: FormulaType,
	right: FormulaType,
	state: ICheckerState
): CheckedType {
	const sides: Array<[FormulaType, FormulaNode]> = [
		[left, node.left],
		[right, node.right]
	];

	for (const [type, side] of sides) {
		if (!isFormulaKind(type, ...FORMULA_SCALAR_KINDS, 'null')) {
			return report(
				state,
				FormulaErrorCode.TYPE_MISMATCH,
				`"&" joins single values, not ${describeFormulaType(type)}.`,
				side.position
			);
		}
	}

	return FormulaTypes.text;
}

/**
 * @param node The arithmetic operation.
 * @param left The type of its left side.
 * @param right The type of its right side.
 * @param state The checker.
 * @returns The type of the result: empty when a side is the literal `null`.
 */
function checkArithmetic(
	node: IFormulaBinaryNode,
	left: FormulaType,
	right: FormulaType,
	state: ICheckerState
): CheckedType {
	const rule = ARITHMETIC_RULES.find((candidate) => appliesTo(candidate, node.operator, left, right));

	if (rule !== undefined) {
		return { kind: rule.result };
	}

	const leftFits = isFormulaKind(left, ...ARITHMETIC_KINDS, 'null');
	const rightFits = isFormulaKind(right, ...ARITHMETIC_KINDS, 'null');
	const sidesFit = leftFits && rightFits;
	const anEmptySide = left.kind === 'null' || right.kind === 'null';

	if (sidesFit && anEmptySide) {
		return FormulaTypes.null;
	}

	return report(
		state,
		FormulaErrorCode.TYPE_MISMATCH,
		`"${node.operator}" cannot combine ${describeFormulaType(left)} with ${describeFormulaType(right)}.`,
		node.position
	);
}

/**
 * @param node The binary operation.
 * @param state The checker.
 * @returns The type of its result.
 */
function checkBinary(node: IFormulaBinaryNode, state: ICheckerState): CheckedType {
	const left = checkNode(node.left, state);
	const right = checkNode(node.right, state);

	if (left === null || right === null) {
		return null;
	}

	switch (node.operator) {
		case 'and':
		case 'or':
			return checkLogical(node, left, right, state);
		case '=':
		case '!=':
		case '<':
		case '<=':
		case '>':
		case '>=':
			return checkComparison(node, left, right, state);
		case '&':
			return checkConcatenation(node, left, right, state);
		default:
			return checkArithmetic(node, left, right, state);
	}
}

/**
 * @param node A call whose arguments do not fit its function.
 * @param mismatch Why they do not.
 * @returns The argument at fault, or the call when the arguments do not fit together.
 */
function mismatchedPart(node: IFormulaCallNode, mismatch: IFormulaArgumentMismatch): FormulaNode {
	if (mismatch.argument === null) {
		return node;
	}

	return node.args[mismatch.argument] ?? node;
}

/**
 * @param node The call.
 * @param state The checker.
 * @returns The type of its result.
 */
function checkCall(node: IFormulaCallNode, state: ICheckerState): CheckedType {
	const argumentTypes = node.args.map((argument) => checkNode(argument, state));
	const signature = resolveFormulaFunction(node.name, state.functions);

	if (signature === undefined) {
		return report(state, FormulaErrorCode.UNKNOWN_FUNCTION, `There is no function "${node.name}".`, node.position);
	}

	const arityMismatch = formulaArityMismatch(signature, node.args.length);

	if (arityMismatch !== null) {
		return report(state, FormulaErrorCode.ARGUMENT_COUNT, arityMismatch, node.position);
	}

	const known = argumentTypes.filter((type): type is FormulaType => type !== null);

	if (known.length !== argumentTypes.length) {
		return null;
	}

	const result = signature.resultType(known);

	if (isFormulaArgumentMismatch(result)) {
		return report(state, FormulaErrorCode.TYPE_MISMATCH, result.message, mismatchedPart(node, result).position);
	}

	return result;
}

/**
 * @param node Any node.
 * @param state The checker.
 * @returns The node's type.
 */
function checkNode(node: FormulaNode, state: ICheckerState): CheckedType {
	// No formula the parser accepts is deeper than it is long; a deeper tree was built by hand and is refused before it
	// can exhaust the stack.
	if (state.depth >= FORMULA_MAX_LENGTH) {
		return report(
			state,
			FormulaErrorCode.FORMULA_TOO_DEEP,
			'The formula is nested too deeply to check.',
			node.position
		);
	}

	state.depth += 1;
	const type = checkNodeOfKind(node, state);
	state.depth -= 1;

	return type;
}

/**
 * @param node Any node.
 * @param state The checker.
 * @returns The node's type, by the node's kind.
 */
function checkNodeOfKind(node: FormulaNode, state: ICheckerState): CheckedType {
	const position = node.position;

	switch (node.kind) {
		case 'number':
			return FormulaTypes.number;
		case 'text':
			return FormulaTypes.text;
		case 'boolean':
			return FormulaTypes.boolean;
		case 'null':
			return FormulaTypes.null;
		case 'path':
			return checkPath(node, state);
		case 'unary':
			return checkUnary(node, state);
		case 'binary':
			return checkBinary(node, state);
		case 'call':
			return checkCall(node, state);
		default:
			return report(
				state,
				FormulaErrorCode.UNEXPECTED_TOKEN,
				'This part of the formula is not understood.',
				position
			);
	}
}

/**
 * Checks a formula against the record it runs on and the functions it may call: every field exists, every operator
 * and function gets the kinds of value it needs.
 *
 * @param ast The parsed formula.
 * @param context The schema and the functions.
 * @returns The type of the result and the fields read, or every error found, each with its position.
 */
export function checkFormula(ast: FormulaNode, context: IFormulaCheckContext): FormulaOutcome<IFormulaCheck> {
	const state: ICheckerState = {
		schema: context.schema,
		functions: context.functions,
		errors: [],
		references: new Set(),
		depth: 0
	};
	const type = checkNode(ast, state);

	if (type === null || state.errors.length > 0) {
		return { ok: false, errors: state.errors };
	}

	return formulaSuccess({ type, references: [...state.references] });
}

/**
 * Parses and checks a formula.
 *
 * @param source The formula as its author wrote it.
 * @param context The schema and the functions.
 * @returns The formula ready to evaluate, or its errors.
 */
export function compileFormula(source: string, context: IFormulaCheckContext): FormulaOutcome<ICompiledFormula> {
	const parsed = parseFormula(source);

	if (parsed.ok === false) {
		return parsed;
	}

	const checked = checkFormula(parsed.value, context);

	if (checked.ok === false) {
		return checked;
	}

	return formulaSuccess({ ast: parsed.value, ...checked.value });
}

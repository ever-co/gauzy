import {
	FORMULA_DIGIT_LIMITS,
	FORMULA_MAX_DEPTH,
	FORMULA_MAX_INTEGER_DIGITS,
	FORMULA_MAX_SCALE,
	isFormulaKeyword
} from './formula.constants';
import { parseBoundedDecimal } from './decimal';
import { FormulaBinaryOperator, FormulaNode, IFormulaCallNode, IFormulaNumberNode } from './formula-ast';
import {
	FormulaErrorCode,
	FormulaOutcome,
	IFormulaFailure,
	IFormulaPosition,
	formulaError,
	formulaFailure,
	formulaSuccess
} from './formula-error';
import { FormulaTokenKind, IFormulaToken, tokenizeFormula } from './tokenizer';

/**
 * The grammar, from the loosest to the tightest binding:
 *
 * ```text
 * formula        = or END
 * or             = and { "or" and }
 * and            = not { "and" not }
 * not            = "not" not | comparison
 * comparison     = concatenation [ ( "=" | "!=" | "<" | "<=" | ">" | ">=" ) concatenation ]
 * concatenation  = additive { "&" additive }
 * additive       = multiplicative { ( "+" | "-" ) multiplicative }
 * multiplicative = negation { ( "*" | "/" ) negation }
 * negation       = "-" negation | primary
 * primary        = NUMBER | PERCENT | TEXT | "true" | "false" | "null" | "(" or ")"
 *                | WORD "(" [ or { "," or } ] ")" | WORD { "." WORD }
 * ```
 *
 * Keywords are matched whatever their letter case. A comparison takes two values only, so `a < b < c` is refused
 * rather than read in a way its author did not mean.
 */

/** Where the parser is in the token list. */
interface IParserState {
	readonly tokens: readonly IFormulaToken[];
	index: number;
	depth: number;
}

/** Parses one level of the grammar. */
type ParseLevel = (state: IParserState) => FormulaOutcome<FormulaNode>;

/** Reads the operator a level accepts from a token, or null when the token is not one. */
type OperatorReader = (token: IFormulaToken) => FormulaBinaryOperator | null;

/** The comparison operators, which take two values only. */
const COMPARISON_OPERATORS: readonly FormulaBinaryOperator[] = ['=', '!=', '<', '<=', '>', '>='];

/**
 * @param state The parser.
 * @returns The token the parser is on.
 */
function peek(state: IParserState): IFormulaToken {
	return state.tokens[state.index];
}

/**
 * @param state The parser.
 * @returns The token the parser was on; the parser moves past it, but never past the end.
 */
function advance(state: IParserState): IFormulaToken {
	const token = peek(state);

	if (token.kind !== FormulaTokenKind.END) {
		state.index += 1;
	}

	return token;
}

/**
 * @param token A token.
 * @param keyword A keyword in lower case.
 * @returns True when the token is that keyword, whatever its letter case.
 */
function isKeyword(token: IFormulaToken, keyword: string): boolean {
	return token.kind === FormulaTokenKind.WORD && token.text.toLowerCase() === keyword;
}

/**
 * @param token A token.
 * @param operators The operators a level accepts.
 * @returns The operator the token is, when the level accepts it.
 */
function readSymbol(token: IFormulaToken, operators: readonly FormulaBinaryOperator[]): FormulaBinaryOperator | null {
	if (token.kind !== FormulaTokenKind.OPERATOR) {
		return null;
	}

	const operator = operators.find((candidate) => candidate === token.text);

	return operator ?? null;
}

/**
 * @param keyword The keyword operator a level accepts.
 * @returns The reader of that keyword.
 */
function keywordReader(keyword: 'and' | 'or'): OperatorReader {
	return (token) => {
		if (isKeyword(token, keyword)) {
			return keyword;
		}

		return null;
	};
}

/**
 * @param operators The symbol operators a level accepts.
 * @returns The reader of those operators.
 */
function symbolReader(operators: readonly FormulaBinaryOperator[]): OperatorReader {
	return (token) => readSymbol(token, operators);
}

/**
 * @param first The position a node starts at.
 * @param last The position a node ends at.
 * @returns The position covering both.
 */
function span(first: IFormulaPosition, last: IFormulaPosition): IFormulaPosition {
	return { start: first.start, end: last.end };
}

/**
 * @param node A node.
 * @returns The part of the formula it takes, its parentheses included when it was written between some.
 */
function extentOf(node: FormulaNode): IFormulaPosition {
	return node.group ?? node.position;
}

/**
 * @param token The token that is not allowed where it is.
 * @returns The failure that names it.
 */
function unexpected(token: IFormulaToken): IFormulaFailure {
	if (token.kind === FormulaTokenKind.END) {
		return formulaFailure(
			formulaError(FormulaErrorCode.UNEXPECTED_TOKEN, 'The formula ends before it is complete.', token.position)
		);
	}

	return formulaFailure(
		formulaError(FormulaErrorCode.UNEXPECTED_TOKEN, `"${token.text}" is not expected here.`, token.position)
	);
}

/**
 * @param state The parser.
 * @param kind The token kind the grammar needs here.
 * @param message What is missing, said plainly.
 * @returns The token, consumed, or the failure saying what is missing.
 */
function expect(state: IParserState, kind: FormulaTokenKind, message: string): FormulaOutcome<IFormulaToken> {
	const token = peek(state);

	if (token.kind !== kind) {
		return formulaFailure(formulaError(FormulaErrorCode.UNEXPECTED_TOKEN, message, token.position));
	}

	return formulaSuccess(advance(state));
}

/**
 * Parses something nested one level deeper: a parenthesised formula, a call or an operand of a prefix operator.
 *
 * @param state The parser.
 * @param token The token that opens the nesting.
 * @param parse What to parse inside it.
 * @returns What was parsed, or the failure when the nesting is deeper than {@link FORMULA_MAX_DEPTH}.
 */
function nested<T>(state: IParserState, token: IFormulaToken, parse: () => FormulaOutcome<T>): FormulaOutcome<T> {
	if (state.depth >= FORMULA_MAX_DEPTH) {
		return formulaFailure(
			formulaError(
				FormulaErrorCode.FORMULA_TOO_DEEP,
				`Parentheses, functions and signs nest at most ${FORMULA_MAX_DEPTH} levels deep.`,
				token.position
			)
		);
	}

	state.depth += 1;
	const parsed = parse();
	state.depth -= 1;

	return parsed;
}

/**
 * Parses a level whose operator may repeat, left to right: `a - b - c` is `(a - b) - c`.
 *
 * @param state The parser.
 * @param readOperator The operators of the level.
 * @param parseOperand The next tighter level.
 * @returns The node, or the first failure.
 */
function parseChain(
	state: IParserState,
	readOperator: OperatorReader,
	parseOperand: ParseLevel
): FormulaOutcome<FormulaNode> {
	const first = parseOperand(state);

	if (first.ok === false) {
		return first;
	}

	let node = first.value;
	let operator = readOperator(peek(state));

	while (operator !== null) {
		advance(state);
		const right = parseOperand(state);

		if (right.ok === false) {
			return right;
		}

		node = {
			kind: 'binary',
			operator,
			left: node,
			right: right.value,
			position: span(extentOf(node), extentOf(right.value))
		};
		operator = readOperator(peek(state));
	}

	return formulaSuccess(node);
}

/**
 * @param token A number or percent token.
 * @returns The number node, or the failure when it has more digits than a formula carries.
 */
function parseNumber(token: IFormulaToken): FormulaOutcome<FormulaNode> {
	if (!parseBoundedDecimal(token.text, FORMULA_DIGIT_LIMITS).ok) {
		return formulaFailure(
			formulaError(
				FormulaErrorCode.NUMBER_OUT_OF_RANGE,
				`A number has at most ${FORMULA_MAX_INTEGER_DIGITS} digits before the decimal point and ${FORMULA_MAX_SCALE} after it.`,
				token.position
			)
		);
	}

	const node: IFormulaNumberNode = {
		kind: 'number',
		digits: token.text,
		percent: token.kind === FormulaTokenKind.PERCENT,
		position: token.position
	};

	return formulaSuccess(node);
}

/**
 * @param state The parser, on the opening parenthesis of a call.
 * @param name The token naming the function.
 * @returns The call node, or the first failure.
 */
function parseCall(state: IParserState, name: IFormulaToken): FormulaOutcome<FormulaNode> {
	return nested(state, name, () => {
		advance(state);
		const args: FormulaNode[] = [];

		if (peek(state).kind !== FormulaTokenKind.CLOSE_PAREN) {
			let more = true;

			while (more) {
				const argument = parseOr(state);

				if (argument.ok === false) {
					return argument;
				}

				args.push(argument.value);
				more = peek(state).kind === FormulaTokenKind.COMMA;

				if (more) {
					advance(state);
				}
			}
		}

		const close = expect(
			state,
			FormulaTokenKind.CLOSE_PAREN,
			`A closing parenthesis ")" is missing after the values of ${name.text}.`
		);

		if (close.ok === false) {
			return close;
		}

		const call: IFormulaCallNode = {
			kind: 'call',
			name: name.text.toLowerCase(),
			args,
			position: span(name.position, close.value.position)
		};

		return formulaSuccess(call);
	});
}

/**
 * @param state The parser, on the first word of a path or the name of a call.
 * @returns The path or call node, or the first failure.
 */
function parseReference(state: IParserState): FormulaOutcome<FormulaNode> {
	const first = advance(state);

	if (peek(state).kind === FormulaTokenKind.OPEN_PAREN) {
		return parseCall(state, first);
	}

	const segments = [first.text];
	let last = first;

	while (peek(state).kind === FormulaTokenKind.DOT) {
		advance(state);
		const segment = expect(state, FormulaTokenKind.WORD, 'A field name is expected after the dot.');

		if (segment.ok === false) {
			return segment;
		}

		segments.push(segment.value.text);
		last = segment.value;
	}

	if (peek(state).kind === FormulaTokenKind.OPEN_PAREN) {
		return formulaFailure(
			formulaError(
				FormulaErrorCode.UNEXPECTED_TOKEN,
				'Only a function name can be followed by "(".',
				peek(state).position
			)
		);
	}

	return formulaSuccess({ kind: 'path', segments, position: span(first.position, last.position) });
}

/**
 * @param state The parser, on a word.
 * @returns The literal a keyword stands for, the path or call a name starts, or the failure for a keyword operator
 * where a value is expected.
 */
function parseWord(state: IParserState): FormulaOutcome<FormulaNode> {
	const token = peek(state);
	const word = token.text.toLowerCase();

	if (word === 'true' || word === 'false') {
		advance(state);
		return formulaSuccess({ kind: 'boolean', value: word === 'true', position: token.position });
	}

	if (word === 'null') {
		advance(state);
		return formulaSuccess({ kind: 'null', position: token.position });
	}

	if (isFormulaKeyword(word)) {
		return unexpected(token);
	}

	return parseReference(state);
}

/**
 * @param state The parser, on an opening parenthesis.
 * @returns The formula inside the parentheses, or the first failure.
 */
function parseGroup(state: IParserState): FormulaOutcome<FormulaNode> {
	const open = advance(state);

	return nested(state, open, () => {
		const inner = parseOr(state);

		if (inner.ok === false) {
			return inner;
		}

		const close = expect(state, FormulaTokenKind.CLOSE_PAREN, 'A closing parenthesis ")" is missing.');

		if (close.ok === false) {
			return close;
		}

		return formulaSuccess({ ...inner.value, group: span(open.position, close.value.position) });
	});
}

/** The `primary` rule of the grammar. */
function parsePrimary(state: IParserState): FormulaOutcome<FormulaNode> {
	const token = peek(state);

	switch (token.kind) {
		case FormulaTokenKind.NUMBER:
		case FormulaTokenKind.PERCENT:
			advance(state);
			return parseNumber(token);
		case FormulaTokenKind.TEXT:
			advance(state);
			return formulaSuccess({ kind: 'text', value: token.text, position: token.position });
		case FormulaTokenKind.WORD:
			return parseWord(state);
		case FormulaTokenKind.OPEN_PAREN:
			return parseGroup(state);
		default:
			return unexpected(token);
	}
}

/** The `negation` rule of the grammar. */
function parseNegation(state: IParserState): FormulaOutcome<FormulaNode> {
	const token = peek(state);

	if (readSymbol(token, ['-']) === null) {
		return parsePrimary(state);
	}

	advance(state);
	const operand = nested(state, token, () => parseNegation(state));

	if (operand.ok === false) {
		return operand;
	}

	return formulaSuccess({
		kind: 'unary',
		operator: '-',
		operand: operand.value,
		position: span(token.position, extentOf(operand.value))
	});
}

/** The `multiplicative` rule of the grammar. */
function parseMultiplicative(state: IParserState): FormulaOutcome<FormulaNode> {
	return parseChain(state, symbolReader(['*', '/']), parseNegation);
}

/** The `additive` rule of the grammar. */
function parseAdditive(state: IParserState): FormulaOutcome<FormulaNode> {
	return parseChain(state, symbolReader(['+', '-']), parseMultiplicative);
}

/** The `concatenation` rule of the grammar. */
function parseConcatenation(state: IParserState): FormulaOutcome<FormulaNode> {
	return parseChain(state, symbolReader(['&']), parseAdditive);
}

/** The `comparison` rule of the grammar. */
function parseComparison(state: IParserState): FormulaOutcome<FormulaNode> {
	const left = parseConcatenation(state);

	if (left.ok === false) {
		return left;
	}

	const operator = readSymbol(peek(state), COMPARISON_OPERATORS);

	if (operator === null) {
		return left;
	}

	advance(state);
	const right = parseConcatenation(state);

	if (right.ok === false) {
		return right;
	}

	const following = peek(state);

	if (readSymbol(following, COMPARISON_OPERATORS) !== null) {
		return formulaFailure(
			formulaError(
				FormulaErrorCode.CHAINED_COMPARISON,
				'A comparison takes two values; write "a < b and b < c" to compare three.',
				following.position
			)
		);
	}

	return formulaSuccess({
		kind: 'binary',
		operator,
		left: left.value,
		right: right.value,
		position: span(extentOf(left.value), extentOf(right.value))
	});
}

/** The `not` rule of the grammar. */
function parseNot(state: IParserState): FormulaOutcome<FormulaNode> {
	const token = peek(state);

	if (!isKeyword(token, 'not')) {
		return parseComparison(state);
	}

	advance(state);
	const operand = nested(state, token, () => parseNot(state));

	if (operand.ok === false) {
		return operand;
	}

	return formulaSuccess({
		kind: 'unary',
		operator: 'not',
		operand: operand.value,
		position: span(token.position, extentOf(operand.value))
	});
}

/** The `and` rule of the grammar. */
function parseAnd(state: IParserState): FormulaOutcome<FormulaNode> {
	return parseChain(state, keywordReader('and'), parseNot);
}

/** The `or` rule of the grammar. */
function parseOr(state: IParserState): FormulaOutcome<FormulaNode> {
	return parseChain(state, keywordReader('or'), parseAnd);
}

/**
 * Parses tokens into a formula.
 *
 * @param tokens The tokens of {@link tokenizeFormula}, ending with `END`.
 * @returns The formula, or the first error with its position.
 */
export function parseFormulaTokens(tokens: readonly IFormulaToken[]): FormulaOutcome<FormulaNode> {
	const state: IParserState = { tokens, index: 0, depth: 0 };
	const first = peek(state);

	if (first.kind === FormulaTokenKind.END) {
		return formulaFailure(formulaError(FormulaErrorCode.EMPTY_FORMULA, 'The formula is empty.', first.position));
	}

	const formula = parseOr(state);

	if (formula.ok === false) {
		return formula;
	}

	const trailing = peek(state);

	if (trailing.kind !== FormulaTokenKind.END) {
		return unexpected(trailing);
	}

	return formula;
}

/**
 * Parses a formula.
 *
 * @param source The formula as its author wrote it.
 * @returns The formula, or the first error with its position.
 */
export function parseFormula(source: string): FormulaOutcome<FormulaNode> {
	const tokens = tokenizeFormula(source);

	if (tokens.ok === false) {
		return tokens;
	}

	return parseFormulaTokens(tokens.value);
}

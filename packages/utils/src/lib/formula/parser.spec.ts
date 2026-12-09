import { FORMULA_MAX_DEPTH } from './formula.constants';
import { FormulaNode, IFormulaNumberNode } from './formula-ast';
import { FormulaErrorCode, FormulaOutcome, IFormulaError } from './formula-error';
import { parseFormula } from './parser';

/**
 * @param node A number node.
 * @returns The number as written.
 */
function showNumber(node: IFormulaNumberNode): string {
	if (node.percent) {
		return `${node.digits}%`;
	}

	return node.digits;
}

/**
 * @param node A parsed formula.
 * @returns The formula written with every grouping made explicit, so a test reads the tree at a glance.
 */
function show(node: FormulaNode): string {
	switch (node.kind) {
		case 'number':
			return showNumber(node);
		case 'text':
			return JSON.stringify(node.value);
		case 'boolean':
			return String(node.value);
		case 'null':
			return 'null';
		case 'path':
			return node.segments.join('.');
		case 'call':
			return `${node.name}(${node.args.map(show).join(', ')})`;
		case 'unary':
			return `(${node.operator} ${show(node.operand)})`;
		case 'binary':
			return `(${show(node.left)} ${node.operator} ${show(node.right)})`;
	}
}

/**
 * @param source A formula expected to parse.
 * @returns The parsed formula.
 */
function parsed(source: string): FormulaNode {
	const outcome = parseFormula(source);

	if (outcome.ok === false) {
		throw new Error(`Expected a formula, got ${JSON.stringify(outcome.errors)}`);
	}

	return outcome.value;
}

/**
 * @param outcome A parser outcome expected to fail.
 * @returns Its one error.
 */
function errorOf(outcome: FormulaOutcome<FormulaNode>): IFormulaError {
	if (outcome.ok === true) {
		throw new Error(`Expected an error, got ${show(outcome.value)}`);
	}

	return outcome.errors[0];
}

describe('parseFormula', () => {
	it('reads every literal', () => {
		expect(parsed('12.50')).toEqual({
			kind: 'number',
			digits: '12.50',
			percent: false,
			position: { start: 0, end: 5 }
		});
		expect(parsed('10%')).toEqual({ kind: 'number', digits: '10', percent: true, position: { start: 0, end: 3 } });
		expect(parsed('"North"')).toEqual({ kind: 'text', value: 'North', position: { start: 0, end: 7 } });
		expect(parsed('TRUE')).toEqual({ kind: 'boolean', value: true, position: { start: 0, end: 4 } });
		expect(parsed('false')).toEqual({ kind: 'boolean', value: false, position: { start: 0, end: 5 } });
		expect(parsed('Null')).toEqual({ kind: 'null', position: { start: 0, end: 4 } });
	});

	it('reads a dotted path, spanning all of it', () => {
		expect(parsed('customer.organization.name')).toEqual({
			kind: 'path',
			segments: ['customer', 'organization', 'name'],
			position: { start: 0, end: 26 }
		});
		// Keywords are segments after a dot: a field of a related record may be called anything.
		expect(show(parsed('user.not'))).toBe('user.not');
	});

	it('reads a call, with its name in lower case and its arguments in order', () => {
		expect(parsed('ROUND(a, 2)')).toEqual({
			kind: 'call',
			name: 'round',
			args: [
				{ kind: 'path', segments: ['a'], position: { start: 6, end: 7 } },
				{ kind: 'number', digits: '2', percent: false, position: { start: 9, end: 10 } }
			],
			position: { start: 0, end: 11 }
		});
		expect(show(parsed('today()'))).toBe('today()');
		expect(show(parsed('if(a > 1, max(b, c), -d)'))).toBe('if((a > 1), max(b, c), (- d))');
	});

	it('binds the operators from the tightest to the loosest', () => {
		expect(show(parsed('a + b * c'))).toBe('(a + (b * c))');
		expect(show(parsed('-a * b'))).toBe('((- a) * b)');
		expect(show(parsed('a & b + c'))).toBe('(a & (b + c))');
		expect(show(parsed('a & b = c'))).toBe('((a & b) = c)');
		expect(show(parsed('not a = b'))).toBe('(not (a = b))');
		expect(show(parsed('a or b and c'))).toBe('(a or (b and c))');
		expect(show(parsed('not a and b'))).toBe('((not a) and b)');
		expect(show(parsed('(a + b) * c'))).toBe('((a + b) * c)');
	});

	it('keeps the parentheses of a group in the span of the nodes around it, and the inner span on the group', () => {
		const negated = parsed('-(true)');

		expect(negated.position).toEqual({ start: 0, end: 7 });
		expect(negated.kind === 'unary' && negated.operand).toEqual({
			kind: 'boolean',
			value: true,
			position: { start: 2, end: 6 },
			group: { start: 1, end: 7 }
		});
		expect(parsed('(a + b) * c').position).toEqual({ start: 0, end: 11 });
		expect(parsed('a = ((b))').position).toEqual({ start: 0, end: 9 });
		expect(parsed('not (a)').position).toEqual({ start: 0, end: 7 });
	});

	it('reads a chain of one level left to right', () => {
		expect(show(parsed('a - b - c'))).toBe('((a - b) - c)');
		expect(show(parsed('a / b * c'))).toBe('((a / b) * c)');
		expect(show(parsed('a OR b Or c'))).toBe('((a or b) or c)');
	});

	it('reads every comparison operator', () => {
		for (const operator of ['=', '!=', '<', '<=', '>', '>=']) {
			expect(show(parsed(`a ${operator} 1`))).toBe(`(a ${operator} 1)`);
		}
	});

	it('refuses a chained comparison instead of guessing what it means', () => {
		expect(errorOf(parseFormula('1 < a < 3'))).toEqual({
			code: FormulaErrorCode.CHAINED_COMPARISON,
			message: 'A comparison takes two values; write "a < b and b < c" to compare three.',
			position: { start: 6, end: 7 }
		});
	});

	it('refuses an empty formula', () => {
		expect(errorOf(parseFormula('  '))).toEqual({
			code: FormulaErrorCode.EMPTY_FORMULA,
			message: 'The formula is empty.',
			position: { start: 2, end: 2 }
		});
	});

	it('names the token that is out of place, and the end when the formula stops early', () => {
		expect(errorOf(parseFormula('a +'))).toEqual({
			code: FormulaErrorCode.UNEXPECTED_TOKEN,
			message: 'The formula ends before it is complete.',
			position: { start: 3, end: 3 }
		});
		expect(errorOf(parseFormula('a b'))).toMatchObject({
			message: '"b" is not expected here.',
			position: { start: 2, end: 3 }
		});
		expect(errorOf(parseFormula('a and or b'))).toMatchObject({ message: '"or" is not expected here.' });
		expect(errorOf(parseFormula(', a'))).toMatchObject({ position: { start: 0, end: 1 } });
	});

	it('says which parenthesis or name is missing', () => {
		expect(errorOf(parseFormula('(a + b'))).toMatchObject({
			code: FormulaErrorCode.UNEXPECTED_TOKEN,
			message: 'A closing parenthesis ")" is missing.'
		});
		expect(errorOf(parseFormula('round(a, 2'))).toMatchObject({
			message: 'A closing parenthesis ")" is missing after the values of round.'
		});
		expect(errorOf(parseFormula('customer.'))).toMatchObject({
			message: 'A field name is expected after the dot.'
		});
		expect(errorOf(parseFormula('customer.name(1)'))).toMatchObject({
			message: 'Only a function name can be followed by "(".',
			position: { start: 13, end: 14 }
		});
	});

	it('refuses a number with more digits than a formula carries, ignoring zeroes that carry none', () => {
		expect(show(parsed(`${'9'.repeat(30)}.${'9'.repeat(18)}`))).toBe(`${'9'.repeat(30)}.${'9'.repeat(18)}`);
		expect(show(parsed(`000${'9'.repeat(30)}.5${'0'.repeat(30)}`))).toBe(`000${'9'.repeat(30)}.5${'0'.repeat(30)}`);
		expect(errorOf(parseFormula('1'.repeat(31)))).toEqual({
			code: FormulaErrorCode.NUMBER_OUT_OF_RANGE,
			message: 'A number has at most 30 digits before the decimal point and 18 after it.',
			position: { start: 0, end: 31 }
		});
		expect(errorOf(parseFormula(`0.${'1'.repeat(19)}`)).code).toBe(FormulaErrorCode.NUMBER_OUT_OF_RANGE);
	});

	it('lets parentheses, calls and signs nest to the limit and no further', () => {
		const deepest = `${'('.repeat(FORMULA_MAX_DEPTH)}1${')'.repeat(FORMULA_MAX_DEPTH)}`;
		const tooDeep = `${'('.repeat(FORMULA_MAX_DEPTH + 1)}1${')'.repeat(FORMULA_MAX_DEPTH + 1)}`;

		expect(show(parsed(deepest))).toBe('1');
		expect(errorOf(parseFormula(tooDeep))).toEqual({
			code: FormulaErrorCode.FORMULA_TOO_DEEP,
			message: 'Parentheses, functions and signs nest at most 32 levels deep.',
			position: { start: FORMULA_MAX_DEPTH, end: FORMULA_MAX_DEPTH + 1 }
		});
		expect(
			errorOf(parseFormula(`${'abs('.repeat(FORMULA_MAX_DEPTH + 1)}1${')'.repeat(FORMULA_MAX_DEPTH + 1)}`)).code
		).toBe(FormulaErrorCode.FORMULA_TOO_DEEP);
		expect(errorOf(parseFormula(`${'-'.repeat(FORMULA_MAX_DEPTH + 1)}1`)).code).toBe(
			FormulaErrorCode.FORMULA_TOO_DEEP
		);
		expect(errorOf(parseFormula(`${'not '.repeat(FORMULA_MAX_DEPTH + 1)}true`)).code).toBe(
			FormulaErrorCode.FORMULA_TOO_DEEP
		);
	});

	it('does not count a long chain of operators as nesting', () => {
		const sum = Array.from({ length: 200 }, (_, index) => `f${index}`).join(' + ');

		expect(parseFormula(sum).ok).toBe(true);
	});

	it('passes a tokenizer error through unchanged', () => {
		expect(errorOf(parseFormula('a = "open')).code).toBe(FormulaErrorCode.UNTERMINATED_TEXT);
	});
});

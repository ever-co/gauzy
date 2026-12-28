import { FORMULA_FUNCTION_FAMILIES } from '@gauzy/contracts';
import { FormulaErrorCode, IFormulaError } from './formula-error';
import { FormulaNode } from './formula-ast';
import { FormulaFunction, FormulaFunctions } from './formula-function';
import { FormulaTypes } from './formula-type';
import { FormulaPlainValue, formulaValueToPlain, numberValue } from './formula-value';
import { createFormulaStepBudget, evaluateFormula } from './evaluator';
import { FORMULA_FUNCTIONS, createFormulaFunctions } from './functions';
import { parseFormula } from './parser';
import { compileFormula } from './type-checker';

/** A row of the lines field, also the type of the line a user picked. */
const line = FormulaTypes.record({ quantity: FormulaTypes.number, hours: FormulaTypes.duration });

const schema = FormulaTypes.record({
	amount: FormulaTypes.number,
	discount: FormulaTypes.number,
	done: FormulaTypes.boolean,
	unknown: FormulaTypes.boolean,
	title: FormulaTypes.text,
	due: FormulaTypes.date,
	at: FormulaTypes.datetime,
	tracked: FormulaTypes.duration,
	tags: FormulaTypes.list(FormulaTypes.text),
	numbers: FormulaTypes.list(FormulaTypes.number),
	durations: FormulaTypes.list(FormulaTypes.duration),
	customer: FormulaTypes.record({ name: FormulaTypes.text }),
	lines: FormulaTypes.list(line),
	selected_line: line,
	matrix: FormulaTypes.list(FormulaTypes.list(FormulaTypes.number)),
	row: FormulaTypes.list(FormulaTypes.number)
});

/** Marie's order. */
const values = {
	amount: '120.50',
	done: true,
	title: '  Spring Order  ',
	due: '2026-11-29',
	at: '2026-11-29T23:30:00Z',
	tracked: 5400,
	tags: ['vip', 'north'],
	numbers: [3, null, '1.5'],
	durations: [3600, 1800],
	customer: { name: 'Acme' },
	lines: [
		{ quantity: '2', hours: 3600 },
		{ quantity: 3, hours: null }
	]
};

/** The day the cases run on. */
const today = '2026-11-29';

/**
 * @param source A formula expected to compile.
 * @param functions The catalogue it is compiled with.
 * @returns Its tree.
 */
function astOf(source: string, functions: FormulaFunctions = FORMULA_FUNCTIONS): FormulaNode {
	const compiled = compileFormula(source, { schema, functions });

	if (compiled.ok === false) {
		throw new Error(`Expected a formula, got ${JSON.stringify(compiled.errors)}`);
	}

	return compiled.value.ast;
}

/**
 * @param source A formula expected to compile and compute.
 * @param record The record's values.
 * @returns The computed value in its plain form.
 */
function run(source: string, record: Record<string, unknown> = values): FormulaPlainValue {
	const compiled = compileFormula(source, { schema });

	if (compiled.ok === false) {
		throw new Error(`Expected a formula, got ${JSON.stringify(compiled.errors)}`);
	}

	const outcome = evaluateFormula(compiled.value.ast, record, { schema, today });

	if (outcome.ok === false) {
		throw new Error(`Expected a value, got ${JSON.stringify(outcome.errors)}`);
	}

	return formulaValueToPlain(outcome.value);
}

/**
 * @param source A formula expected to compile and then stop.
 * @param record The record's values.
 * @returns The error that stopped it.
 */
function failureOf(source: string, record: Record<string, unknown> = values): IFormulaError {
	const compiled = compileFormula(source, { schema });

	if (compiled.ok === false) {
		throw new Error(`Expected a formula, got ${JSON.stringify(compiled.errors)}`);
	}

	const outcome = evaluateFormula(compiled.value.ast, record, { schema, today });

	if (outcome.ok === true) {
		throw new Error(`Expected an error, got ${JSON.stringify(formulaValueToPlain(outcome.value))}`);
	}

	return outcome.errors[0];
}

/**
 * @param source A formula the type checker must refuse.
 * @returns The first error.
 */
function refusalOf(source: string): IFormulaError {
	const compiled = compileFormula(source, { schema });

	if (compiled.ok === true) {
		throw new Error('Expected the formula to be refused');
	}

	return compiled.errors[0];
}

describe('formula functions', () => {
	it('are the functions the contracts list, in the same order', () => {
		expect([...FORMULA_FUNCTIONS.keys()]).toEqual(Object.values(FORMULA_FUNCTION_FAMILIES).flat());
	});

	describe('if', () => {
		it('takes the branch its condition picks, and the other one for an empty condition', () => {
			expect(run('if(amount > 100, "big", "small")')).toBe('big');
			expect(run('IF(amount > 1000, "big", "small")')).toBe('small');
			expect(run('if(unknown, 1, 2)')).toBe('2');
		});

		it('computes only the branch it takes', () => {
			expect(run('if(discount > 0, amount / discount, amount)', { ...values, discount: 0 })).toBe('120.5');
		});

		it('types its result as its branches, an empty one taking the other one', () => {
			const compiled = compileFormula('if(done, null, amount)', { schema });

			expect(compiled.ok && compiled.value.type).toEqual(FormulaTypes.number);
			expect(run('if(done, null, amount)')).toBeNull();
		});

		it('refuses a condition that is not yes or no, and branches of two kinds', () => {
			expect(refusalOf('if(amount, 1, 2)')).toMatchObject({
				code: FormulaErrorCode.TYPE_MISMATCH,
				message: 'if needs a yes-or-no value as its first value, not a number.'
			});
			expect(refusalOf('if(done, 1, "a")').message).toBe(
				'The two results of if must be of one kind; here a number and a text.'
			);
		});
	});

	describe('coalesce', () => {
		it('gives the first value that is not empty, computing no further', () => {
			expect(run('coalesce(discount, amount)')).toBe('120.5');
			expect(run('coalesce(discount, amount / 0)', { discount: 5 })).toBe('5');
			expect(run('coalesce(discount, null)')).toBeNull();
		});

		it('refuses values of two kinds and a single value', () => {
			expect(refusalOf('coalesce(amount, "a")').message).toBe(
				'The values of coalesce must be of one kind; here a number and a text.'
			);
			expect(refusalOf('coalesce(amount)').code).toBe(FormulaErrorCode.ARGUMENT_COUNT);
		});
	});

	describe('is_blank', () => {
		it('is true when nothing is there, and false for a value, even zero or no', () => {
			expect(run('is_blank(discount)')).toBe(true);
			expect(run('is_blank(title)', { title: '' })).toBe(true);
			expect(run('is_blank(tags)', { tags: [] })).toBe(true);
			expect(run('is_blank(title)', { title: ' ' })).toBe(false);
			expect(run('is_blank(amount)', { amount: 0 })).toBe(false);
			expect(run('is_blank(done)', { done: false })).toBe(false);
			expect(run('is_blank(customer)')).toBe(false);
		});
	});

	describe('abs', () => {
		it('takes the absolute value of a number and a duration', () => {
			expect(run('abs(-2.5)')).toBe('2.5');
			expect(run('abs(-tracked)')).toBe('5400');
			expect(refusalOf('abs(title)').message).toBe(
				'abs needs a number or a duration as its first value, not a text.'
			);
		});
	});

	describe('round, round_up, round_down', () => {
		it('rounds half away from zero, to a whole number or to a multiple of the step', () => {
			expect(run('round(2.5)')).toBe('3');
			expect(run('round(-2.5)')).toBe('-3');
			expect(run('round(2.345, 0.01)')).toBe('2.35');
			expect(run('round(12.4, 5)')).toBe('10');
			expect(run('round(13, 5)')).toBe('15');
			expect(run('round(discount)')).toBeNull();
		});

		it('rounds up toward positive infinity and down toward negative infinity', () => {
			expect(run('round_up(2.1)')).toBe('3');
			expect(run('round_up(-2.9)')).toBe('-2');
			expect(run('round_up(2.01, 0.05)')).toBe('2.05');
			expect(run('round_down(2.9)')).toBe('2');
			expect(run('round_down(-2.1)')).toBe('-3');
			expect(run('round_down(2.09, 0.05)')).toBe('2.05');
		});

		it('stops at a step that is not above zero', () => {
			expect(failureOf('round(1, 0)')).toMatchObject({
				code: FormulaErrorCode.INVALID_ARGUMENT,
				message: 'The step of round must be above zero.'
			});
			expect(failureOf('round_up(1, -1)').message).toBe('The step of round_up must be above zero.');
		});
	});

	describe('min, max', () => {
		it('take the least and the greatest of several values of one kind', () => {
			expect(run('min(3, 1, 2)')).toBe('1');
			expect(run('max(3, 1, 2)')).toBe('3');
			expect(run('min("b", "a")')).toBe('a');
			expect(run('max(due, add_days(due, 1))')).toBe('2026-11-30');
			expect(run('min(1, discount)')).toBeNull();
		});

		it('take the least and the greatest of one list, skipping its empty values', () => {
			expect(run('min(numbers)')).toBe('1.5');
			expect(run('max(numbers)')).toBe('3');
			expect(run('max(lines.quantity)')).toBe('3');
			expect(run('min(tags)')).toBe('north');
			expect(run('min(numbers)', { numbers: [] })).toBeNull();
		});

		it('refuse values of two kinds, a single value that is not a list, and a list without an order', () => {
			expect(refusalOf('min(1, "a")').code).toBe(FormulaErrorCode.TYPE_MISMATCH);
			expect(refusalOf('max(amount)').message).toBe(
				'max needs a list of numbers, texts, dates, dates and times or durations as its first value, not a number.'
			);
			expect(refusalOf('max(done, done)').code).toBe(FormulaErrorCode.TYPE_MISMATCH);
		});
	});

	describe('text functions', () => {
		it('len counts characters, not code units', () => {
			expect(run('len("Marie")')).toBe('5');
			expect(run('len("a😀")')).toBe('2');
			expect(run('len(title)')).toBe('16');
		});

		it('lower, upper and trim', () => {
			expect(run('lower("ACME Ltd")')).toBe('acme ltd');
			expect(run('upper("acme")')).toBe('ACME');
			expect(run('trim(title)')).toBe('Spring Order');
		});

		it('left and right take characters from either end', () => {
			expect(run('left("Marie", 3)')).toBe('Mar');
			expect(run('right("Marie", 2)')).toBe('ie');
			expect(run('left("ab", 10)')).toBe('ab');
			expect(run('right("ab", 0)')).toBe('');
			expect(run('left("😀a", 1)')).toBe('😀');
		});

		it('left and right stop at a count that is not a whole number of zero or more', () => {
			expect(failureOf('left("ab", 1.5)')).toMatchObject({
				code: FormulaErrorCode.INVALID_ARGUMENT,
				message: 'The count of left must be a whole number.'
			});
			expect(failureOf('right("ab", -1)').message).toBe('The count of right must be zero or more.');
		});

		it('contains finds a part of a text, or a value in a list', () => {
			expect(run('contains("buyer+wholesale@example.com", "+wholesale")')).toBe(true);
			expect(run('contains(customer.name, "cm")')).toBe(true);
			expect(run('contains(tags, "vip")')).toBe(true);
			expect(run('contains(tags, "clearance")')).toBe(false);
			expect(run('contains(numbers, 1.50)')).toBe(true);
		});

		it('contains refuses a list of records or of lists, which it could only ever answer no for', () => {
			expect(refusalOf('contains(lines, selected_line)')).toEqual({
				code: FormulaErrorCode.TYPE_MISMATCH,
				message: 'contains looks for a single value in a list, so it cannot search a list of record.',
				position: { start: 0, end: 30 }
			});
			expect(refusalOf('contains(matrix, row)')).toMatchObject({
				code: FormulaErrorCode.TYPE_MISMATCH,
				message: 'contains looks for a single value in a list, so it cannot search a list of list of number.',
				position: { start: 0, end: 21 }
			});
		});

		it('contains stops at a record or a list it is asked to find, when the formula was not checked', () => {
			const parsed = parseFormula('contains(numbers, row)');

			if (parsed.ok === false) {
				throw new Error(JSON.stringify(parsed.errors));
			}

			const outcome = evaluateFormula(parsed.value, { numbers: [1], row: [1] }, { schema, today });

			expect(outcome.ok === false && outcome.errors[0]).toEqual({
				code: FormulaErrorCode.TYPE_MISMATCH,
				message: 'contains looks for a single value in a list, not a list.',
				position: { start: 0, end: 22 }
			});
		});

		it('contains refuses a value of another kind than the list holds', () => {
			expect(refusalOf('contains(tags, 1)').message).toBe(
				'contains needs a text as its second value, not a number.'
			);
			expect(refusalOf('contains(1, "a")').message).toBe(
				'contains needs a text or a list as its first value, not a number.'
			);
		});

		it('starts_with and ends_with compare the text as it is', () => {
			expect(run('starts_with("SKU-1", "SKU")')).toBe(true);
			expect(run('starts_with("SKU-1", "sku")')).toBe(false);
			expect(run('ends_with("report.pdf", ".pdf")')).toBe(true);
		});

		it('len, left and right count characters as Array.from does, a lone surrogate as one', () => {
			// Pairs of surrogates (the emoji), a lone high and a lone low surrogate, and a high one before a pair.
			const title = 'a😀b\uD800c\uDC00\uD800😀';
			const characters = Array.from(title);

			expect(characters).toHaveLength(8);
			expect(run('len(title)', { title })).toBe('8');
			expect(run('right("a😀", 1)')).toBe('😀');

			for (let count = 0; count <= characters.length + 1; count += 1) {
				const last = characters.slice(Math.max(0, characters.length - count));

				expect(run(`left(title, ${count})`, { title })).toBe(characters.slice(0, count).join(''));
				expect(run(`right(title, ${count})`, { title })).toBe(last.join(''));
			}
		});

		it('upper and lower stop at a change of case that makes the text longer than the limit', () => {
			expect(failureOf('upper(title)', { title: 'ß'.repeat(40_000) })).toEqual({
				code: FormulaErrorCode.TEXT_TOO_LONG,
				message: 'A text holds at most 65536 UTF-16 code units.',
				position: { start: 0, end: 12 }
			});
			expect(failureOf('lower(title)', { title: 'İ'.repeat(40_000) }).code).toBe(FormulaErrorCode.TEXT_TOO_LONG);
			expect(run('upper(title)', { title: 'ß'.repeat(30_000) })).toBe('SS'.repeat(30_000));
		});

		it('upper, lower and trim pay for the text they read before they change it', () => {
			const title = 'ß'.repeat(65_536);

			for (const source of ['upper(title)', 'lower(title)', 'trim(title)']) {
				// Two nodes, then 65 steps for the characters read: a budget of 50 stops the call before the text changes.
				const spent = evaluateFormula(
					astOf(source),
					{ title },
					{ schema, today, budget: createFormulaStepBudget(50) }
				);

				expect(spent.ok === false && spent.errors[0].code).toBe(FormulaErrorCode.STEP_BUDGET_EXCEEDED);
			}

			expect(failureOf('upper(title)', { title }).code).toBe(FormulaErrorCode.TEXT_TOO_LONG);
		});

		it('take a step for every thousand characters they read or write', () => {
			const title = 'x'.repeat(30_000);
			// The nodes of the call, and a step per thousand characters: read, or read and written for a new text.
			const costs: Array<[string, number]> = [
				['len(title)', 2 + 30],
				['left(title, 1)', 3 + 30],
				['right(title, 1)', 3 + 30],
				['upper(title)', 2 + 60],
				['lower(title)', 2 + 60],
				['trim(title)', 2 + 60],
				['contains(title, "y")', 3 + 30],
				['starts_with(title, "y")', 3 + 30],
				['ends_with(title, "y")', 3 + 30]
			];

			for (const [source, steps] of costs) {
				const ast = astOf(source);
				const within = evaluateFormula(
					ast,
					{ title },
					{ schema, today, budget: createFormulaStepBudget(steps) }
				);
				const spent = evaluateFormula(
					ast,
					{ title },
					{ schema, today, budget: createFormulaStepBudget(steps - 1) }
				);

				expect(within.ok).toBe(true);
				expect(spent.ok === false && spent.errors[0].code).toBe(FormulaErrorCode.STEP_BUDGET_EXCEEDED);
			}
		});
	});

	describe('date functions', () => {
		it('today is the day the evaluation is given', () => {
			expect(run('today()')).toBe('2026-11-29');
			expect(run('due = today()')).toBe(true);
		});

		it('date builds a day of the calendar and refuses one that is not', () => {
			expect(run('date(2024, 2, 29)')).toBe('2024-02-29');
			expect(failureOf('date(2026, 2, 29)')).toMatchObject({
				code: FormulaErrorCode.INVALID_DATE,
				message: 'There is no day 2026-2-29 in the calendar.'
			});
			expect(failureOf('date(2026, 1.5, 1)').code).toBe(FormulaErrorCode.INVALID_DATE);
		});

		it('year, month and day read a date, and a date and time in UTC', () => {
			expect(run('year(due) & "/" & month(due) & "/" & day(due)')).toBe('2026/11/29');
			expect(run('day(at)')).toBe('29');
		});

		it('add_days and add_months move a date, a month end staying a month end', () => {
			expect(run('add_days(due, 3)')).toBe('2026-12-02');
			expect(run('add_days(due, -29)')).toBe('2026-10-31');
			expect(run('add_months(date(2026, 1, 31), 1)')).toBe('2026-02-28');
			expect(run('add_months(due, -12)')).toBe('2025-11-29');
		});

		it('add_days and add_months stop at a count that is not whole and at a date outside the calendar', () => {
			expect(failureOf('add_days(due, 1.5)').message).toBe('The count of add_days must be a whole number.');
			expect(failureOf('add_days(date(9999, 12, 31), 1)')).toMatchObject({
				code: FormulaErrorCode.INVALID_DATE,
				message: 'The result is a date outside the years 1 to 9999.'
			});
			expect(failureOf('add_months(due, 100000)').code).toBe(FormulaErrorCode.INVALID_DATE);
		});

		it('days_between, months_between and years_between count from the first date to the second', () => {
			expect(run('days_between(date(2026, 1, 1), due)')).toBe('332');
			expect(run('days_between(due, date(2026, 1, 1))')).toBe('-332');
			expect(run('months_between(date(2026, 1, 15), date(2026, 3, 14))')).toBe('1');
			expect(run('years_between(date(1990, 6, 1), due)')).toBe('36');
			expect(run('years_between(due, date(1990, 6, 1))')).toBe('-36');
			expect(run('years_between(due, add_days(due, 1))')).toBe('0');
		});
	});

	describe('duration functions', () => {
		it('hours and minutes make a duration, to_hours and to_minutes measure one', () => {
			expect(run('hours(1.5)')).toBe('5400');
			expect(run('minutes(90) = tracked')).toBe(true);
			expect(run('to_hours(tracked)')).toBe('1.5');
			expect(run('to_minutes(tracked)')).toBe('90');
			expect(run('to_hours(tracked) * 40')).toBe('60');
			expect(refusalOf('to_hours(amount)').message).toBe(
				'to_hours needs a duration as its first value, not a number.'
			);
		});
	});

	describe('list functions', () => {
		it('sum totals the values that are not empty, and is zero for none, of the list kind', () => {
			expect(run('sum(lines.quantity)')).toBe('5');
			expect(run('sum(numbers)')).toBe('4.5');
			expect(run('sum(numbers)', { numbers: [] })).toBe('0');
			expect(run('to_hours(sum(lines.hours))')).toBe('1');
			expect(run('to_hours(sum(durations))', { durations: [] })).toBe('0');
			expect(refusalOf('sum(tags)').message).toBe(
				'sum needs a list of numbers or durations as its first value, not a list of text.'
			);
		});

		it('count counts the values that are not empty', () => {
			expect(run('count(tags)')).toBe('2');
			expect(run('count(numbers)')).toBe('2');
			expect(run('count(lines)')).toBe('2');
			expect(refusalOf('count(amount)').message).toBe('count needs a list as its first value, not a number.');
		});

		it('take the literal null as every other function does, and give an empty result for it', () => {
			for (const source of ['count(null)', 'sum(null)', 'average(null)', 'min(null)', 'max(null)']) {
				expect(run(source)).toBeNull();
			}

			expect(run('count(null) + 1')).toBeNull();
			expect(run('if(done, sum(null), 1)')).toBeNull();
			expect(run('count(tags)', { tags: [] })).toBe('0');
			expect(refusalOf('count(amount)').message).toBe('count needs a list as its first value, not a number.');
		});

		it('average divides the total by the count of values that are not empty, and is empty for none', () => {
			expect(run('average(lines.quantity)')).toBe('2.5');
			expect(run('average(numbers)')).toBe('2.25');
			expect(run('average(durations)')).toBe('2700');
			expect(run('average(numbers)', { numbers: [null] })).toBeNull();
		});

		it('contains takes a step per value it searches', () => {
			const tags = Array.from({ length: 30 }, (_, index) => `tag-${index}`);
			const ast = astOf('contains(tags, "missing")');

			expect(evaluateFormula(ast, { tags }, { schema, budget: createFormulaStepBudget(63) }).ok).toBe(true);

			const spent = evaluateFormula(ast, { tags }, { schema, budget: createFormulaStepBudget(62) });

			expect(spent.ok === false && spent.errors[0].code).toBe(FormulaErrorCode.STEP_BUDGET_EXCEEDED);
		});

		it('contains, min and max take a step for every thousand characters of two texts they compare', () => {
			const tags = Array.from({ length: 30 }, (_, index) => `${'x'.repeat(2000)}${index}`);
			const costs: Array<[string, string[], number]> = [
				// Three nodes, thirty steps to read the list and thirty to search it, and two per tag compared.
				['contains(tags, "y")', tags, 63 + 30 * 2],
				// The first tag is the part, so the search stops there without comparing a long text.
				['contains(tags, "y")', ['y', ...tags.slice(1)], 63],
				// Two nodes, sixty steps for the list, and four for each of the 29 comparisons of two tags.
				['max(tags)', tags, 62 + 29 * 4]
			];

			for (const [source, record, steps] of costs) {
				const ast = astOf(source);
				const within = evaluateFormula(
					ast,
					{ tags: record },
					{ schema, budget: createFormulaStepBudget(steps) }
				);
				const spent = evaluateFormula(
					ast,
					{ tags: record },
					{ schema, budget: createFormulaStepBudget(steps - 1) }
				);

				expect(within.ok).toBe(true);
				expect(spent.ok === false && spent.errors[0].code).toBe(FormulaErrorCode.STEP_BUDGET_EXCEEDED);
			}
		});

		it('takes a step per value from the budget', () => {
			const tags = Array.from({ length: 30 }, (_, index) => `tag-${index}`);
			const ast = astOf('count(tags)');

			expect(evaluateFormula(ast, { tags }, { schema, budget: createFormulaStepBudget(62) }).ok).toBe(true);

			const spent = evaluateFormula(ast, { tags }, { schema, budget: createFormulaStepBudget(61) });

			expect(spent.ok === false && spent.errors[0].code).toBe(FormulaErrorCode.STEP_BUDGET_EXCEEDED);
		});
	});

	describe('a formula the type checker never saw', () => {
		/**
		 * @param source A formula, parsed and not checked.
		 * @param record The record's values.
		 * @returns The error that stopped it, or its plain value.
		 */
		function uncheckedRun(
			source: string,
			record: Record<string, unknown> = values
		): IFormulaError | FormulaPlainValue {
			const parsed = parseFormula(source);

			if (parsed.ok === false) {
				throw new Error(JSON.stringify(parsed.errors));
			}

			const outcome = evaluateFormula(parsed.value, record, { schema, today });

			if (outcome.ok === false) {
				return outcome.errors[0];
			}

			return formulaValueToPlain(outcome.value);
		}

		it('reads the kind of each value a built-in function is given', () => {
			expect(uncheckedRun('len(123)')).toEqual({
				code: FormulaErrorCode.TYPE_MISMATCH,
				message: 'len needs a text as its first value, not a number.',
				position: { start: 0, end: 8 }
			});
			expect(uncheckedRun('len("123")')).toBe('3');
			expect(uncheckedRun('len(null)')).toBeNull();
			expect(uncheckedRun('round("2.5")')).toMatchObject({
				message: 'round needs a number as its first value, not a text.'
			});
		});

		it('refuses a list function given something else than its list', () => {
			expect(uncheckedRun('sum(5)')).toMatchObject({
				code: FormulaErrorCode.TYPE_MISMATCH,
				message: 'sum needs a list of numbers or durations as its first value, not a number.'
			});
			expect(uncheckedRun('average(tags)')).toMatchObject({ code: FormulaErrorCode.TYPE_MISMATCH });
			expect(uncheckedRun('count(5)')).toMatchObject({
				message: 'count needs a list as its first value, not a number.'
			});
			expect(uncheckedRun('max(tags)')).toBe('vip');
			expect(uncheckedRun('max(customer)')).toMatchObject({ code: FormulaErrorCode.TYPE_MISMATCH });
			expect(uncheckedRun('min(1, "a")')).toMatchObject({
				message: 'min needs a number as its second value, not a text.'
			});
		});

		it('names the kinds min and max can order when a value has no order', () => {
			const ordered = 'a number or a text or a date or a date and time or a duration';

			expect(uncheckedRun('min(true, false)')).toEqual({
				code: FormulaErrorCode.TYPE_MISMATCH,
				message: `min needs ${ordered} as its first value, not a yes-or-no value.`,
				position: { start: 0, end: 16 }
			});
			expect(uncheckedRun('max(1, done)')).toMatchObject({
				message: 'max needs a number as its second value, not a yes-or-no value.'
			});
			expect(refusalOf('min(true, false)').message).toBe(
				`min needs ${ordered} as its first value, not a yes-or-no value.`
			);
		});

		it('refuses contains over a list of lists or a value that is not a text, and still searches an empty list', () => {
			expect(uncheckedRun('contains(matrix, 1)', { matrix: [[1]] })).toEqual({
				code: FormulaErrorCode.TYPE_MISMATCH,
				message: 'contains looks for a single value in a list, so it cannot search a list of list of number.',
				position: { start: 0, end: 19 }
			});
			expect(uncheckedRun('contains(row, 1)', { row: [] })).toBe(false);
			expect(uncheckedRun('contains(1, "a")')).toMatchObject({
				message: 'contains needs a text or a list as its first value, not a number.'
			});
			expect(uncheckedRun('contains("a", 1)')).toMatchObject({
				message: 'contains needs a text as its second value, not a number.'
			});
		});

		it('refuses contains of a value of another kind than the list holds, as the type checker does', () => {
			expect(uncheckedRun('contains(numbers, "1")', { numbers: [1] })).toEqual({
				code: FormulaErrorCode.TYPE_MISMATCH,
				message: 'contains needs a number as its second value, not a text.',
				position: { start: 0, end: 22 }
			});
			expect(uncheckedRun('contains(numbers, "1")', { numbers: [] })).toMatchObject({
				code: FormulaErrorCode.TYPE_MISMATCH
			});
			expect(uncheckedRun('contains(numbers, 1)', { numbers: [1] })).toBe(true);
			expect(uncheckedRun('contains(numbers, null)', { numbers: [1] })).toBeNull();
			expect(uncheckedRun('contains(row, 1)', { row: [] })).toBe(false);
		});
	});

	describe('the catalogue', () => {
		it('holds every function of the language, each by its lower-case name', () => {
			expect([...FORMULA_FUNCTIONS.keys()]).toEqual([
				'if',
				'coalesce',
				'is_blank',
				'abs',
				'round',
				'round_up',
				'round_down',
				'min',
				'max',
				'len',
				'lower',
				'upper',
				'trim',
				'left',
				'right',
				'contains',
				'starts_with',
				'ends_with',
				'today',
				'date',
				'year',
				'month',
				'day',
				'add_days',
				'add_months',
				'days_between',
				'months_between',
				'years_between',
				'hours',
				'minutes',
				'to_hours',
				'to_minutes',
				'sum',
				'count',
				'average'
			]);
		});

		it('keeps a name of the language built in, whatever functions the caller passes', () => {
			const fake: FormulaFunction = {
				name: 'round',
				minArguments: 0,
				maxArguments: 0,
				resultType: () => FormulaTypes.text,
				evaluate: () => numberValue({ units: BigInt(99), scale: 0 })
			};
			const functions = new Map([['round', fake]]);
			const compiled = compileFormula('round(1.4)', { schema, functions });
			const outcome = evaluateFormula(astOf('round(1.4)'), {}, { schema, functions });

			expect(compiled.ok && compiled.value.type).toEqual(FormulaTypes.number);
			expect(outcome.ok === true && formulaValueToPlain(outcome.value)).toBe('1');
		});

		it('keeps every built-in function as it is, whatever a feature does with its catalogue', () => {
			const round = createFormulaFunctions().get('round') as { minArguments: number };

			expect(() => {
				round.minArguments = 2;
			}).toThrow(TypeError);
			expect(round.minArguments).toBe(1);
			expect(compileFormula('round(1)', { schema }).ok).toBe(true);
			expect([...FORMULA_FUNCTIONS.values()].every((definition) => Object.isFrozen(definition))).toBe(true);
		});

		it('takes a feature function beside them, and refuses one that takes a name already used', () => {
			const bonus: FormulaFunction = {
				name: 'bonus',
				minArguments: 0,
				maxArguments: 0,
				resultType: () => FormulaTypes.number,
				evaluate: () => numberValue({ units: BigInt(50), scale: 0 })
			};
			const functions = createFormulaFunctions([bonus]);
			const outcome = evaluateFormula(astOf('bonus() + round(1.4)', functions), {}, { schema, functions });

			expect(outcome.ok === true && formulaValueToPlain(outcome.value)).toBe('51');
			expect(() => createFormulaFunctions([{ ...bonus, name: 'round' }])).toThrow(
				'The formula function "round" is defined twice.'
			);
		});
	});
});

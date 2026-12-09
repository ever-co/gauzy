import { FORMULA_DEFAULT_STEP_BUDGET, FORMULA_MAX_LENGTH, FORMULA_MAX_TEXT_LENGTH } from './formula.constants';
import { FormulaNode } from './formula-ast';
import {
	FormulaErrorCode,
	FormulaOutcome,
	IFormulaError,
	IFormulaFault,
	formulaFault,
	isFormulaFault
} from './formula-error';
import { FormulaFunction, FormulaFunctions } from './formula-function';
import { FormulaTypes } from './formula-type';
import {
	FormulaPlainValue,
	FormulaValue,
	IFormulaRecordValue,
	booleanValue,
	formulaValueToPlain,
	listValue,
	numberValue,
	textValue
} from './formula-value';
import { IFormulaEvaluationOptions, createFormulaStepBudget, evaluateFormula } from './evaluator';
import { parseFormula } from './parser';
import { readStoredPath } from './stored-values';
import { compileFormula } from './type-checker';

const schema = FormulaTypes.record({
	amount: FormulaTypes.number,
	discount: FormulaTypes.number,
	first_name: FormulaTypes.text,
	middle_name: FormulaTypes.text,
	done: FormulaTypes.boolean,
	unknown: FormulaTypes.boolean,
	due: FormulaTypes.date,
	started_at: FormulaTypes.datetime,
	ended_at: FormulaTypes.datetime,
	tracked: FormulaTypes.duration,
	tags: FormulaTypes.list(FormulaTypes.text),
	customer: FormulaTypes.record({
		name: FormulaTypes.text,
		region: FormulaTypes.record({ code: FormulaTypes.text })
	}),
	lines: FormulaTypes.list(
		FormulaTypes.record({
			quantity: FormulaTypes.number,
			product: FormulaTypes.record({ name: FormulaTypes.text })
		})
	)
});

/** Marie's order, the record most cases run on. */
const values = {
	amount: '120.50',
	discount: 20,
	first_name: 'Marie',
	done: true,
	due: '2026-11-29',
	started_at: '2026-11-29T09:00:00Z',
	ended_at: new Date('2026-11-29T10:30:00Z'),
	tracked: 3600,
	tags: ['vip', 'north'],
	customer: { name: 'Acme', region: { code: 'N' } },
	lines: [
		{ quantity: '2', product: { name: 'Widget' } },
		{ quantity: 3, product: { name: 'Gadget' } }
	]
};

/** Functions for the call cases. */
const twice: FormulaFunction = {
	name: 'twice',
	minArguments: 1,
	maxArguments: 1,
	resultType: () => FormulaTypes.number,
	evaluate: ([value]) => {
		if (value === null || value.type !== 'number') {
			return formulaFault(FormulaErrorCode.TYPE_MISMATCH, 'twice needs a number.');
		}

		return numberValue({ units: value.value.units * BigInt(2), scale: value.value.scale });
	}
};
const blank: FormulaFunction = {
	name: 'blank',
	minArguments: 1,
	maxArguments: 1,
	acceptsEmpty: true,
	resultType: () => FormulaTypes.boolean,
	evaluate: ([value]) => booleanValue(value === null)
};
const pick: FormulaFunction = {
	name: 'pick',
	lazy: true,
	minArguments: 2,
	maxArguments: 2,
	resultType: ([value]) => value,
	evaluate: ([first, second]) => {
		const value = first();

		if (value !== null) {
			return value;
		}

		return second();
	}
};
const refuse: FormulaFunction = {
	name: 'refuse',
	minArguments: 0,
	maxArguments: 0,
	resultType: () => FormulaTypes.number,
	evaluate: () => formulaFault(FormulaErrorCode.INVALID_ARGUMENT, 'refuse never computes.')
};
const functions = new Map([twice, blank, pick, refuse].map((definition) => [definition.name, definition]));

/**
 * @param lazy Whether the function is lazy.
 * @param result What it returns.
 * @returns A catalogue holding one feature function, `feature()`, that returns the result as it is.
 */
function featureReturning(lazy: boolean, result: FormulaValue): FormulaFunctions {
	const base = { name: 'feature', minArguments: 0, maxArguments: 0, resultType: () => FormulaTypes.null };
	let feature: FormulaFunction = { ...base, evaluate: () => result };

	if (lazy) {
		feature = { ...base, lazy: true, evaluate: () => result };
	}

	return new Map([['feature', feature]]);
}

/**
 * @param source A formula.
 * @returns Its tree, checked against the schema; the test fails when it does not compile.
 */
function compiled(source: string): FormulaNode {
	const outcome = compileFormula(source, { schema, functions });

	if (outcome.ok === false) {
		throw new Error(`Expected a formula, got ${JSON.stringify(outcome.errors)}`);
	}

	return outcome.value.ast;
}

/**
 * @param source A formula expected to compute.
 * @param record The record's values.
 * @param options What else the evaluation is given.
 * @returns The computed value in its plain form.
 */
function run(
	source: string,
	record: Record<string, unknown> = values,
	options: Partial<IFormulaEvaluationOptions> = {}
): FormulaPlainValue {
	const outcome = evaluateFormula(compiled(source), record, { schema, functions, ...options });

	if (outcome.ok === false) {
		throw new Error(`Expected a value, got ${JSON.stringify(outcome.errors)}`);
	}

	return formulaValueToPlain(outcome.value);
}

/**
 * @param ast A formula.
 * @param record The record's values.
 * @param options What else the evaluation is given.
 * @returns The error that stopped it.
 */
function failureOf(
	ast: FormulaNode,
	record: Record<string, unknown> = values,
	options: Partial<IFormulaEvaluationOptions> = {}
): IFormulaError {
	const outcome = evaluateFormula(ast, record, { schema, functions, ...options });

	if (outcome.ok === true) {
		throw new Error(`Expected an error, got ${JSON.stringify(formulaValueToPlain(outcome.value))}`);
	}

	return outcome.errors[0];
}

/**
 * @param source A formula.
 * @returns Its tree, unchecked, for the cases the type checker would have refused.
 */
function unchecked(source: string): FormulaNode {
	const outcome = parseFormula(source);

	if (outcome.ok === false) {
		throw new Error(`Expected a formula, got ${JSON.stringify(outcome.errors)}`);
	}

	return outcome.value;
}

describe('evaluateFormula', () => {
	describe('literals and exact decimals', () => {
		it('computes each literal', () => {
			expect(run('12.50')).toBe('12.5');
			expect(run('10%')).toBe('0.1');
			expect(run('12.5%')).toBe('0.125');
			expect(run('"North"')).toBe('North');
			expect(run('true')).toBe(true);
			expect(run('null')).toBeNull();
		});

		it('adds tenths exactly and divides at eighteen digits, half away from zero', () => {
			expect(run('0.1 + 0.2')).toBe('0.3');
			expect(run('0.1 + 0.2 = 0.3')).toBe(true);
			expect(run('1 / 3')).toBe('0.333333333333333333');
			expect(run('2 / 3')).toBe('0.666666666666666667');
			expect(run('-2 / 3')).toBe('-0.666666666666666667');
			expect(run('10 / 4')).toBe('2.5');
			expect(run('amount * 1.1')).toBe('132.55');
			expect(run('0.000000001 * 0.0000000015')).toBe('0.000000000000000002');
		});

		it('stops at a division by zero, at the division', () => {
			expect(failureOf(compiled('amount / (discount - 20)'))).toEqual({
				code: FormulaErrorCode.DIVISION_BY_ZERO,
				message: 'The formula divides by zero.',
				position: { start: 0, end: 24 }
			});
		});

		it('stops at a result with more digits than a formula carries', () => {
			expect(failureOf(compiled(`${'9'.repeat(30)} * 10`))).toMatchObject({
				code: FormulaErrorCode.NUMBER_OVERFLOW,
				message: 'A result has at most 30 digits before the decimal point.',
				position: { start: 0, end: 35 }
			});
		});
	});

	describe('prefix operators', () => {
		it('negates a number and a duration, and leaves an empty value empty', () => {
			expect(run('-amount')).toBe('-120.5');
			expect(run('-tracked')).toBe('-3600');
			expect(run('-discount', { discount: null })).toBeNull();
		});

		it('negates a condition, and leaves an unknown one unknown', () => {
			expect(run('not done')).toBe(false);
			expect(run('not unknown')).toBeNull();
		});
	});

	describe('and, or', () => {
		it('follows three-valued logic, so an empty side never makes a condition true by accident', () => {
			const cases: Array<[string, boolean | null]> = [
				['done and done', true],
				['done and unknown', null],
				['not done and unknown', false],
				['unknown and not done', false],
				['unknown or done', true],
				['unknown or not done', null],
				['not done or not done', false],
				['unknown and unknown', null]
			];

			for (const [source, expected] of cases) {
				expect([source, run(source)]).toEqual([source, expected]);
			}
		});

		it('does not compute the right side when the left one decides', () => {
			expect(run('not done and amount / 0 = 1')).toBe(false);
			expect(run('done or amount / 0 = 1')).toBe(true);
			expect(failureOf(compiled('done and amount / 0 = 1')).code).toBe(FormulaErrorCode.DIVISION_BY_ZERO);
		});
	});

	describe('comparisons', () => {
		it('compares numbers by value, whatever their scale', () => {
			expect(run('amount = 120.5')).toBe(true);
			expect(run('amount != 120.500')).toBe(false);
			expect(run('amount > 120.49')).toBe(true);
			expect(run('amount >= 120.5')).toBe(true);
			expect(run('amount < 120.5')).toBe(false);
			expect(run('amount <= 120.5')).toBe(true);
		});

		it('compares texts exactly, dates, instants, durations and yes-or-no values', () => {
			expect(run('first_name = "Marie"')).toBe(true);
			expect(run('first_name = "marie"')).toBe(false);
			expect(run('customer.name < "B"')).toBe(true);
			expect(run('due = due')).toBe(true);
			expect(run('started_at < ended_at')).toBe(true);
			expect(run('tracked > tracked / 2')).toBe(true);
			expect(run('done = true')).toBe(true);
		});

		it('leaves a comparison with an empty value empty', () => {
			expect(run('amount > 5', { amount: null })).toBeNull();
			expect(run('first_name = null')).toBeNull();
		});
	});

	describe('&', () => {
		it('joins single values as text, an empty one adding nothing', () => {
			expect(run('first_name & " " & middle_name & "/" & amount')).toBe('Marie /120.5');
			expect(run('due & " " & started_at & " " & tracked & " " & done')).toBe(
				'2026-11-29 2026-11-29T09:00:00.000Z 3600 true'
			);
		});
	});

	describe('long texts', () => {
		/** A field with a one-letter name, so that a formula within the length limit can read it hundreds of times. */
		const textSchema = FormulaTypes.record({ n: FormulaTypes.text, notes: FormulaTypes.list(FormulaTypes.text) });

		/**
		 * @param source A formula over the text fields.
		 * @param record Their values.
		 * @param budget The step budget.
		 * @returns What the evaluation gave.
		 */
		function evaluateText(
			source: string,
			record: Record<string, unknown>,
			budget = createFormulaStepBudget()
		): FormulaOutcome<FormulaValue> {
			const outcome = compileFormula(source, { schema: textSchema });

			if (outcome.ok === false) {
				throw new Error(`Expected a formula, got ${JSON.stringify(outcome.errors)}`);
			}

			return evaluateFormula(outcome.value.ast, record, { schema: textSchema, budget });
		}

		it('stops a field joined with itself hundreds of times at the text limit, without building the text', () => {
			const source = `len(${Array.from({ length: 400 }, () => 'n').join('&')})`;

			expect(source.length).toBeLessThanOrEqual(FORMULA_MAX_LENGTH);

			// A field of 100 KB is refused as it is read.
			const huge = evaluateText(source, { n: 'x'.repeat(100_000) });

			expect(huge.ok === false && huge.errors[0]).toEqual({
				code: FormulaErrorCode.TEXT_TOO_LONG,
				message: 'The field "n" holds more than 65536 UTF-16 code units.',
				position: { start: 4, end: 5 },
				path: 'n'
			});

			// A field at the limit is read, and the first join, which would pass it, stops before the text is built.
			const full = evaluateText(source, { n: 'x'.repeat(FORMULA_MAX_TEXT_LENGTH) });

			expect(full.ok === false && full.errors[0]).toEqual({
				code: FormulaErrorCode.TEXT_TOO_LONG,
				message: 'A text holds at most 65536 UTF-16 code units.',
				position: { start: 4, end: 7 }
			});

			// A field of a thousand characters is joined 64 times; the join of the 66th copy would pass the limit.
			const budget = createFormulaStepBudget();
			const short = evaluateText(source, { n: 'x'.repeat(1000) }, budget);

			expect(short.ok === false && short.errors[0]).toEqual({
				code: FormulaErrorCode.TEXT_TOO_LONG,
				message: 'A text holds at most 65536 UTF-16 code units.',
				position: { start: 4, end: 135 }
			});
			// 400 nodes on the way down, 66 reads, and 2 + 3 + … + 65 steps for the characters of the joins built.
			expect(budget.used).toBe(2610);
		});

		it('joins texts up to the limit, and stops at a join one character longer', () => {
			const almost = 'x'.repeat(FORMULA_MAX_TEXT_LENGTH - 1);
			const joined = evaluateText('n & "y"', { n: almost });

			expect(joined.ok === true && joined.value).toEqual(textValue(`${almost}y`));

			const counted = evaluateText('len(n & "y")', { n: almost });

			expect(counted.ok === true && formulaValueToPlain(counted.value)).toBe(String(FORMULA_MAX_TEXT_LENGTH));

			const over = evaluateText('n & "yz"', { n: almost });

			expect(over.ok === false && over.errors[0]).toEqual({
				code: FormulaErrorCode.TEXT_TOO_LONG,
				message: 'A text holds at most 65536 UTF-16 code units.',
				position: { start: 0, end: 8 }
			});
		});

		it('refuses a stored text longer than the limit, naming the field, and reads one at the limit', () => {
			const over = 'x'.repeat(FORMULA_MAX_TEXT_LENGTH + 1);
			const field = evaluateText('n', { n: over });

			expect(field.ok === false && field.errors[0]).toEqual({
				code: FormulaErrorCode.TEXT_TOO_LONG,
				message: 'The field "n" holds more than 65536 UTF-16 code units.',
				position: { start: 0, end: 1 },
				path: 'n'
			});

			const list = evaluateText('notes', { notes: ['short', over] });

			expect(list.ok === false && list.errors[0]).toEqual({
				code: FormulaErrorCode.TEXT_TOO_LONG,
				message: 'The field "notes" holds more than 65536 UTF-16 code units.',
				position: { start: 0, end: 5 },
				path: 'notes'
			});

			const atLimit = evaluateText('n', { n: 'x'.repeat(FORMULA_MAX_TEXT_LENGTH) });

			expect(atLimit.ok).toBe(true);
		});

		it('takes a step for every thousand characters a join builds', () => {
			const n = 'x'.repeat(30_000);

			// Three nodes, and sixty steps for the 60,000 characters joined.
			expect(evaluateText('n & n', { n }, createFormulaStepBudget(63)).ok).toBe(true);

			const spent = evaluateText('n & n', { n }, createFormulaStepBudget(62));

			expect(spent.ok === false && spent.errors[0].code).toBe(FormulaErrorCode.STEP_BUDGET_EXCEEDED);
		});

		it('takes a step for every thousand characters a comparison of two texts reads', () => {
			const n = 'x'.repeat(30_000);

			// Three nodes, and sixty steps for the 60,000 characters compared.
			for (const source of ['n = n', 'n < n']) {
				expect(evaluateText(source, { n }, createFormulaStepBudget(63)).ok).toBe(true);

				const spent = evaluateText(source, { n }, createFormulaStepBudget(62));

				expect(spent.ok === false && spent.errors[0].code).toBe(FormulaErrorCode.STEP_BUDGET_EXCEEDED);
			}

			// An empty side, or two short texts, cost only the nodes.
			expect(evaluateText('n = n', { n: null }, createFormulaStepBudget(3)).ok).toBe(true);
			expect(evaluateText('n = "x"', { n: 'x' }, createFormulaStepBudget(3)).ok).toBe(true);
		});
	});

	describe('arithmetic on durations and instants', () => {
		it('computes each combination it accepts', () => {
			expect(run('started_at + tracked')).toBe('2026-11-29T10:00:00.000Z');
			expect(run('tracked + started_at')).toBe('2026-11-29T10:00:00.000Z');
			expect(run('ended_at - tracked')).toBe('2026-11-29T09:30:00.000Z');
			expect(run('ended_at - started_at')).toBe('5400');
			expect(run('tracked + tracked')).toBe('7200');
			expect(run('tracked - tracked / 4')).toBe('2700');
			expect(run('tracked * 1.5')).toBe('5400');
			expect(run('2 * tracked')).toBe('7200');
			expect(run('tracked / tracked')).toBe('1');
			expect(run('started_at + tracked / 7')).toBe('2026-11-29T09:08:34.286Z');
		});

		it('stops at an instant outside the calendar', () => {
			expect(failureOf(compiled('started_at + tracked * 100000000000'))).toMatchObject({
				code: FormulaErrorCode.INVALID_DATE
			});
			expect(
				failureOf(compiled('started_at + tracked'), { started_at: '9999-12-31T23:30:00Z', tracked: 3600 })
			).toEqual({
				code: FormulaErrorCode.INVALID_DATE,
				message: 'The result is a date and time outside the years 1 to 9999.',
				position: { start: 0, end: 20 }
			});
		});

		it('subtracts instants exactly across the whole calendar', () => {
			// `Date.UTC` reads year 1 as 1901, so the first day of year 1 is set on the date itself.
			const firstDay = new Date(0);

			firstDay.setUTCFullYear(1, 0, 1);

			const record = { started_at: firstDay, ended_at: new Date(Date.UTC(9999, 11, 31, 23, 59, 59, 999)) };

			expect(run('ended_at - started_at', record)).toBe('315537897599.999');
		});

		it('leaves arithmetic with an empty value empty', () => {
			expect(run('amount + 1', {})).toBeNull();
			expect(run('null * amount')).toBeNull();
		});
	});

	describe('paths', () => {
		it('reads a field, a field two references away and a field across the rows of a list', () => {
			expect(run('customer.region.code')).toBe('N');
			expect(run('lines.quantity')).toEqual(['2', '3']);
			expect(run('lines.product.name')).toEqual(['Widget', 'Gadget']);
			expect(run('tags')).toEqual(['vip', 'north']);
		});

		it('reads a field the record does not hold as empty, at any depth', () => {
			expect(run('customer.name', {})).toBeNull();
			expect(run('customer.region.code', { customer: null })).toBeNull();
			expect(run('lines.quantity', {})).toBeNull();
			expect(run('lines.quantity', { lines: [{ quantity: 1 }, {}, null] })).toEqual(['1', null, null]);
		});

		it('never reads the prototype of a record', () => {
			expect(run('amount', Object.create({ amount: 5 }))).toBeNull();
			expect(run('customer.name', { customer: Object.create({ name: 'Acme' }) })).toBeNull();
		});

		it('reads each stored form of a value', () => {
			expect(run('amount', { amount: BigInt(7) })).toBe('7');
			expect(run('amount', { amount: ' 7.250 ' })).toBe('7.25');
			expect(run('done', { done: 1 })).toBe(true);
			expect(run('done', { done: '0' })).toBe(false);
			expect(run('done', { done: 'TRUE' })).toBe(true);
			expect(run('due', { due: new Date('2026-11-29T23:00:00Z') })).toBe('2026-11-29');
			expect(run('started_at', { started_at: Date.UTC(2026, 10, 29) })).toBe('2026-11-29T00:00:00.000Z');
			expect(run('started_at', { started_at: '2026-11-29T09:00:00+02:00' })).toBe('2026-11-29T07:00:00.000Z');
			expect(run('tracked', { tracked: '90.5' })).toBe('90.5');
			expect(run('customer', { customer: { name: 'Acme' } })).toEqual({ name: 'Acme' });
		});

		it('stops at a stored number with more digits than a formula carries, within a budget of one step', () => {
			const zeroes = '0'.repeat(10_000);
			const ast = compiled('amount');

			for (const amount of [`1.${zeroes}1`, `1${zeroes}`, `-0.${'1'.repeat(19)}`]) {
				expect(failureOf(ast, { amount }, { budget: createFormulaStepBudget(1) })).toEqual({
					code: FormulaErrorCode.INVALID_FIELD_VALUE,
					message: 'The field "amount" holds more than 30 digits before the decimal point or 18 after it.',
					position: { start: 0, end: 6 },
					path: 'amount'
				});
			}

			expect(run('amount', { amount: `12.5${zeroes}` }, { budget: createFormulaStepBudget(1) })).toBe('12.5');
			expect(run('tracked', { tracked: `${zeroes}90` })).toBe('90');
		});

		it('reads a record from a plain object, one without a prototype or a class instance, never from a date', () => {
			class Contact {
				readonly name = 'Acme';
			}

			expect(run('customer.name', { customer: Object.assign(Object.create(null), { name: 'Acme' }) })).toBe(
				'Acme'
			);
			expect(run('customer.name', { customer: new Contact() })).toBe('Acme');
			expect(failureOf(compiled('customer.name'), { customer: new Date() })).toEqual({
				code: FormulaErrorCode.INVALID_FIELD_VALUE,
				message: 'The field "customer" does not hold a record.',
				position: { start: 0, end: 13 },
				path: 'customer'
			});
			expect(failureOf(compiled('customer'), { customer: new Map([['name', 'Acme']]) })).toMatchObject({
				path: 'customer'
			});
		});

		it('reads only the slots a list held when the budget was charged for it', () => {
			const tags: string[] = ['vip'];

			Object.defineProperty(tags, 0, {
				enumerable: true,
				get: () => {
					tags.push('added while reading');
					return 'vip';
				}
			});

			expect(run('tags', { tags }, { budget: createFormulaStepBudget(2) })).toEqual(['vip']);
		});

		it('stops at the first slot of another kind before it reads the next one', () => {
			const withThrowingSecondSlot = (first: unknown): unknown[] => {
				const list: unknown[] = [first];

				Object.defineProperty(list, 1, {
					enumerable: true,
					get: () => {
						throw new Error('the second slot is never read');
					}
				});

				return list;
			};

			expect(failureOf(compiled('tags'), { tags: withThrowingSecondSlot(42) })).toEqual({
				code: FormulaErrorCode.INVALID_FIELD_VALUE,
				message: 'The field "tags" does not hold a text.',
				position: { start: 0, end: 4 },
				path: 'tags'
			});
			expect(failureOf(compiled('lines.quantity'), { lines: withThrowingSecondSlot(5) })).toEqual({
				code: FormulaErrorCode.INVALID_FIELD_VALUE,
				message: 'The field "lines" does not hold a list of record.',
				position: { start: 0, end: 14 },
				path: 'lines'
			});
		});

		it('reads a hole, or a slot only the prototype of a list holds, as empty and keeps the positions', () => {
			const inheriting = <T>(slot: T): T[] => {
				const prototype = Object.create(Array.prototype);
				const list: T[] = new Array(2);

				prototype[0] = slot;
				Object.setPrototypeOf(list, prototype);
				list[1] = slot;

				return list;
			};

			expect(run('tags', { tags: inheriting('north') })).toEqual([null, 'north']);
			expect(run('lines.quantity', { lines: inheriting({ quantity: 5 }) })).toEqual([null, '5']);
		});

		it('refuses a stored date or instant outside the years 1 to 9999', () => {
			const yearTenThousand = new Date(Date.UTC(9999, 11, 31) + 86_400_000);

			expect(failureOf(compiled('due'), { due: yearTenThousand })).toMatchObject({
				code: FormulaErrorCode.INVALID_FIELD_VALUE,
				path: 'due'
			});
			expect(failureOf(compiled('started_at'), { started_at: yearTenThousand })).toMatchObject({
				path: 'started_at'
			});
			expect(failureOf(compiled('started_at'), { started_at: yearTenThousand.getTime() })).toMatchObject({
				path: 'started_at'
			});
			expect(failureOf(compiled('started_at'), { started_at: '9999-12-31T23:30:00-01:00' })).toMatchObject({
				path: 'started_at'
			});
			expect(run('due', { due: new Date(Date.UTC(9999, 11, 31, 12)) })).toBe('9999-12-31');
		});

		it('names the part of a path a fault is about only when it reports the fault', () => {
			const join = jest.spyOn(Array.prototype, 'join');
			let read: ReturnType<typeof readStoredPath>;
			let joins: number;

			try {
				read = readStoredPath(['customer', 'region', 'code'], schema, values, () => null);
				joins = join.mock.calls.length;
			} finally {
				join.mockRestore();
			}

			// One name for the whole path, which a fault about the value it holds would carry; none for each step.
			expect(joins).toBe(1);
			expect(read).toEqual({ ok: true, value: textValue('N') });
			expect(failureOf(compiled('customer.region.code'), { customer: { region: 'N' } })).toMatchObject({
				message: 'The field "customer.region" does not hold a record.',
				path: 'customer.region'
			});
			expect(failureOf(unchecked('customer.area.code'))).toMatchObject({ path: 'customer.area' });
		});

		it('stops at a field whose getter throws with an error naming it, and reads one whose getter answers', () => {
			const locked = (): never => {
				throw new Error('the row is locked');
			};
			const record: Record<string, unknown> = { ...values };
			const tags = ['vip', 'north'];
			const customer = {};

			Object.defineProperty(record, 'amount', { enumerable: true, get: locked });
			Object.defineProperty(tags, '1', { enumerable: true, get: locked });
			Object.defineProperty(customer, 'name', { enumerable: true, get: () => 'Acme' });

			expect(failureOf(compiled('1 + amount'), record)).toEqual({
				code: FormulaErrorCode.INVALID_FIELD_VALUE,
				message: 'The field "amount" could not be read.',
				position: { start: 4, end: 10 },
				path: 'amount'
			});
			expect(failureOf(compiled('tags'), { tags })).toMatchObject({
				code: FormulaErrorCode.INVALID_FIELD_VALUE,
				path: 'tags'
			});
			expect(run('customer.name', { customer })).toBe('Acme');
		});

		it('refuses a value stored in a field typed as the literal null, and reads nothing there as empty', () => {
			const blankSchema = FormulaTypes.record({ x: FormulaTypes.null });
			const ast = unchecked('is_blank(x)');
			const stored = evaluateFormula(ast, { x: true }, { schema: blankSchema });

			expect(stored.ok === false && stored.errors[0]).toEqual({
				code: FormulaErrorCode.INVALID_FIELD_VALUE,
				message: 'The field "x" does not hold an empty value.',
				position: { start: 9, end: 10 },
				path: 'x'
			});

			for (const record of [{ x: null }, {}]) {
				const outcome = evaluateFormula(ast, record, { schema: blankSchema });

				expect(outcome.ok === true && formulaValueToPlain(outcome.value)).toBe(true);
			}
		});

		it('stops at a stored value of another kind, naming the field', () => {
			const refusals: Array<[string, Record<string, unknown>, string, string]> = [
				['amount', { amount: 'twelve' }, 'amount', 'a number'],
				['first_name', { first_name: 12 }, 'first_name', 'a text'],
				['done', { done: 'yes' }, 'done', 'a yes-or-no value'],
				['due', { due: '2026-02-30' }, 'due', 'a date'],
				['started_at', { started_at: '2026-11-29T09:00:00' }, 'started_at', 'a date and time'],
				['started_at', { started_at: new Date(Number.NaN) }, 'started_at', 'a date and time'],
				['tags', { tags: 'vip' }, 'tags', 'a list of text'],
				['tags', { tags: ['vip', 3] }, 'tags', 'a text'],
				['customer', { customer: [] }, 'customer', 'a record'],
				['customer.name', { customer: ['Acme'] }, 'customer', 'a record'],
				['customer.region.code', { customer: { region: 'N' } }, 'customer.region', 'a record'],
				['lines.quantity', { lines: { quantity: 1 } }, 'lines', 'a list of record'],
				['lines.quantity', { lines: [{ quantity: 1 }, 5] }, 'lines', 'a list of record']
			];

			for (const [source, record, path, kind] of refusals) {
				expect(failureOf(compiled(source), record)).toEqual({
					code: FormulaErrorCode.INVALID_FIELD_VALUE,
					message: `The field "${path}" does not hold ${kind}.`,
					position: { start: 0, end: source.length },
					path
				});
			}
		});
	});

	describe('calls', () => {
		it('computes the arguments of an eager function before calling it', () => {
			expect(run('twice(amount)')).toBe('241');
		});

		it('leaves the result empty for an empty argument, unless the function reads empty values', () => {
			const evaluate = jest.spyOn(twice, 'evaluate');

			try {
				expect(run('twice(discount)', { discount: null })).toBeNull();
				expect(evaluate).not.toHaveBeenCalled();
			} finally {
				evaluate.mockRestore();
			}

			expect(run('blank(discount)', { discount: null })).toBe(true);
		});

		it('computes only the arguments a lazy function asks for', () => {
			expect(run('pick(amount, amount / 0)')).toBe('120.5');
			expect(run('pick(discount, amount)', { amount: 1 })).toBe('1');
		});

		it('places a fault a function returns at its call, and an argument fault at the argument', () => {
			expect(failureOf(compiled('1 + refuse()'))).toEqual({
				code: FormulaErrorCode.INVALID_ARGUMENT,
				message: 'refuse never computes.',
				position: { start: 4, end: 12 }
			});
			expect(failureOf(compiled('pick(discount, 1 / 0)'), { discount: null })).toMatchObject({
				code: FormulaErrorCode.DIVISION_BY_ZERO,
				position: { start: 15, end: 20 }
			});
		});

		it('stops at a function that throws with an error at its call, eager or lazy', () => {
			const throwing = (lazy: boolean): FormulaFunction => {
				const base = {
					name: 'broken',
					minArguments: 1,
					maxArguments: 1,
					resultType: () => FormulaTypes.number
				};
				const fail = (): never => {
					throw new Error('the extension is broken');
				};

				if (lazy) {
					return { ...base, lazy: true, evaluate: fail };
				}

				return { ...base, evaluate: fail };
			};

			for (const lazy of [false, true]) {
				const broken = new Map([['broken', throwing(lazy)]]);
				const outcome = evaluateFormula(unchecked('1 + broken(amount)'), values, { schema, functions: broken });

				expect(outcome.ok === false && outcome.errors[0]).toEqual({
					code: FormulaErrorCode.FUNCTION_FAILED,
					message: 'The function "broken" failed while computing its result.',
					position: { start: 4, end: 18 }
				});
			}
		});

		it('holds the result of a feature function to the limits of the language, eager or lazy', () => {
			const thirtyNines = BigInt(10) ** BigInt(30) - BigInt(1);
			const oversized: Array<[FormulaValue, FormulaErrorCode, string]> = [
				[
					numberValue({ units: thirtyNines + BigInt(1), scale: 0 }),
					FormulaErrorCode.NUMBER_OVERFLOW,
					'A result has at most 30 digits before the decimal point.'
				],
				[
					textValue('x'.repeat(FORMULA_MAX_TEXT_LENGTH + 1)),
					FormulaErrorCode.TEXT_TOO_LONG,
					'A text holds at most 65536 UTF-16 code units.'
				],
				[
					{ type: 'money', value: 1 } as unknown as FormulaValue,
					FormulaErrorCode.FUNCTION_FAILED,
					'The function "feature" returned something that is not a value.'
				]
			];

			for (const lazy of [false, true]) {
				for (const [result, code, message] of oversized) {
					const outcome = evaluateFormula(unchecked('is_blank(feature())'), values, {
						schema,
						functions: featureReturning(lazy, result)
					});

					expect(outcome.ok === false && outcome.errors[0]).toEqual({
						code,
						message,
						position: { start: 9, end: 18 }
					});
				}

				const fitting: Array<[FormulaValue, FormulaPlainValue]> = [
					[numberValue({ units: thirtyNines, scale: 0 }), thirtyNines.toString()],
					[textValue('x'.repeat(FORMULA_MAX_TEXT_LENGTH)), 'x'.repeat(FORMULA_MAX_TEXT_LENGTH)]
				];

				for (const [result, plain] of fitting) {
					const outcome = evaluateFormula(unchecked('feature()'), values, {
						schema,
						functions: featureReturning(lazy, result)
					});

					expect(outcome.ok === true && formulaValueToPlain(outcome.value)).toBe(plain);
				}
			}
		});

		it('holds every value of the lists a feature function returns to the same limits, at the call', () => {
			const one = numberValue({ units: BigInt(1), scale: 0 });
			const long = textValue('x'.repeat(FORMULA_MAX_TEXT_LENGTH + 1));
			const huge = numberValue({ units: BigInt(10) ** BigInt(30), scale: 0 });
			const cyclic = listValue([], FormulaTypes.number);

			cyclic.items.push(cyclic);

			const oversized: Array<[FormulaValue, FormulaErrorCode, string]> = [
				[
					listValue([textValue('vip'), long], FormulaTypes.text),
					FormulaErrorCode.TEXT_TOO_LONG,
					'A text holds at most 65536 UTF-16 code units.'
				],
				[
					listValue(
						[listValue([one, null, huge], FormulaTypes.number)],
						FormulaTypes.list(FormulaTypes.number)
					),
					FormulaErrorCode.NUMBER_OVERFLOW,
					'A result has at most 30 digits before the decimal point.'
				],
				[
					listValue([{ type: 'money' } as unknown as FormulaValue], FormulaTypes.number),
					FormulaErrorCode.FUNCTION_FAILED,
					'The function "feature" returned something that is not a value.'
				],
				[
					cyclic,
					FormulaErrorCode.FUNCTION_FAILED,
					'The function "feature" returned lists nested more than 32 deep.'
				]
			];

			for (const lazy of [false, true]) {
				for (const [result, code, message] of oversized) {
					const outcome = evaluateFormula(unchecked('is_blank(feature())'), values, {
						schema,
						functions: featureReturning(lazy, result)
					});

					expect(outcome.ok === false && outcome.errors[0]).toEqual({
						code,
						message,
						position: { start: 9, end: 18 }
					});
				}
			}
		});

		it('keeps a list a feature function returns as it is when it fits, walking a shared list once', () => {
			let shared = listValue([numberValue({ units: BigInt(15), scale: 1 }), null], FormulaTypes.number);

			// Thirty levels of a list holding the same list twice: a billion paths, thirty-one lists.
			for (let level = 0; level < 30; level += 1) {
				shared = listValue([shared, shared], FormulaTypes.list(shared.element));
			}

			const kept = evaluateFormula(unchecked('feature()'), values, {
				schema,
				functions: featureReturning(false, shared)
			});

			expect(kept.ok === true && kept.value).toBe(shared);

			// A record carries the values it was given, unread, as a record read from a field does.
			const customer: IFormulaRecordValue = {
				type: 'record',
				fields: { notes: ['x'.repeat(FORMULA_MAX_TEXT_LENGTH + 1)] }
			};
			const record = evaluateFormula(unchecked('feature()'), values, {
				schema,
				functions: featureReturning(false, listValue([customer], FormulaTypes.record({})))
			});

			expect(record.ok === true && formulaValueToPlain(record.value)).toEqual([customer.fields]);

			// A number past eighteen digits after the point is rounded, as every result is, in a copy of its list.
			const precise = listValue([numberValue({ units: BigInt(15), scale: 19 })], FormulaTypes.number);
			const rounded = evaluateFormula(unchecked('feature()'), values, {
				schema,
				functions: featureReturning(true, precise)
			});

			expect(rounded.ok === true && formulaValueToPlain(rounded.value)).toEqual(['0.000000000000000002']);
			expect(precise.items[0]).toEqual(numberValue({ units: BigInt(15), scale: 19 }));
		});

		it('places a fault a function builds with a class, and takes an object of any other code for no fault', () => {
			class RateFault implements IFormulaFault {
				get code(): FormulaErrorCode {
					return FormulaErrorCode.INVALID_ARGUMENT;
				}

				get message(): string {
					return 'The rate is unknown.';
				}
			}

			const returning = (result: unknown): FormulaFunctions => {
				const rate: FormulaFunction = {
					name: 'rate',
					minArguments: 0,
					maxArguments: 0,
					resultType: () => FormulaTypes.number,
					evaluate: () => result as FormulaValue
				};

				return new Map([['rate', rate]]);
			};

			expect(isFormulaFault(new RateFault())).toBe(true);
			expect(isFormulaFault({ code: 'unrelated' })).toBe(false);
			expect(isFormulaFault({ code: FormulaErrorCode.TYPE_MISMATCH })).toBe(false);
			expect(isFormulaFault(numberValue({ units: BigInt(1), scale: 0 }))).toBe(false);

			const placedFault = evaluateFormula(unchecked('1 + rate()'), values, {
				schema,
				functions: returning(new RateFault())
			});

			expect(placedFault.ok === false && placedFault.errors[0]).toEqual({
				code: FormulaErrorCode.INVALID_ARGUMENT,
				message: 'The rate is unknown.',
				position: { start: 4, end: 10 }
			});

			const unrelated = evaluateFormula(unchecked('1 + rate()'), values, {
				schema,
				functions: returning({ code: 'unrelated' })
			});

			expect(unrelated.ok === false && unrelated.errors[0]).toEqual({
				code: FormulaErrorCode.FUNCTION_FAILED,
				message: 'The function "rate" returned something that is not a value.',
				position: { start: 4, end: 10 }
			});
		});

		it('refuses an unknown function or a wrong count even when the formula was not checked', () => {
			expect(failureOf(unchecked('thrice(1)'))).toMatchObject({ code: FormulaErrorCode.UNKNOWN_FUNCTION });
			expect(failureOf(unchecked('twice(1, 2)'))).toMatchObject({
				code: FormulaErrorCode.ARGUMENT_COUNT,
				message: 'twice takes 1 value; here it is given 2.'
			});
			expect(failureOf(unchecked('twice(1)'), values, { functions: new Map() }).code).toBe(
				FormulaErrorCode.UNKNOWN_FUNCTION
			);
		});
	});

	describe('a formula that was not checked', () => {
		it('stops at a kind an operator cannot use rather than guessing', () => {
			const refusals: Array<[string, string]> = [
				['"a" + 1', '"+" cannot combine a text with a number.'],
				['-"a"', '"-" needs a number or a duration, not a text.'],
				['not 1', '"not" needs a yes-or-no value, not a number.'],
				['1 and done', '"and" needs a yes-or-no value, not a number.'],
				['"a" = 1', '"=" cannot compare a text with a number.'],
				['done < true', '"<" cannot compare a yes-or-no value with a yes-or-no value.'],
				['tags & "a"', '"&" joins single values, not a list.']
			];

			for (const [source, message] of refusals) {
				expect(failureOf(unchecked(source))).toMatchObject({ code: FormulaErrorCode.TYPE_MISMATCH, message });
			}
		});

		it('refuses a field the schema does not hold', () => {
			expect(failureOf(unchecked('customer.area.code'))).toMatchObject({
				code: FormulaErrorCode.UNKNOWN_FIELD,
				message: 'The field "customer.area" does not exist.'
			});
			expect(failureOf(unchecked('amount.value')).code).toBe(FormulaErrorCode.UNKNOWN_FIELD);
		});

		it('refuses a tree deeper than any formula the parser accepts', () => {
			let deep: FormulaNode = { kind: 'number', digits: '1', percent: false, position: { start: 0, end: 1 } };

			for (let level = 0; level < FORMULA_MAX_LENGTH; level += 1) {
				deep = { kind: 'unary', operator: '-', operand: deep, position: { start: 0, end: 1 } };
			}

			expect(failureOf(deep, values, { budget: createFormulaStepBudget(FORMULA_MAX_LENGTH * 2) }).code).toBe(
				FormulaErrorCode.FORMULA_TOO_DEEP
			);
		});
	});

	describe('the step budget', () => {
		it('takes a step per node and stops once the budget is spent', () => {
			const ast = compiled('amount + discount + amount');

			expect(failureOf(ast, values, { budget: createFormulaStepBudget(4) })).toEqual({
				code: FormulaErrorCode.STEP_BUDGET_EXCEEDED,
				message: 'The formula needs more than 4 steps to compute and was stopped.',
				position: { start: 20, end: 26 }
			});
			expect(evaluateFormula(ast, values, { schema, budget: createFormulaStepBudget(5) }).ok).toBe(true);
		});

		it('takes a step per row of a list', () => {
			const tags = Array.from({ length: 50 }, (_, index) => `tag-${index}`);

			expect(failureOf(compiled('tags'), { tags }, { budget: createFormulaStepBudget(50) }).code).toBe(
				FormulaErrorCode.STEP_BUDGET_EXCEEDED
			);
			expect(run('tags', { tags }, { budget: createFormulaStepBudget(51) })).toHaveLength(50);
			expect(
				failureOf(
					compiled('lines.quantity'),
					{ lines: tags.map(() => ({ quantity: 1 })) },
					{ budget: createFormulaStepBudget(50) }
				).code
			).toBe(FormulaErrorCode.STEP_BUDGET_EXCEEDED);
		});

		it('allows ten thousand steps by default, so a list of ten thousand rows is too many', () => {
			const tags = Array.from({ length: FORMULA_DEFAULT_STEP_BUDGET }, () => 'x');

			expect(failureOf(compiled('tags'), { tags }).code).toBe(FormulaErrorCode.STEP_BUDGET_EXCEEDED);
			expect(run('tags', { tags: tags.slice(1) })).toHaveLength(FORMULA_DEFAULT_STEP_BUDGET - 1);
		});

		it('bounds several evaluations together when they share a budget', () => {
			const budget = createFormulaStepBudget(5);
			const ast = compiled('amount + discount');

			expect(evaluateFormula(ast, values, { schema, budget }).ok).toBe(true);
			expect(failureOf(ast, values, { budget }).code).toBe(FormulaErrorCode.STEP_BUDGET_EXCEEDED);
			expect(budget.used).toBeGreaterThan(5);
		});
	});

	it('refuses a today that is not a date', () => {
		expect(failureOf(compiled('amount'), values, { today: '29/11/2026' })).toEqual({
			code: FormulaErrorCode.INVALID_ARGUMENT,
			message: 'Today must be given as a date written YYYY-MM-DD.',
			position: { start: 0, end: 0 }
		});
	});

	it('returns typed values a caller can turn into plain ones', () => {
		const outcome = evaluateFormula(compiled('lines.quantity'), values, { schema });
		const expected: FormulaValue = listValue(
			[numberValue({ units: BigInt(2), scale: 0 }), numberValue({ units: BigInt(3), scale: 0 })],
			FormulaTypes.number
		);

		expect(outcome.ok && outcome.value).toEqual(expected);
	});
});

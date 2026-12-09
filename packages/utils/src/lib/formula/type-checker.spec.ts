import { FormulaErrorCode, IFormulaError } from './formula-error';
import { IFormulaArgumentMismatch, IFormulaFunctionSignature } from './formula-function';
import { FormulaType, FormulaTypes, IFormulaListType, describeFormulaType } from './formula-type';
import { compileFormula } from './type-checker';

const order = FormulaTypes.record({
	amount: FormulaTypes.number,
	discount: FormulaTypes.number,
	title: FormulaTypes.text,
	done: FormulaTypes.boolean,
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
			tags: FormulaTypes.list(FormulaTypes.text),
			product: FormulaTypes.record({ name: FormulaTypes.text })
		})
	)
});

/** A function of one number, for the call cases. */
const twice: IFormulaFunctionSignature = {
	name: 'twice',
	minArguments: 1,
	maxArguments: 1,
	resultType: ([value]) => {
		if (value.kind !== 'number') {
			return { argument: 0, message: 'twice needs a number.' };
		}

		return FormulaTypes.number;
	}
};

/** A function of any number of values, for the count cases. */
const first: IFormulaFunctionSignature = {
	name: 'first',
	minArguments: 2,
	maxArguments: Number.POSITIVE_INFINITY,
	resultType: ([value]) => value
};

/** A function of one or two values, for the count cases. */
const either: IFormulaFunctionSignature = {
	name: 'either',
	minArguments: 1,
	maxArguments: 2,
	resultType: ([value]) => value
};

const functions = new Map([twice, first, either].map((signature) => [signature.name, signature]));

/**
 * @param source A formula expected to pass the check.
 * @returns How its type is described.
 */
function typeOf(source: string): string {
	const outcome = compileFormula(source, { schema: order, functions });

	if (outcome.ok === false) {
		throw new Error(`Expected a type, got ${JSON.stringify(outcome.errors)}`);
	}

	return describeFormulaType(outcome.value.type);
}

/**
 * @param source A formula expected to fail the check.
 * @returns Every error it got.
 */
function errorsOf(source: string): IFormulaError[] {
	const outcome = compileFormula(source, { schema: order, functions });

	if (outcome.ok === true) {
		throw new Error(`Expected errors, got ${describeFormulaType(outcome.value.type)}`);
	}

	return outcome.errors;
}

describe('checkFormula', () => {
	it('types every literal', () => {
		expect(typeOf('1.5')).toBe('a number');
		expect(typeOf('10%')).toBe('a number');
		expect(typeOf('"x"')).toBe('a text');
		expect(typeOf('true')).toBe('a yes-or-no value');
		expect(typeOf('null')).toBe('an empty value');
	});

	it('types a field, a field two references away and a field read across the rows of a list', () => {
		expect(typeOf('due')).toBe('a date');
		expect(typeOf('started_at')).toBe('a date and time');
		expect(typeOf('tracked')).toBe('a duration');
		expect(typeOf('tags')).toBe('a list of text');
		expect(typeOf('customer.region.code')).toBe('a text');
		expect(typeOf('customer')).toBe('a record');
		expect(typeOf('lines.quantity')).toBe('a list of number');
		expect(typeOf('lines.product.name')).toBe('a list of text');
	});

	it('refuses an unknown field, naming the path up to the first segment that does not exist', () => {
		expect(errorsOf('amount + customer.area.code')).toEqual([
			{
				code: FormulaErrorCode.UNKNOWN_FIELD,
				message: 'The field "customer.area" does not exist.',
				position: { start: 9, end: 27 },
				path: 'customer.area'
			}
		]);
		expect(errorsOf('amount.value')[0]).toMatchObject({
			code: FormulaErrorCode.UNKNOWN_FIELD,
			path: 'amount.value'
		});
	});

	it('never reads a field from the prototype of a schema', () => {
		expect(errorsOf('constructor')[0]).toMatchObject({ code: FormulaErrorCode.UNKNOWN_FIELD, path: 'constructor' });
		expect(errorsOf('customer.toString')[0]).toMatchObject({ path: 'customer.toString' });
	});

	it('refuses a multi-value field read across rows, which would be a list of lists', () => {
		expect(errorsOf('lines.tags')[0]).toMatchObject({
			code: FormulaErrorCode.TYPE_MISMATCH,
			message:
				'The field "lines.tags" holds several values on each row, which a formula cannot read across rows.',
			path: 'lines.tags'
		});
	});

	it('lists every field read, once each and in order', () => {
		const outcome = compileFormula('if(done, amount - discount, amount) & customer.name & amount', {
			schema: order
		});

		expect(outcome.ok && outcome.value.references).toEqual(['done', 'amount', 'discount', 'customer.name']);
	});

	it('types the prefix operators', () => {
		expect(typeOf('-amount')).toBe('a number');
		expect(typeOf('-tracked')).toBe('a duration');
		expect(typeOf('-null')).toBe('an empty value');
		expect(typeOf('not done')).toBe('a yes-or-no value');
		expect(typeOf('not null')).toBe('a yes-or-no value');
		expect(errorsOf('-title')[0]).toMatchObject({
			code: FormulaErrorCode.TYPE_MISMATCH,
			message: '"-" needs a number or a duration, not a text.'
		});
		expect(errorsOf('not amount')[0]).toMatchObject({ message: '"not" needs a yes-or-no value, not a number.' });
	});

	it('types and and or as yes or no, and refuses a side that is not a condition', () => {
		expect(typeOf('done and amount > 1 or null')).toBe('a yes-or-no value');
		expect(errorsOf('done or amount')[0]).toEqual({
			code: FormulaErrorCode.TYPE_MISMATCH,
			message: '"or" joins yes-or-no values, not a number.',
			position: { start: 8, end: 14 }
		});
	});

	it('compares two values of the same kind, an empty value with anything, and nothing else', () => {
		expect(typeOf('amount = discount')).toBe('a yes-or-no value');
		expect(typeOf('title != "x"')).toBe('a yes-or-no value');
		expect(typeOf('done = true')).toBe('a yes-or-no value');
		expect(typeOf('due <= due')).toBe('a yes-or-no value');
		expect(typeOf('started_at > ended_at')).toBe('a yes-or-no value');
		expect(typeOf('tracked >= tracked')).toBe('a yes-or-no value');
		expect(typeOf('title < "m"')).toBe('a yes-or-no value');
		expect(typeOf('amount = null')).toBe('a yes-or-no value');
		expect(typeOf('null = null')).toBe('a yes-or-no value');
		expect(errorsOf('title = 1')[0]).toEqual({
			code: FormulaErrorCode.TYPE_MISMATCH,
			message: '"=" cannot compare a text with a number.',
			position: { start: 0, end: 9 }
		});
		expect(errorsOf('done < true')[0]).toMatchObject({
			message: '"<" cannot compare a yes-or-no value with a yes-or-no value.'
		});
		expect(errorsOf('due = started_at')[0]).toMatchObject({ code: FormulaErrorCode.TYPE_MISMATCH });
		expect(errorsOf('tags = tags')[0]).toMatchObject({
			message: '"=" cannot compare a list of text with a list of text.'
		});
		expect(errorsOf('customer = null')[0]).toMatchObject({ code: FormulaErrorCode.TYPE_MISMATCH });
	});

	it('joins any single values into a text, and refuses a list', () => {
		expect(typeOf('title & amount & due & done & null')).toBe('a text');
		expect(errorsOf('"x" & tags')[0]).toEqual({
			code: FormulaErrorCode.TYPE_MISMATCH,
			message: '"&" joins single values, not a list of text.',
			position: { start: 6, end: 10 }
		});
	});

	it('types each combination of arithmetic it accepts', () => {
		expect(typeOf('amount + 1')).toBe('a number');
		expect(typeOf('tracked + tracked')).toBe('a duration');
		expect(typeOf('started_at + tracked')).toBe('a date and time');
		expect(typeOf('tracked + started_at')).toBe('a date and time');
		expect(typeOf('amount - 1')).toBe('a number');
		expect(typeOf('tracked - tracked')).toBe('a duration');
		expect(typeOf('ended_at - tracked')).toBe('a date and time');
		expect(typeOf('ended_at - started_at')).toBe('a duration');
		expect(typeOf('amount * 2')).toBe('a number');
		expect(typeOf('tracked * 2')).toBe('a duration');
		expect(typeOf('2 * tracked')).toBe('a duration');
		expect(typeOf('amount / 2')).toBe('a number');
		expect(typeOf('tracked / 2')).toBe('a duration');
		expect(typeOf('tracked / tracked')).toBe('a number');
		expect(typeOf('null * amount')).toBe('an empty value');
	});

	it('refuses arithmetic on kinds it does not combine', () => {
		expect(errorsOf('title + "x"')[0]).toEqual({
			code: FormulaErrorCode.TYPE_MISMATCH,
			message: '"+" cannot combine a text with a text.',
			position: { start: 0, end: 11 }
		});
		expect(errorsOf('due + 1')[0]).toMatchObject({ message: '"+" cannot combine a date with a number.' });
		expect(errorsOf('started_at + started_at')[0]).toMatchObject({ code: FormulaErrorCode.TYPE_MISMATCH });
		expect(errorsOf('2 / tracked')[0]).toMatchObject({ code: FormulaErrorCode.TYPE_MISMATCH });
		expect(errorsOf('null + title')[0]).toMatchObject({ code: FormulaErrorCode.TYPE_MISMATCH });
	});

	it('checks a call against its function: the name, the count and the kinds of its values', () => {
		expect(typeOf('TWICE(amount)')).toBe('a number');
		expect(errorsOf('thrice(amount)')[0]).toEqual({
			code: FormulaErrorCode.UNKNOWN_FUNCTION,
			message: 'There is no function "thrice".',
			position: { start: 0, end: 14 }
		});
		expect(errorsOf('twice(1, 2)')[0]).toMatchObject({
			code: FormulaErrorCode.ARGUMENT_COUNT,
			message: 'twice takes 1 value; here it is given 2.'
		});
		expect(errorsOf('first(1)')[0]).toMatchObject({
			message: 'first takes at least 2 values; here it is given 1.'
		});
		expect(errorsOf('either()')[0]).toMatchObject({ message: 'either takes 1 to 2 values; here it is given 0.' });
		expect(errorsOf('twice(title)')[0]).toEqual({
			code: FormulaErrorCode.TYPE_MISMATCH,
			message: 'twice needs a number.',
			position: { start: 6, end: 11 }
		});
	});

	it('reads a mismatch a function builds with a class, its fields being getters', () => {
		class RateMismatch implements IFormulaArgumentMismatch {
			get argument(): number {
				return 0;
			}

			get message(): string {
				return 'rate needs a number.';
			}
		}

		const rate: IFormulaFunctionSignature = {
			name: 'rate',
			minArguments: 1,
			maxArguments: 1,
			resultType: () => new RateMismatch()
		};
		const outcome = compileFormula('rate(title)', { schema: order, functions: new Map([['rate', rate]]) });

		expect(outcome.ok === false && outcome.errors).toEqual([
			{ code: FormulaErrorCode.TYPE_MISMATCH, message: 'rate needs a number.', position: { start: 5, end: 10 } }
		]);
	});

	it('points at the parentheses of a group when the operation around it is refused', () => {
		expect(errorsOf('-(done)')[0]).toMatchObject({
			code: FormulaErrorCode.TYPE_MISMATCH,
			position: { start: 0, end: 7 }
		});
		expect(errorsOf('(nope)')[0]).toMatchObject({
			code: FormulaErrorCode.UNKNOWN_FIELD,
			position: { start: 1, end: 5 }
		});
	});

	it('describes a list type that refers to itself instead of following it forever', () => {
		const items = { kind: 'list' } as IFormulaListType;

		items.element = items;

		const outcome = compileFormula('-items', { schema: FormulaTypes.record({ items }) });

		expect(outcome.ok === false && outcome.errors[0]).toEqual({
			code: FormulaErrorCode.TYPE_MISMATCH,
			message: '"-" needs a number or a duration, not a list of list of list of list of list.',
			position: { start: 0, end: 6 }
		});
		expect(compileFormula('if(true, items, items)', { schema: FormulaTypes.record({ items }) }).ok).toBe(true);
	});

	it('names one value in the singular, at least one value too', () => {
		const one: IFormulaFunctionSignature = {
			...first,
			name: 'one',
			minArguments: 1,
			maxArguments: Number.POSITIVE_INFINITY
		};
		const outcome = compileFormula('one()', { schema: order, functions: new Map([['one', one]]) });

		expect(outcome.ok === false && outcome.errors[0].message).toBe(
			'one takes at least 1 value; here it is given 0.'
		);
	});

	it('reports every mistake of a formula at once, each once', () => {
		expect(errorsOf('twice(nope) + missing & thrice(other)').map((error) => error.message)).toEqual([
			'The field "nope" does not exist.',
			'The field "missing" does not exist.',
			'The field "other" does not exist.',
			'There is no function "thrice".'
		]);
	});

	it('checks against the functions of the language when the context names none', () => {
		expect(compileFormula('round(1.5)', { schema: order }).ok).toBe(true);

		const outcome = compileFormula('twice(1)', { schema: order });

		expect(outcome.ok === false && outcome.errors[0].code).toBe(FormulaErrorCode.UNKNOWN_FUNCTION);
	});

	it('compiles a formula into its tree, type and fields, and passes a parse error through', () => {
		const compiled = compileFormula('amount * 2', { schema: order });
		const expected: FormulaType = FormulaTypes.number;

		expect(compiled.ok && compiled.value.type).toEqual(expected);
		expect(compiled.ok && compiled.value.references).toEqual(['amount']);
		expect(compiled.ok && compiled.value.ast.kind).toBe('binary');
		expect(errorsOf('amount *')[0].code).toBe(FormulaErrorCode.UNEXPECTED_TOKEN);
	});
});

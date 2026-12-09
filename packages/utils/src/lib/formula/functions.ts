import {
	ICalendarDay,
	addMonthsToDay,
	calendarDayOf,
	dayNumberOf,
	dayNumberOfInstant,
	isCalendarDay,
	isDayNumberInRange,
	wholeMonthsBetween
} from './calendar';
import {
	DecimalRounding,
	IDecimal,
	ZERO_DECIMAL,
	absoluteDecimal,
	addDecimals,
	compareDecimals,
	decimalFromInteger,
	decimalToSafeInteger,
	divideDecimals,
	formatDecimal,
	multiplyDecimals
} from './decimal';
import { FormulaErrorCode, IFormulaFault, formulaFault, isFormulaFault } from './formula-error';
import {
	FormulaFunction,
	FormulaFunctions,
	IFormulaArgumentMismatch,
	IFormulaCallContext,
	IFormulaEagerFunction,
	IFormulaFunctionSignature
} from './formula-function';
import {
	compareWithinBudget,
	conditionOf,
	divideExactly,
	formulaTypeMismatch,
	spendTextSteps
} from './formula-operators';
import {
	FORMULA_SCALAR_KINDS,
	FormulaType,
	FormulaTypes,
	describeFormulaKind,
	describeFormulaType,
	isFormulaKind,
	unifyFormulaTypes
} from './formula-type';
import {
	FormulaComputed,
	FormulaValue,
	IFormulaListValue,
	booleanValue,
	dateValue,
	describeFormulaValue,
	durationValue,
	fittedDuration,
	fittedNumber,
	fittedText,
	textValue
} from './formula-value';

/**
 * The functions every formula may call.
 *
 * Choice: `if`, `coalesce`, `is_blank`. Numbers: `abs`, `round`, `round_up`, `round_down` (each with an optional step,
 * 1 by default), `min`, `max`. Text: `len`, `lower`, `upper`, `trim`, `left`, `right`, `contains`, `starts_with`,
 * `ends_with`. Dates: `today`, `date`, `year`, `month`, `day`, `add_days`, `add_months`, `days_between`,
 * `months_between`, `years_between`. Durations: `hours`, `minutes`, `to_hours`, `to_minutes`. Lists: `sum`, `count`,
 * `average`, and `min` and `max` of one list.
 *
 * An empty argument makes the result empty, except where a function says otherwise; a list function skips the
 * empty values it holds.
 *
 * A text function takes a step from the budget for every `FORMULA_TEXT_CHARACTERS_PER_STEP` characters it reads or
 * writes, and stops with a `TEXT_TOO_LONG` error rather than return a text longer than `FORMULA_MAX_TEXT_LENGTH`.
 */

/** Kinds a parameter accepts. */
type Kinds = ReadonlyArray<FormulaType['kind']>;

/** A function of the catalogue whose arguments are computed before it is called and are never empty. */
interface IPlainFunction {
	name: string;

	/** The kinds each parameter accepts, in order. */
	parameters: readonly Kinds[];

	/** How many parameters at the end may be left out. */
	optional?: number;

	/** The type of the result, or how it follows from the types of the arguments. */
	result: FormulaType | ((argumentTypes: readonly FormulaType[]) => FormulaType);

	evaluate(values: readonly NonNullable<FormulaValue>[], context: IFormulaCallContext): FormulaComputed;
}

/** The kinds that have an order, as `min` and `max` need. */
const ORDERED_KINDS: Kinds = ['number', 'text', 'date', 'datetime', 'duration'];

/** The kinds a list may total. */
const TOTAL_KINDS: Kinds = ['number', 'duration'];

/** What `min` and `max` of one value and the totals need, as their messages name it. */
const ORDERED_LIST = 'a list of numbers, texts, dates, dates and times or durations';
const TOTAL_LIST = 'a list of numbers or durations';

/** How the arguments are named in a message, by index. */
const ORDINALS: readonly string[] = ['first', 'second', 'third', 'fourth'];

/** Seconds in an hour and in a minute. */
const SECONDS_PER_HOUR: IDecimal = decimalFromInteger(3600);
const SECONDS_PER_MINUTE: IDecimal = decimalFromInteger(60);

/** The first code point a text holds as a pair of surrogates, two UTF-16 code units. */
const FIRST_SUPPLEMENTARY_CODE_POINT = 0x10000;

/**
 * @param kinds The kinds a parameter accepts.
 * @returns How a message names them: "a number or a duration".
 */
function describeKinds(kinds: Kinds): string {
	return kinds.map(describeFormulaKind).join(' or ');
}

/**
 * @param index The index of an argument.
 * @returns How a message names it: "first", "second".
 */
function ordinal(index: number): string {
	return ORDINALS[index] ?? `${index + 1}th`;
}

/**
 * @param name The function.
 * @param index The argument at fault.
 * @param needed What the function needs there.
 * @param given The type it was given.
 * @returns The mismatch.
 */
function argumentMismatch(name: string, index: number, needed: string, given: FormulaType): IFormulaArgumentMismatch {
	return { argument: index, message: argumentMessage(name, index, needed, describeFormulaType(given)) };
}

/**
 * @param name The function.
 * @param index The argument at fault.
 * @param needed What the function needs there.
 * @param given How the type or the value it was given is named.
 * @returns The sentence the type checker and the evaluator both give for it.
 */
function argumentMessage(name: string, index: number, needed: string, given: string): string {
	return `${name} needs ${needed} as its ${ordinal(index)} value, not ${given}.`;
}

/**
 * The evaluator runs a formula the type checker never saw as well, so a function reads the kind of each value it is
 * given rather than trusting its signature.
 *
 * @param name The function.
 * @param index The argument.
 * @param needed What the function needs there.
 * @param value The value it was given.
 * @returns The fault for a value of another kind.
 */
function valueMismatch(name: string, index: number, needed: string, value: FormulaValue): IFormulaFault {
	return formulaTypeMismatch(argumentMessage(name, index, needed, describeFormulaValue(value)));
}

/**
 * @param definition A function whose arguments are of fixed kinds.
 * @param values The values it was given.
 * @returns The fault for the first value of a kind its parameter does not accept, or null.
 */
function misfitValue(definition: IPlainFunction, values: readonly FormulaValue[]): IFormulaFault | null {
	for (let index = 0; index < values.length; index += 1) {
		const value = values[index];
		const kinds = definition.parameters[index];
		const accepted = value === null || kinds.includes(value.type);

		if (!accepted) {
			return valueMismatch(definition.name, index, describeKinds(kinds), value);
		}
	}

	return null;
}

/**
 * @param definition A function whose arguments are of fixed kinds.
 * @returns The function of the catalogue.
 */
function plainFunction(definition: IPlainFunction): IFormulaEagerFunction {
	const optional = definition.optional ?? 0;

	return {
		name: definition.name,
		minArguments: definition.parameters.length - optional,
		maxArguments: definition.parameters.length,
		resultType: (argumentTypes) => {
			for (let index = 0; index < argumentTypes.length; index += 1) {
				const kinds = definition.parameters[index];

				if (!isFormulaKind(argumentTypes[index], ...kinds, 'null')) {
					return argumentMismatch(definition.name, index, describeKinds(kinds), argumentTypes[index]);
				}
			}

			if (typeof definition.result === 'function') {
				return definition.result(argumentTypes);
			}

			return definition.result;
		},
		evaluate: (values, context) => {
			const misfit = misfitValue(definition, values);

			if (misfit !== null) {
				return misfit;
			}

			return definition.evaluate(values as readonly NonNullable<FormulaValue>[], context);
		}
	};
}

/**
 * @param argumentTypes The types of a call's arguments.
 * @returns The type of the first one, the result type of a function that returns what it is given.
 */
function sameAsFirst(argumentTypes: readonly FormulaType[]): FormulaType {
	return argumentTypes[0];
}

/**
 * @param value A computed number or duration.
 * @returns Its decimal: the number, or the seconds of the duration.
 */
function decimalPart(value: FormulaValue): IDecimal {
	if (value !== null && value.type === 'number') {
		return value.value;
	}

	if (value !== null && value.type === 'duration') {
		return value.seconds;
	}

	return ZERO_DECIMAL;
}

/**
 * @param value A computed text.
 * @returns The text.
 */
function textOf(value: FormulaValue): string {
	if (value !== null && value.type === 'text') {
		return value.value;
	}

	return '';
}

/**
 * @param value A computed date or date and time.
 * @returns The day it falls on, in UTC for a date and time.
 */
function dayOf(value: FormulaValue): number {
	if (value !== null && value.type === 'datetime') {
		return dayNumberOfInstant(value.instant);
	}

	if (value !== null && value.type === 'date') {
		return value.day;
	}

	return 0;
}

/**
 * @param name The function.
 * @param value The value given as its list.
 * @param needed What the function needs, for the fault.
 * @param elementKinds The kinds the list's values may have, or null for any.
 * @returns The list, or the fault for a value that is not a list of those kinds.
 */
function listArgument(
	name: string,
	value: FormulaValue,
	needed: string,
	elementKinds: Kinds | null
): IFormulaListValue | IFormulaFault {
	if (value === null || value.type !== 'list') {
		return valueMismatch(name, 0, needed, value);
	}

	const elementAccepted = elementKinds === null || isFormulaKind(value.element, ...elementKinds, 'null');

	if (!elementAccepted) {
		return valueMismatch(name, 0, needed, value);
	}

	return value;
}

/**
 * @param name The function.
 * @param value A computed number that must be a whole number.
 * @param what What the number is, for the fault.
 * @returns The whole number, or the fault.
 */
function wholeNumber(name: string, value: FormulaValue, what: string): number | IFormulaFault {
	const whole = decimalToSafeInteger(decimalPart(value));

	if (whole === null) {
		return formulaFault(FormulaErrorCode.INVALID_ARGUMENT, `The ${what} of ${name} must be a whole number.`);
	}

	return whole;
}

/**
 * @param day A day number.
 * @returns The date value, or the fault when the day falls outside the years 1 to 9999.
 */
function dateResult(day: number): FormulaComputed {
	if (!isDayNumberInRange(day)) {
		return formulaFault(FormulaErrorCode.INVALID_DATE, 'The result is a date outside the years 1 to 9999.');
	}

	return dateValue(day);
}

/**
 * @param value A computed number.
 * @returns The number value of a whole number held as a `number`.
 */
function wholeNumberValue(value: number): FormulaValue {
	return { type: 'number', value: decimalFromInteger(value) };
}

/**
 * @param list A list.
 * @param context The call context, whose budget pays one step per value.
 * @returns The values of the list that are not empty, or the fault of a spent budget.
 */
function presentItems(
	list: IFormulaListValue,
	context: IFormulaCallContext
): NonNullable<FormulaValue>[] | IFormulaFault {
	const spent = context.spend(list.items.length);

	if (spent !== null) {
		return spent;
	}

	return list.items.filter((item): item is NonNullable<FormulaValue> => item !== null);
}

/**
 * @param values Values of one kind with an order.
 * @param wanted -1 for the least, 1 for the greatest.
 * @param context The call context, whose budget pays for the characters of each two texts compared.
 * @returns The extreme value, empty when there is none, or the fault of a spent budget.
 */
function extreme(
	values: readonly NonNullable<FormulaValue>[],
	wanted: -1 | 1,
	context: IFormulaCallContext
): FormulaComputed {
	let best: FormulaValue = null;

	for (const value of values) {
		if (best === null) {
			best = value;
			continue;
		}

		const order = compareWithinBudget(value, best, context.spend);

		if (isFormulaFault(order)) {
			return order;
		}

		if (order === wanted) {
			best = value;
		}
	}

	return best;
}

/**
 * @param name `min` or `max`.
 * @param values Two or more values, not empty.
 * @param wanted -1 for the least, 1 for the greatest.
 * @param context The call context, whose budget pays for the texts compared.
 * @returns The extreme value, or the fault for values of different kinds or of a kind without an order.
 */
function extremeOfValues(
	name: string,
	values: readonly NonNullable<FormulaValue>[],
	wanted: -1 | 1,
	context: IFormulaCallContext
): FormulaComputed {
	const kind = values[0].type;

	if (!ORDERED_KINDS.includes(kind)) {
		return valueMismatch(name, 0, describeKinds(ORDERED_KINDS), values[0]);
	}

	for (let index = 1; index < values.length; index += 1) {
		if (values[index].type !== kind) {
			return valueMismatch(name, index, describeKinds([kind]), values[index]);
		}
	}

	return extreme(values, wanted, context);
}

/**
 * @param name `min` or `max`.
 * @param wanted -1 for the least, 1 for the greatest.
 * @returns The function: of one list, or of two or more values of one kind.
 */
function extremeFunction(name: string, wanted: -1 | 1): IFormulaEagerFunction {
	return {
		name,
		minArguments: 1,
		maxArguments: Number.POSITIVE_INFINITY,
		resultType: (argumentTypes) => extremeType(name, argumentTypes),
		evaluate: (values, context) => {
			if (values.length > 1) {
				return extremeOfValues(name, values as NonNullable<FormulaValue>[], wanted, context);
			}

			const list = listArgument(name, values[0], ORDERED_LIST, ORDERED_KINDS);

			if (isFormulaFault(list)) {
				return list;
			}

			const items = presentItems(list, context);

			if (isFormulaFault(items)) {
				return items;
			}

			return extreme(items, wanted, context);
		}
	};
}

/**
 * @param name `min` or `max`.
 * @param argumentTypes The types of a call's arguments.
 * @returns The type of the result, or why the arguments do not fit.
 */
function extremeType(name: string, argumentTypes: readonly FormulaType[]): FormulaType | IFormulaArgumentMismatch {
	if (argumentTypes.length === 1) {
		const list = argumentTypes[0];

		if (list.kind === 'null') {
			return FormulaTypes.null;
		}

		const orderedList = list.kind === 'list' && isFormulaKind(list.element, ...ORDERED_KINDS);

		if (!orderedList) {
			return argumentMismatch(name, 0, ORDERED_LIST, list);
		}

		return list.element;
	}

	return sharedType(name, argumentTypes, ORDERED_KINDS);
}

/**
 * @param name The function.
 * @param argumentTypes The types of a call's arguments, which must all be of one type.
 * @param kinds The kinds that type may have, or null for any.
 * @returns The shared type, or the argument that does not share it.
 */
function sharedType(
	name: string,
	argumentTypes: readonly FormulaType[],
	kinds: Kinds | null
): FormulaType | IFormulaArgumentMismatch {
	let shared: FormulaType = FormulaTypes.null;

	for (let index = 0; index < argumentTypes.length; index += 1) {
		const unified = unifyFormulaTypes(shared, argumentTypes[index]);

		if (unified === null) {
			return {
				argument: index,
				message: `The values of ${name} must be of one kind; here ${describeFormulaType(shared)} and ${describeFormulaType(argumentTypes[index])}.`
			};
		}

		shared = unified;
	}

	const kindAllowed = kinds === null || isFormulaKind(shared, ...kinds, 'null');

	if (!kindAllowed) {
		return argumentMismatch(name, 0, describeKinds(kinds ?? []), shared);
	}

	return shared;
}

/**
 * @param name `round`, `round_up` or `round_down`.
 * @param rounding How the function rounds.
 * @returns The function: to a whole number, or to a multiple of its step.
 */
function roundingFunction(name: string, rounding: DecimalRounding): IFormulaEagerFunction {
	return plainFunction({
		name,
		parameters: [['number'], ['number']],
		optional: 1,
		result: FormulaTypes.number,
		evaluate: (values) => {
			let step: IDecimal = decimalFromInteger(1);

			if (values.length > 1) {
				step = decimalPart(values[1]);
			}

			if (compareDecimals(step, ZERO_DECIMAL) <= 0) {
				return formulaFault(FormulaErrorCode.INVALID_ARGUMENT, `The step of ${name} must be above zero.`);
			}

			const steps = divideDecimals(decimalPart(values[0]), step, 0, rounding) ?? ZERO_DECIMAL;

			return fittedNumber(multiplyDecimals(steps, step));
		}
	});
}

/**
 * @param text A text.
 * @param index The index of a UTF-16 code unit in it, below its length.
 * @returns How many code units the character starting there takes: two for a pair of surrogates, one otherwise (a lone
 * surrogate included), as the string iterator and `Array.from` count characters.
 */
function characterWidth(text: string, index: number): number {
	const codePoint = text.codePointAt(index) ?? 0;

	return codePoint >= FIRST_SUPPLEMENTARY_CODE_POINT ? 2 : 1;
}

/**
 * @param text A text.
 * @returns How many characters it holds, a pair of surrogates counting as one, counted without building an array of
 * them.
 */
function characterCount(text: string): number {
	let count = 0;

	for (let index = 0; index < text.length; index += characterWidth(text, index)) {
		count += 1;
	}

	return count;
}

/**
 * @param text A text.
 * @param count A number of characters, zero or more.
 * @returns The index of the code unit that follows the first `count` characters; the text's length when it holds
 * fewer.
 */
function indexAfterCharacters(text: string, count: number): number {
	let index = 0;

	for (let taken = 0; taken < count && index < text.length; taken += 1) {
		index += characterWidth(text, index);
	}

	return index;
}

/**
 * @param name `left` or `right`.
 * @param take Takes a number of characters from a text.
 * @returns The function.
 */
function sliceFunction(name: string, take: (text: string, count: number) => string): IFormulaEagerFunction {
	return plainFunction({
		name,
		parameters: [['text'], ['number']],
		result: FormulaTypes.text,
		evaluate: ([text, count], context) => {
			const whole = wholeNumber(name, count, 'count');

			if (isFormulaFault(whole)) {
				return whole;
			}

			if (whole < 0) {
				return formulaFault(FormulaErrorCode.INVALID_ARGUMENT, `The count of ${name} must be zero or more.`);
			}

			const read = textOf(text);
			const spent = spendTextSteps(context.spend, read.length);

			if (spent !== null) {
				return spent;
			}

			return textValue(take(read, whole));
		}
	});
}

/**
 * @param name A function of one text.
 * @param transform What it does to the text.
 * @returns The function. The text read is paid for before it is changed. A change of case can make a text longer
 * (`upper("ß")` is `SS`), at most three times as long, so the result is measured against the longest text a formula
 * holds once it is built.
 */
function textFunction(name: string, transform: (text: string) => string): IFormulaEagerFunction {
	return plainFunction({
		name,
		parameters: [['text']],
		result: FormulaTypes.text,
		evaluate: ([text], context) => {
			const read = textOf(text);
			const readSpent = spendTextSteps(context.spend, read.length);

			if (readSpent !== null) {
				return readSpent;
			}

			const result = fittedText(transform(read));

			if (isFormulaFault(result)) {
				return result;
			}

			const writeSpent = spendTextSteps(context.spend, result.value.length);

			if (writeSpent !== null) {
				return writeSpent;
			}

			return result;
		}
	});
}

/**
 * @param name A test of a text against another.
 * @param test The test.
 * @returns The function.
 */
function textTestFunction(name: string, test: (text: string, part: string) => boolean): IFormulaEagerFunction {
	return plainFunction({
		name,
		parameters: [['text'], ['text']],
		result: FormulaTypes.boolean,
		evaluate: ([text, part], context) => {
			const searched = textOf(text);
			const sought = textOf(part);
			const spent = spendTextSteps(context.spend, searched.length + sought.length);

			if (spent !== null) {
				return spent;
			}

			return booleanValue(test(searched, sought));
		}
	});
}

/**
 * @param name A part of a date.
 * @param part Which part.
 * @returns The function, of a date or a date and time (in UTC).
 */
function datePartFunction(name: string, part: 'year' | 'month' | 'day'): IFormulaEagerFunction {
	return plainFunction({
		name,
		parameters: [['date', 'datetime']],
		result: FormulaTypes.number,
		evaluate: ([value]) => wholeNumberValue(calendarDayOf(dayOf(value))[part])
	});
}

/**
 * @param name A count of time between two dates.
 * @param count How it counts.
 * @returns The function.
 */
function betweenFunction(name: string, count: (start: number, end: number) => number): IFormulaEagerFunction {
	return plainFunction({
		name,
		parameters: [['date'], ['date']],
		result: FormulaTypes.number,
		evaluate: ([start, end]) => wholeNumberValue(count(dayOf(start), dayOf(end)))
	});
}

/**
 * @param name A function that moves a date.
 * @param move How it moves it.
 * @returns The function.
 */
function dateShiftFunction(name: string, move: (day: number, count: number) => number): IFormulaEagerFunction {
	return plainFunction({
		name,
		parameters: [['date'], ['number']],
		result: FormulaTypes.date,
		evaluate: ([date, count]) => {
			const whole = wholeNumber(name, count, 'count');

			if (isFormulaFault(whole)) {
				return whole;
			}

			return dateResult(move(dayOf(date), whole));
		}
	});
}

/**
 * @param name A function that makes a duration.
 * @param unit The seconds in its unit.
 * @returns The function.
 */
function durationFunction(name: string, unit: IDecimal): IFormulaEagerFunction {
	return plainFunction({
		name,
		parameters: [['number']],
		result: FormulaTypes.duration,
		evaluate: ([count]) => fittedDuration(multiplyDecimals(decimalPart(count), unit))
	});
}

/**
 * @param name A function that measures a duration.
 * @param unit The seconds in its unit.
 * @returns The function.
 */
function measureFunction(name: string, unit: IDecimal): IFormulaEagerFunction {
	return plainFunction({
		name,
		parameters: [['duration']],
		result: FormulaTypes.number,
		evaluate: ([duration]) => {
			const measured = divideExactly(decimalPart(duration), unit);

			if (isFormulaFault(measured)) {
				return measured;
			}

			return fittedNumber(measured);
		}
	});
}

/**
 * @param list A list of numbers or durations.
 * @param total The total of its values.
 * @returns The total as the list's kind: a number, or a duration.
 */
function totalOfKind(list: IFormulaListValue, total: IDecimal): FormulaComputed {
	if (list.element.kind === 'duration') {
		return fittedDuration(total);
	}

	return fittedNumber(total);
}

/**
 * @param name A function of a list of numbers or durations.
 * @param combine What it makes of the values that are not empty and of their total.
 * @returns The function.
 */
function totalFunction(
	name: string,
	combine: (list: IFormulaListValue, count: number, total: IDecimal) => FormulaComputed
): IFormulaEagerFunction {
	return {
		name,
		minArguments: 1,
		maxArguments: 1,
		resultType: ([list]) => {
			if (list.kind === 'null') {
				return FormulaTypes.null;
			}

			const totalList = list.kind === 'list' && isFormulaKind(list.element, ...TOTAL_KINDS);

			if (!totalList) {
				return argumentMismatch(name, 0, TOTAL_LIST, list);
			}

			return list.element;
		},
		evaluate: ([value], context) => {
			const list = listArgument(name, value, TOTAL_LIST, TOTAL_KINDS);

			if (isFormulaFault(list)) {
				return list;
			}

			const items = presentItems(list, context);

			if (isFormulaFault(items)) {
				return items;
			}

			const total = items.reduce((sum, item) => addDecimals(sum, decimalPart(item)), ZERO_DECIMAL);

			return combine(list, items.length, total);
		}
	};
}

/** `if(condition, then, else)`: computes only the branch it takes; an empty condition takes `else`. */
const IF: FormulaFunction = {
	name: 'if',
	lazy: true,
	minArguments: 3,
	maxArguments: 3,
	resultType: ([condition, then, otherwise]) => {
		if (!isFormulaKind(condition, 'boolean', 'null')) {
			return argumentMismatch('if', 0, 'a yes-or-no value', condition);
		}

		const branches = unifyFormulaTypes(then, otherwise);

		if (branches === null) {
			return {
				argument: 2,
				message: `The two results of if must be of one kind; here ${describeFormulaType(then)} and ${describeFormulaType(otherwise)}.`
			};
		}

		return branches;
	},
	evaluate: ([condition, then, otherwise]) => {
		const value = condition();

		if (isFormulaFault(value)) {
			return value;
		}

		const decided = conditionOf(value, 'if');

		if (isFormulaFault(decided)) {
			return decided;
		}

		if (decided === true) {
			return then();
		}

		return otherwise();
	}
};

/** `coalesce(a, b, …)`: the first value that is not empty, computing no further. */
const COALESCE: FormulaFunction = {
	name: 'coalesce',
	lazy: true,
	minArguments: 2,
	maxArguments: Number.POSITIVE_INFINITY,
	resultType: (argumentTypes) => sharedType('coalesce', argumentTypes, null),
	evaluate: (args) => {
		for (const argument of args) {
			const value = argument();

			if (value !== null) {
				return value;
			}
		}

		return null;
	}
};

/** `is_blank(value)`: true when nothing is there: an empty value, an empty text or an empty list. */
const IS_BLANK: FormulaFunction = {
	name: 'is_blank',
	acceptsEmpty: true,
	minArguments: 1,
	maxArguments: 1,
	resultType: () => FormulaTypes.boolean,
	evaluate: ([value]) => {
		if (value === null) {
			return booleanValue(true);
		}

		if (value.type === 'text') {
			return booleanValue(value.value.length === 0);
		}

		if (value.type === 'list') {
			return booleanValue(value.items.length === 0);
		}

		return booleanValue(false);
	}
};

/** `abs(number)` and `abs(duration)`. */
const ABS: FormulaFunction = plainFunction({
	name: 'abs',
	parameters: [['number', 'duration']],
	result: sameAsFirst,
	evaluate: ([value]) => {
		if (value.type === 'duration') {
			return durationValue(absoluteDecimal(value.seconds));
		}

		return fittedNumber(absoluteDecimal(decimalPart(value)));
	}
});

/**
 * @param list A list.
 * @param part The value looked for.
 * @param context The call context, whose budget pays one step per value of the list.
 * @returns Whether the list holds the value, or the fault for a list of records or lists, a value that is not a single
 * one, which nothing equals, or a spent budget.
 */
function listContains(list: IFormulaListValue, part: FormulaValue, context: IFormulaCallContext): FormulaComputed {
	if (part === null) {
		return null;
	}

	if (!isFormulaKind(list.element, ...FORMULA_SCALAR_KINDS, 'null')) {
		const listType = describeFormulaType(FormulaTypes.list(list.element));

		return formulaTypeMismatch(`contains looks for a single value in a list, so it cannot search ${listType}.`);
	}

	const several = part.type === 'list' || part.type === 'record';

	if (several) {
		return formulaTypeMismatch(`contains looks for a single value in a list, not ${describeFormulaValue(part)}.`);
	}

	// A value of another kind than the list's equals none of its values, so the search could only answer "no".
	const otherKind = list.element.kind !== 'null' && part.type !== list.element.kind;

	if (otherKind) {
		return valueMismatch('contains', 1, describeFormulaType(list.element), part);
	}

	const spent = context.spend(list.items.length);

	if (spent !== null) {
		return spent;
	}

	return listHolds(list, part, context);
}

/**
 * @param list A list of single values.
 * @param part A single value.
 * @param context The call context, whose budget pays for the characters of each two texts compared.
 * @returns Whether a value of the list equals the part, stopping at the first that does, or the fault of a spent
 * budget.
 */
function listHolds(list: IFormulaListValue, part: FormulaValue, context: IFormulaCallContext): FormulaComputed {
	for (const item of list.items) {
		const order = compareWithinBudget(item, part, context.spend);

		if (isFormulaFault(order)) {
			return order;
		}

		if (order === 0) {
			return booleanValue(true);
		}
	}

	return booleanValue(false);
}

/**
 * @param container The text looked in.
 * @param part The text looked for.
 * @param context The call context, whose budget pays for the characters of both texts.
 * @returns Whether the text holds the part as it is, or the fault for a value that is not a text or a spent budget.
 */
function textContains(container: FormulaValue, part: FormulaValue, context: IFormulaCallContext): FormulaComputed {
	if (container === null || container.type !== 'text') {
		return valueMismatch('contains', 0, 'a text or a list', container);
	}

	if (part === null || part.type !== 'text') {
		return valueMismatch('contains', 1, 'a text', part);
	}

	const spent = spendTextSteps(context.spend, container.value.length + part.value.length);

	if (spent !== null) {
		return spent;
	}

	return booleanValue(container.value.includes(part.value));
}

/** `contains(text, part)`, and `contains(list, value)` for a list holding the value. */
const CONTAINS: FormulaFunction = {
	name: 'contains',
	minArguments: 2,
	maxArguments: 2,
	resultType: ([container, part]) => {
		if (container.kind === 'list') {
			// A record or a list has no equality in the language, so a list of them could only ever answer "no".
			if (!isFormulaKind(container.element, ...FORMULA_SCALAR_KINDS, 'null')) {
				return {
					argument: null,
					message: `contains looks for a single value in a list, so it cannot search ${describeFormulaType(container)}.`
				};
			}

			const sameKind = unifyFormulaTypes(container.element, part) !== null;

			if (!sameKind) {
				return argumentMismatch('contains', 1, describeFormulaType(container.element), part);
			}

			return FormulaTypes.boolean;
		}

		if (!isFormulaKind(container, 'text', 'null')) {
			return argumentMismatch('contains', 0, 'a text or a list', container);
		}

		if (!isFormulaKind(part, 'text', 'null')) {
			return argumentMismatch('contains', 1, 'a text', part);
		}

		return FormulaTypes.boolean;
	},
	evaluate: ([container, part], context) => {
		if (container !== null && container.type === 'list') {
			return listContains(container, part, context);
		}

		return textContains(container, part, context);
	}
};

/** `today()`: the day the evaluation was given as today. */
const TODAY: FormulaFunction = plainFunction({
	name: 'today',
	parameters: [],
	result: FormulaTypes.date,
	evaluate: (_values, context) => dateValue(context.today)
});

/**
 * @param values A year, a month and a day.
 * @returns The day of the calendar they name, or null when they name none.
 */
function calendarDayFrom(values: readonly FormulaValue[]): ICalendarDay | null {
	const year = decimalToSafeInteger(decimalPart(values[0]));
	const month = decimalToSafeInteger(decimalPart(values[1]));
	const day = decimalToSafeInteger(decimalPart(values[2]));

	if (year === null || month === null) {
		return null;
	}

	if (day === null || !isCalendarDay(year, month, day)) {
		return null;
	}

	return { year, month, day };
}

/** `date(year, month, day)`. */
const DATE: FormulaFunction = plainFunction({
	name: 'date',
	parameters: [['number'], ['number'], ['number']],
	result: FormulaTypes.date,
	evaluate: (values) => {
		const parts = calendarDayFrom(values);

		if (parts === null) {
			const written = values.map((value) => formatDecimal(decimalPart(value))).join('-');

			return formulaFault(FormulaErrorCode.INVALID_DATE, `There is no day ${written} in the calendar.`);
		}

		return dateValue(dayNumberOf(parts));
	}
});

/** `len(text)`: how many characters the text holds, a pair of surrogates (an emoji, say) counting as one. */
const LEN: FormulaFunction = plainFunction({
	name: 'len',
	parameters: [['text']],
	result: FormulaTypes.number,
	evaluate: ([text], context) => {
		const read = textOf(text);
		const spent = spendTextSteps(context.spend, read.length);

		if (spent !== null) {
			return spent;
		}

		return wholeNumberValue(characterCount(read));
	}
});

/** `sum(list)`: the total of the values that are not empty; zero for none. */
const SUM: FormulaFunction = totalFunction('sum', (list, _count, total) => totalOfKind(list, total));

/** `average(list)`: the mean of the values that are not empty; empty for none. */
const AVERAGE: FormulaFunction = totalFunction('average', (list, count, total) => {
	if (count === 0) {
		return null;
	}

	const mean = divideExactly(total, decimalFromInteger(count));

	if (isFormulaFault(mean)) {
		return mean;
	}

	return totalOfKind(list, mean);
});

/** `count(list)`: how many values are not empty. */
const COUNT: FormulaFunction = {
	name: 'count',
	minArguments: 1,
	maxArguments: 1,
	resultType: ([list]) => {
		const listOrEmpty = isFormulaKind(list, 'list', 'null');

		if (!listOrEmpty) {
			return argumentMismatch('count', 0, 'a list', list);
		}

		return FormulaTypes.number;
	},
	evaluate: ([value], context) => {
		const list = listArgument('count', value, 'a list', null);

		if (isFormulaFault(list)) {
			return list;
		}

		const items = presentItems(list, context);

		if (isFormulaFault(items)) {
			return items;
		}

		return wholeNumberValue(items.length);
	}
};

/** Every function of the language, in the order the file comment lists them. */
const BUILT_IN_DEFINITIONS: readonly FormulaFunction[] = [
	IF,
	COALESCE,
	IS_BLANK,
	ABS,
	roundingFunction('round', DecimalRounding.HALF_AWAY_FROM_ZERO),
	roundingFunction('round_up', DecimalRounding.CEILING),
	roundingFunction('round_down', DecimalRounding.FLOOR),
	extremeFunction('min', -1),
	extremeFunction('max', 1),
	LEN,
	textFunction('lower', (text) => text.toLowerCase()),
	textFunction('upper', (text) => text.toUpperCase()),
	textFunction('trim', (text) => text.trim()),
	sliceFunction('left', (text, count) => text.slice(0, indexAfterCharacters(text, count))),
	sliceFunction('right', (text, count) =>
		text.slice(indexAfterCharacters(text, Math.max(0, characterCount(text) - count)))
	),
	CONTAINS,
	textTestFunction('starts_with', (text, part) => text.startsWith(part)),
	textTestFunction('ends_with', (text, part) => text.endsWith(part)),
	TODAY,
	DATE,
	datePartFunction('year', 'year'),
	datePartFunction('month', 'month'),
	datePartFunction('day', 'day'),
	dateShiftFunction('add_days', (day, count) => day + count),
	dateShiftFunction('add_months', addMonthsToDay),
	betweenFunction('days_between', (start, end) => end - start),
	betweenFunction('months_between', wholeMonthsBetween),
	betweenFunction('years_between', (start, end) => Math.trunc(wholeMonthsBetween(start, end) / 12)),
	durationFunction('hours', SECONDS_PER_HOUR),
	durationFunction('minutes', SECONDS_PER_MINUTE),
	measureFunction('to_hours', SECONDS_PER_HOUR),
	measureFunction('to_minutes', SECONDS_PER_MINUTE),
	SUM,
	COUNT,
	AVERAGE
];

/**
 * The functions of the language, frozen: every catalogue holds these same objects, so one a feature changed would be
 * changed for every formula.
 */
const BUILT_IN_FUNCTIONS: ReadonlyArray<Readonly<FormulaFunction>> = BUILT_IN_DEFINITIONS.map((definition) =>
	Object.freeze(definition)
);

/**
 * The catalogue with more functions: a feature's own, such as a lookup in its tables.
 *
 * @param extra The functions to add, named in lower case.
 * @returns The catalogue.
 * @throws Error when an added function takes the name of one already there: a name means one thing in every
 * formula, so a feature cannot redefine `round` for its own formulas. This is a mistake in code, not in a formula.
 */
export function createFormulaFunctions(extra: readonly FormulaFunction[] = []): FormulaFunctions {
	const catalogue = new Map<string, Readonly<FormulaFunction>>();

	for (const definition of [...BUILT_IN_FUNCTIONS, ...extra]) {
		if (catalogue.has(definition.name)) {
			throw new Error(`The formula function "${definition.name}" is defined twice.`);
		}

		catalogue.set(definition.name, definition);
	}

	return catalogue;
}

/** The functions every formula may call. */
export const FORMULA_FUNCTIONS: FormulaFunctions = createFormulaFunctions();

/**
 * Finds the function a call names. A name of the language keeps its built-in meaning whatever the caller passes, so
 * the type checker and the evaluator resolve every call to the same function; the caller's functions only add names.
 *
 * @param name The lower-case name of the call.
 * @param supplied The functions the caller passed, if any.
 * @returns The function, or undefined when neither the language nor the caller has one of that name.
 */
export function resolveFormulaFunction<T extends IFormulaFunctionSignature>(
	name: string,
	supplied: ReadonlyMap<string, T> | undefined
): T | Readonly<FormulaFunction> | undefined {
	return FORMULA_FUNCTIONS.get(name) ?? supplied?.get(name);
}

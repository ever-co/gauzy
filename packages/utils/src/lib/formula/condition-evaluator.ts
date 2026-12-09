import { IPatternVerdict, RULE_MAX_MATCH_INPUT } from '../pattern-safety';
import { RULE_MATCHES_PATTERN_OPTIONS, sanitizeRegExp } from '../pattern-screen';
import { IDecimal, compareDecimals, formatDecimal, parseDecimal } from './decimal';
import { FormulaNode } from './formula-ast';
import { FormulaErrorCode, IFormulaError } from './formula-error';
import { describeFormulaValue, readStoredBoolean } from './formula-value';
import { IFormulaEvaluationOptions, evaluateFormula } from './evaluator';

/**
 * The condition evaluator a browser and a server share.
 *
 * A condition is either a set of rows of the platform's `rule` table (attribute, operator, value; the rows of one
 * group joined by "and", the groups by "or") or a yes-or-no formula. A form evaluates them as its user types and the
 * server evaluates them again before it saves, so both must reach the same verdict on every input: this file imports
 * nothing a browser lacks, and its conformance suite replays the cases of the server's rule evaluator.
 *
 * The rules that make a mistake narrow a condition rather than widen it are those of the rule evaluator:
 *
 * 1. An attribute the context does not hold makes its row false, before negation, so `NOT` over an attribute nobody
 *    configured cannot match everything.
 * 2. A value that cannot be read in the row's value type is treated the same way, and so is an operator this build
 *    does not know.
 * 3. Decimals are compared exactly, never through a binary floating point number.
 *
 * One reading differs from the server's rule evaluator on purpose: a `DATE` text written as a date and time without
 * an offset, such as `2026-01-15T09:00:00`, is read in UTC. `Date.parse` reads it in the device's time zone, so a
 * browser in another zone than the server would reach another verdict.
 */

/** The comparisons a condition row performs: the values of the rule operators of the platform. */
export const CONDITION_OPERATORS = [
	'EQ',
	'NEQ',
	'IN',
	'NOT_IN',
	'GT',
	'GTE',
	'LT',
	'LTE',
	'CONTAINS',
	'STARTS_WITH',
	'ENDS_WITH',
	'BETWEEN',
	'IS_NULL',
	'MATCHES'
] as const;

/** A comparison a condition row performs. */
export type ConditionOperator = (typeof CONDITION_OPERATORS)[number];

/** The types a condition row compares in: the values of the rule value types of the platform. */
export const CONDITION_VALUE_TYPES = ['STRING', 'NUMBER', 'DECIMAL', 'BOOLEAN', 'DATE', 'ENUM'] as const;

/** A type a condition row compares in. */
export type ConditionValueType = (typeof CONDITION_VALUE_TYPES)[number];

/**
 * One condition: a row of the `rule` table as the API sends it. An `IRule` is one.
 */
export interface IConditionRow {
	id?: string;

	/** The dotted path into the context, such as `customer.groups.code`. */
	attribute: string;

	/** One of {@link CONDITION_OPERATORS}; any other operator never matches. */
	operator: string;

	value?: unknown;

	/** One of {@link CONDITION_VALUE_TYPES}; `STRING` when left out. */
	valueType?: string;

	/** Negates the row's verdict, after the attribute was found and its value read. */
	isNegated?: boolean;

	/** Rows of one group are joined by "and", the groups by "or". */
	groupIndex?: number;

	/** The order of the rows of a group in the trace. */
	priority?: number;

	/** A row set to false is left out, unless the caller asks for inactive rows. */
	isActive?: boolean;
}

/** What a condition is evaluated against: the record, the user, the device, today, by dotted path. */
export type ConditionContext = Readonly<Record<string, unknown>>;

/** What a set of rows decided, and why. */
export interface IConditionEvaluation {
	matched: boolean;

	/** Rows that matched, by id, or by attribute for a row without one. */
	matchedRules: string[];

	/** Rows that did not match. */
	failedRules: string[];

	/** Attributes the context does not hold. */
	unresolvedAttributes: string[];

	/** Attributes whose value could not be read in their row's value type. */
	coercionFailures: string[];
}

/** The part of an evaluation one row contributes to. */
export type ConditionTrace = Pick<IConditionEvaluation, 'unresolvedAttributes' | 'coercionFailures'>;

/** How rows are evaluated. */
export interface IConditionOptions {
	/** Evaluates the rows an administrator deactivated too. Off by default: a disabled row restricts nothing. */
	includeInactive?: boolean;

	/**
	 * Told when a `MATCHES` pattern is refused by the pattern screen, once per pattern: the verdict is kept with the
	 * compiled patterns, so a later evaluation of the same pattern is not told again.
	 */
	onRefusedPattern?: (pattern: string, verdict: IPatternVerdict) => void;
}

/** The outcome of resolving a dotted path. */
export interface IResolvedConditionPath {
	resolved: boolean;
	value?: unknown;
}

/**
 * A value read in the type its row compares in, with its text, which `CONTAINS` looks for in a text attribute.
 */
type Comparable =
	| { kind: 'decimal'; text: string; decimal: IDecimal }
	| { kind: 'date'; text: string; instant: number }
	| { kind: 'boolean' | 'string'; text: string };

/** What an operator decided, and whether it could decide at all. */
interface IOperatorOutcome {
	matched: boolean;
	coercionFailed: boolean;
}

/** A `MATCHES` pattern as the cache keeps it. */
interface ICompiledPattern {
	/** The pattern compiled from the anchored source the screen hands back, or null for one it cannot run. */
	compiled: RegExp | null;

	/** The screen's verdict when it refused the pattern. */
	refusal: IPatternVerdict | null;

	/** Whether a caller was told of the refusal. */
	reported: boolean;
}

/**
 * Compiled `MATCHES` patterns, by pattern. A pattern is compiled and screened once rather than on every keystroke,
 * and the cache is emptied when full so that many distinct patterns cannot grow it without end.
 */
const compiledPatterns = new Map<string, ICompiledPattern>();
const MAX_COMPILED_PATTERNS = 500;

/** The outcome of a comparison that could not be made. */
const COERCION_FAILURE: Readonly<IOperatorOutcome> = Object.freeze({ matched: false, coercionFailed: true });

/**
 * @param value A value along a path.
 * @returns True when a path can go on into it.
 */
function holdsFields(value: unknown): value is object {
	return value !== null && typeof value === 'object';
}

/**
 * Resolves a dotted path against a context.
 *
 * Only own properties are followed: a path is authored by an administrator and the context is live, and the
 * prototype chain would let `constructor.name` resolve to something that is not part of the context at all.
 *
 * @param context The context.
 * @param path The dotted path.
 * @returns Whether the path resolved, and its value when it did.
 */
export function resolveConditionPath(
	context: ConditionContext | null | undefined,
	path: string
): IResolvedConditionPath {
	const usableContext = holdsFields(context);
	const usablePath = typeof path === 'string' && path !== '';

	if (!usableContext || !usablePath) {
		return { resolved: false };
	}

	let current: unknown = context;

	for (const segment of path.split('.')) {
		if (segment === '' || !holdsFields(current)) {
			return { resolved: false };
		}

		if (!Object.prototype.hasOwnProperty.call(current, segment)) {
			return { resolved: false };
		}

		current = (current as Record<string, unknown>)[segment];
	}

	return { resolved: true, value: current };
}

/**
 * @param value A value.
 * @returns The value as an exact decimal comparable, or null.
 */
function decimalComparable(value: unknown): Comparable | null {
	const readable = ['bigint', 'number', 'string'].includes(typeof value);

	if (!readable) {
		return null;
	}

	const decimal = parseDecimal(value);

	if (decimal === null) {
		return null;
	}

	return { kind: 'decimal', text: formatDecimal(decimal), decimal };
}

/**
 * @param value A value.
 * @returns The value as a yes-or-no comparable, or null.
 */
function booleanComparable(value: unknown): Comparable | null {
	const read = readStoredBoolean(value);

	if (read === null) {
		return null;
	}

	return { kind: 'boolean', text: String(read) };
}

/** A date and time in ISO 8601 written without an offset, which `Date.parse` would read in the device's time zone. */
const DATE_TIME_WITHOUT_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/;

/**
 * @param text A date text.
 * @returns Its instant: in UTC for a date and time written without an offset, as for a date alone, so that every
 * device reads the same instant; as `Date.parse` reads it otherwise.
 */
function instantOfText(text: string): number {
	if (DATE_TIME_WITHOUT_OFFSET.test(text)) {
		return Date.parse(`${text}Z`);
	}

	return Date.parse(text);
}

/**
 * @param value A value: a `Date`, milliseconds since 1970, or a text `Date.parse` reads. A date-only text, and a
 * date and time written without an offset, are read in UTC.
 * @returns The value as an instant comparable, or null.
 */
function dateComparable(value: unknown): Comparable | null {
	if (value instanceof Date) {
		const instant = value.getTime();

		if (Number.isNaN(instant)) {
			return null;
		}

		return { kind: 'date', text: value.toISOString(), instant };
	}

	if (typeof value === 'number') {
		if (!Number.isFinite(value)) {
			return null;
		}

		return { kind: 'date', text: String(value), instant: value };
	}

	if (typeof value === 'string') {
		const instant = instantOfText(value);

		if (Number.isNaN(instant)) {
			return null;
		}

		return { kind: 'date', text: value, instant };
	}

	return null;
}

/**
 * @param value A value.
 * @param upperCase Whether the comparison ignores letter case, as enum values do.
 * @returns The value as a text comparable, trimmed, or null.
 */
function textComparable(value: unknown, upperCase: boolean): Comparable | null {
	const readable = ['string', 'number', 'boolean'].includes(typeof value);

	if (!readable) {
		return null;
	}

	const text = String(value).trim();

	if (upperCase) {
		return { kind: 'string', text: text.toUpperCase() };
	}

	return { kind: 'string', text };
}

/**
 * @param value A value.
 * @param valueType The type its row compares in.
 * @returns The comparable, or null when the value cannot be read in that type.
 */
function toComparable(value: unknown, valueType: string): Comparable | null {
	switch (valueType) {
		case 'NUMBER':
		case 'DECIMAL':
			return decimalComparable(value);
		case 'BOOLEAN':
			return booleanComparable(value);
		case 'DATE':
			return dateComparable(value);
		case 'ENUM':
			return textComparable(value, true);
		default:
			return textComparable(value, false);
	}
}

/**
 * @param values Values.
 * @param valueType The type their row compares in.
 * @returns The comparables of the values that can be read, or null when none can.
 */
function toComparableList(values: readonly unknown[], valueType: string): Comparable[] | null {
	const comparables: Comparable[] = [];

	for (const value of values) {
		const comparable = toComparable(value, valueType);

		if (comparable !== null) {
			comparables.push(comparable);
		}
	}

	if (comparables.length === 0) {
		return null;
	}

	return comparables;
}

/**
 * @param left A number.
 * @param right Another number.
 * @returns -1, 0 or 1.
 */
function orderOf(left: number, right: number): -1 | 0 | 1 {
	if (left === right) {
		return 0;
	}

	if (left < right) {
		return -1;
	}

	return 1;
}

/**
 * @param left A comparable.
 * @param right Another comparable.
 * @returns -1, 0 or 1, or null when the two are of different kinds.
 */
function compareComparables(left: Comparable, right: Comparable): -1 | 0 | 1 | null {
	if (left.kind !== right.kind) {
		return null;
	}

	if (left.kind === 'decimal' && right.kind === 'decimal') {
		return compareDecimals(left.decimal, right.decimal);
	}

	if (left.kind === 'date' && right.kind === 'date') {
		return orderOf(left.instant, right.instant);
	}

	if (left.text === right.text) {
		return 0;
	}

	if (left.text < right.text) {
		return -1;
	}

	return 1;
}

/**
 * @param left A comparable.
 * @param right Another comparable.
 * @returns True when the two stand for the same value.
 */
function equalComparables(left: Comparable, right: Comparable): boolean {
	return compareComparables(left, right) === 0;
}

/**
 * @param value The attribute's value.
 * @returns True when nothing is there: empty, an empty text or an empty list. A false flag and a zero are values.
 */
function isEmptyValue(value: unknown): boolean {
	if (value === null || value === undefined) {
		return true;
	}

	if (typeof value === 'string') {
		return value.length === 0;
	}

	if (Array.isArray(value)) {
		return value.length === 0;
	}

	return false;
}

/**
 * @param matched What the operator decided.
 * @returns The outcome of a comparison that could be made.
 */
function decided(matched: boolean): IOperatorOutcome {
	return { matched, coercionFailed: false };
}

/**
 * @param attributeValue The attribute's value: one value, or a list of them.
 * @param valueType The type the row compares in.
 * @returns The comparables of the value, or of the list's values that can be read; null when none can.
 */
function attributeComparables(attributeValue: unknown, valueType: string): Comparable[] | null {
	if (Array.isArray(attributeValue)) {
		return toComparableList(attributeValue, valueType);
	}

	const candidate = toComparable(attributeValue, valueType);

	if (candidate === null) {
		return null;
	}

	return [candidate];
}

/**
 * `EQ`, `NEQ`, `IN` and `NOT_IN`: a value equals one of the operands, a list attribute holds one of them. `EQ` with a
 * list operand is `IN`; a scalar operand of `IN` is a set of one. The negated operators are the negation of the
 * others, so the two spellings of one condition cannot drift apart.
 *
 * @param negated True for `NEQ` and `NOT_IN`.
 * @param attributeValue The attribute's value.
 * @param operand The row's operand.
 * @param valueType The type the row compares in.
 * @returns What the operator decided.
 */
function evaluateMembership(
	negated: boolean,
	attributeValue: unknown,
	operand: unknown,
	valueType: string
): IOperatorOutcome {
	let operandValues: readonly unknown[] = [operand];

	if (Array.isArray(operand)) {
		operandValues = operand;
	}

	const operands = toComparableList(operandValues, valueType);

	if (operands === null) {
		return COERCION_FAILURE;
	}

	const candidates = attributeComparables(attributeValue, valueType);

	if (candidates === null) {
		return COERCION_FAILURE;
	}

	const matched = candidates.some((candidate) => operands.some((entry) => equalComparables(candidate, entry)));

	if (negated) {
		return decided(!matched);
	}

	return decided(matched);
}

/**
 * @param operator `GT`, `GTE`, `LT` or `LTE`.
 * @param order How the attribute compares with the operand.
 * @returns Whether the ordering holds.
 */
function orderingHolds(operator: string, order: -1 | 0 | 1): boolean {
	switch (operator) {
		case 'GT':
			return order > 0;
		case 'GTE':
			return order >= 0;
		case 'LT':
			return order < 0;
		default:
			return order <= 0;
	}
}

/**
 * @param operand A row's operand.
 * @param valueType The type the row compares in.
 * @returns The comparable of a scalar operand, or null for a list or a value that cannot be read.
 */
function scalarComparable(operand: unknown, valueType: string): Comparable | null {
	if (Array.isArray(operand)) {
		return null;
	}

	return toComparable(operand, valueType);
}

/**
 * @param operator `GT`, `GTE`, `LT` or `LTE`.
 * @param attributeValue The attribute's value.
 * @param operand The row's operand.
 * @param valueType The type the row compares in.
 * @returns What the operator decided.
 */
function evaluateOrdering(
	operator: string,
	attributeValue: unknown,
	operand: unknown,
	valueType: string
): IOperatorOutcome {
	const candidate = toComparable(attributeValue, valueType);
	const entry = scalarComparable(operand, valueType);

	if (candidate === null || entry === null) {
		return COERCION_FAILURE;
	}

	const order = compareComparables(candidate, entry);

	if (order === null) {
		return COERCION_FAILURE;
	}

	return decided(orderingHolds(operator, order));
}

/**
 * `BETWEEN`, inclusive at both ends. An operand that is not a list of two is a mistake in the row, not a range.
 *
 * @param attributeValue The attribute's value.
 * @param operand The row's operand.
 * @param valueType The type the row compares in.
 * @returns What the operator decided.
 */
function evaluateBetween(attributeValue: unknown, operand: unknown, valueType: string): IOperatorOutcome {
	if (!Array.isArray(operand) || operand.length !== 2) {
		return COERCION_FAILURE;
	}

	const candidate = toComparable(attributeValue, valueType);
	const low = toComparable(operand[0], valueType);
	const high = toComparable(operand[1], valueType);

	if (candidate === null || low === null) {
		return COERCION_FAILURE;
	}

	if (high === null) {
		return COERCION_FAILURE;
	}

	const aboveLow = compareComparables(candidate, low);
	const belowHigh = compareComparables(candidate, high);

	if (aboveLow === null || belowHigh === null) {
		return COERCION_FAILURE;
	}

	return decided(aboveLow >= 0 && belowHigh <= 0);
}

/**
 * @param values The values of a list or of an object attribute.
 * @param entry The operand.
 * @param valueType The type the row compares in.
 * @returns Whether one of the values equals the operand; a failure when none can be read.
 */
function containsEntry(values: readonly unknown[], entry: Comparable, valueType: string): IOperatorOutcome {
	const candidates = toComparableList(values, valueType);

	if (candidates === null) {
		return COERCION_FAILURE;
	}

	return decided(candidates.some((candidate) => equalComparables(candidate, entry)));
}

/**
 * `CONTAINS`: a text holds the operand's text as it is, a list or an object holds a value equal to the operand.
 *
 * @param attributeValue The attribute's value.
 * @param operand The row's operand.
 * @param valueType The type the row compares in.
 * @returns What the operator decided.
 */
function evaluateContains(attributeValue: unknown, operand: unknown, valueType: string): IOperatorOutcome {
	const entry = scalarComparable(operand, valueType);

	if (entry === null) {
		return COERCION_FAILURE;
	}

	if (typeof attributeValue === 'string') {
		return decided(attributeValue.includes(entry.text));
	}

	if (Array.isArray(attributeValue)) {
		return containsEntry(attributeValue, entry, valueType);
	}

	if (attributeValue !== null && typeof attributeValue === 'object') {
		return containsEntry(Object.values(attributeValue as Record<string, unknown>), entry, valueType);
	}

	return COERCION_FAILURE;
}

/**
 * `STARTS_WITH` and `ENDS_WITH`, on texts as they are.
 *
 * @param operator The operator.
 * @param attributeValue The attribute's value.
 * @param operand The row's operand.
 * @returns What the operator decided.
 */
function evaluateAffix(operator: string, attributeValue: unknown, operand: unknown): IOperatorOutcome {
	if (typeof attributeValue !== 'string' || typeof operand !== 'string') {
		return COERCION_FAILURE;
	}

	if (operator === 'STARTS_WITH') {
		return decided(attributeValue.startsWith(operand));
	}

	return decided(attributeValue.endsWith(operand));
}

/**
 * @param pattern An author's pattern.
 * @param options Who is told when the pattern is refused.
 * @returns The pattern compiled from the anchored source the screen hands back, or null for a pattern the screen
 * refused or the engine cannot compile.
 */
function compilePattern(pattern: string, options: IConditionOptions): RegExp | null {
	let entry = compiledPatterns.get(pattern);

	if (entry === undefined) {
		entry = screenPattern(pattern);

		if (compiledPatterns.size >= MAX_COMPILED_PATTERNS) {
			compiledPatterns.clear();
		}

		compiledPatterns.set(pattern, entry);
	}

	reportRefusal(pattern, entry, options);

	return entry.compiled;
}

/**
 * @param pattern An author's pattern.
 * @returns The pattern compiled when the screen accepts it, or the screen's refusal.
 */
function screenPattern(pattern: string): ICompiledPattern {
	const verdict = sanitizeRegExp(pattern, RULE_MATCHES_PATTERN_OPTIONS);

	if (verdict.source === undefined) {
		return { compiled: null, refusal: verdict, reported: false };
	}

	try {
		return { compiled: new RegExp(verdict.source), refusal: null, reported: false };
	} catch {
		return { compiled: null, refusal: null, reported: false };
	}
}

/**
 * Tells the first caller that asks about a refused pattern, once: a caller that does not ask leaves the refusal to
 * be told.
 *
 * @param pattern The pattern.
 * @param entry What the cache keeps of it.
 * @param options Who is told.
 */
function reportRefusal(pattern: string, entry: ICompiledPattern, options: IConditionOptions): void {
	const listener = options.onRefusedPattern;
	const refusal = entry.refusal;

	if (refusal === null || entry.reported) {
		return;
	}

	if (listener === undefined) {
		return;
	}

	entry.reported = true;
	listener(pattern, refusal);
}

/**
 * `MATCHES`: the whole attribute matches the pattern. The subject is cut at {@link RULE_MAX_MATCH_INPUT}
 * characters: over it the comparison is one that could not be made, so a rule that stopped applying shows in the
 * trace.
 *
 * @param attributeValue The attribute's value.
 * @param operand The row's pattern.
 * @param options Who is told when the pattern is refused.
 * @returns What the operator decided.
 */
function evaluateMatches(attributeValue: unknown, operand: unknown, options: IConditionOptions): IOperatorOutcome {
	if (typeof attributeValue !== 'string' || typeof operand !== 'string') {
		return COERCION_FAILURE;
	}

	if (attributeValue.length > RULE_MAX_MATCH_INPUT) {
		return COERCION_FAILURE;
	}

	const pattern = compilePattern(operand, options);

	if (pattern === null) {
		return COERCION_FAILURE;
	}

	return decided(pattern.test(attributeValue));
}

/**
 * @param row The row.
 * @param attributeValue The attribute's value.
 * @param options Who is told when a pattern is refused.
 * @returns What the row's operator decided.
 */
function applyOperator(row: IConditionRow, attributeValue: unknown, options: IConditionOptions): IOperatorOutcome {
	const valueType = row.valueType ?? 'STRING';

	switch (row.operator) {
		case 'IS_NULL':
			return decided(isEmptyValue(attributeValue));
		case 'EQ':
		case 'IN':
			return evaluateMembership(false, attributeValue, row.value, valueType);
		case 'NEQ':
		case 'NOT_IN':
			return evaluateMembership(true, attributeValue, row.value, valueType);
		case 'GT':
		case 'GTE':
		case 'LT':
		case 'LTE':
			return evaluateOrdering(row.operator, attributeValue, row.value, valueType);
		case 'BETWEEN':
			return evaluateBetween(attributeValue, row.value, valueType);
		case 'CONTAINS':
			return evaluateContains(attributeValue, row.value, valueType);
		case 'STARTS_WITH':
		case 'ENDS_WITH':
			return evaluateAffix(row.operator, attributeValue, row.value);
		case 'MATCHES':
			return evaluateMatches(attributeValue, row.value, options);
		default:
			// An operator a newer version of the platform wrote: it never matches, and the trace says so.
			return COERCION_FAILURE;
	}
}

/**
 * Evaluates one condition row.
 *
 * @param row The row.
 * @param context The context it reads.
 * @param trace Where the reason a row did not match is recorded, when the caller wants it.
 * @param options Who is told when a pattern is refused.
 * @returns True when the row matched.
 */
export function matchesCondition(
	row: IConditionRow,
	context: ConditionContext | null | undefined,
	trace?: ConditionTrace,
	options: IConditionOptions = {}
): boolean {
	const resolved = resolveConditionPath(context, row.attribute);

	if (!resolved.resolved) {
		trace?.unresolvedAttributes.push(row.attribute);
		return false;
	}

	const outcome = applyOperator(row, resolved.value, options);

	if (outcome.coercionFailed) {
		trace?.coercionFailures.push(row.attribute);
		return false;
	}

	if (row.isNegated === true) {
		return !outcome.matched;
	}

	return outcome.matched;
}

/**
 * @param row A row, or a hole in the list.
 * @param includeInactive Whether deactivated rows count.
 * @returns True when the row takes part in the evaluation.
 */
function isEvaluated(row: IConditionRow | null | undefined, includeInactive: boolean): row is IConditionRow {
	if (!row) {
		return false;
	}

	return includeInactive || row.isActive !== false;
}

/**
 * @param row A row.
 * @returns Its group; group 0 when it carries none that is a number.
 */
function groupOf(row: IConditionRow): number {
	const groupIndex = row.groupIndex;

	if (typeof groupIndex === 'number' && Number.isFinite(groupIndex)) {
		return groupIndex;
	}

	return 0;
}

/**
 * Evaluates a set of condition rows: the rows of one group joined by "and", the groups by "or". The group indices
 * need not be contiguous or start at zero, and every row is evaluated so the trace shows why a later group never
 * matches. An empty set matches everything: an owner with no condition restricts nothing.
 *
 * @param rows The rows.
 * @param context The context they read.
 * @param options Whether deactivated rows count, and who is told when a pattern is refused.
 * @returns Whether the set matched, and the trace that explains it.
 */
export function evaluateConditionSet(
	rows: readonly (IConditionRow | null | undefined)[] | null | undefined,
	context: ConditionContext | null | undefined,
	options: IConditionOptions = {}
): IConditionEvaluation {
	const result: IConditionEvaluation = {
		matched: false,
		matchedRules: [],
		failedRules: [],
		unresolvedAttributes: [],
		coercionFailures: []
	};
	const includeInactive = options.includeInactive === true;
	const active = (rows ?? []).filter((row): row is IConditionRow => isEvaluated(row, includeInactive));

	if (active.length === 0) {
		result.matched = true;
		return result;
	}

	const groups = new Map<number, IConditionRow[]>();

	for (const row of active) {
		const groupIndex = groupOf(row);
		const group = groups.get(groupIndex) ?? [];

		group.push(row);
		groups.set(groupIndex, group);
	}

	const orderedGroups = [...groups.entries()].sort(([left], [right]) => left - right);

	for (const [, group] of orderedGroups) {
		const ordered = [...group].sort((left, right) => (left.priority ?? 0) - (right.priority ?? 0));
		let groupMatched = true;

		for (const row of ordered) {
			const matched = matchesCondition(row, context, result, options);
			const key = row.id ?? row.attribute;

			if (matched) {
				result.matchedRules.push(key);
			} else {
				result.failedRules.push(key);
				groupMatched = false;
			}
		}

		if (groupMatched) {
			result.matched = true;
		}
	}

	return result;
}

/**
 * @param rows The rows.
 * @param context The context they read.
 * @param options Whether deactivated rows count, and who is told when a pattern is refused.
 * @returns True when the set matched.
 */
export function conditionSetMatches(
	rows: readonly (IConditionRow | null | undefined)[] | null | undefined,
	context: ConditionContext | null | undefined,
	options: IConditionOptions = {}
): boolean {
	return evaluateConditionSet(rows, context, options).matched;
}

/** What a yes-or-no formula decided. */
export interface IFormulaConditionEvaluation {
	matched: boolean;

	/** Why the formula could not decide, when it could not. */
	error?: IFormulaError;
}

/**
 * Evaluates a yes-or-no formula as a condition. Only a true result matches: an empty result, which a formula over an
 * empty field gives, does not, and neither does a formula that stops with an error.
 *
 * @param ast The formula.
 * @param values The record's values.
 * @param options The schema, the functions, today and the budget.
 * @returns Whether the condition holds, and the error when the formula could not decide.
 */
export function evaluateFormulaCondition(
	ast: FormulaNode,
	values: Readonly<Record<string, unknown>>,
	options: IFormulaEvaluationOptions
): IFormulaConditionEvaluation {
	const outcome = evaluateFormula(ast, values, options);

	if (outcome.ok === false) {
		return { matched: false, error: outcome.errors[0] };
	}

	const value = outcome.value;

	if (value === null) {
		return { matched: false };
	}

	if (value.type !== 'boolean') {
		const error: IFormulaError = {
			code: FormulaErrorCode.TYPE_MISMATCH,
			message: `A condition must be a yes-or-no value, not ${describeFormulaValue(value)}.`,
			position: ast.position
		};

		return { matched: false, error };
	}

	return { matched: value.value };
}

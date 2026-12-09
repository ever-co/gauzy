import type {
	IQuestionBounds,
	IQuestionSetDefinitionVerdict,
	IQuestionSetFault,
	QuestionSetFaultCode
} from '@gauzy/contracts';
import {
	FormulaErrorCode,
	FormulaNode,
	FormulaType,
	FormulaTypes,
	IDecimal,
	IFormulaError,
	IFormulaRecordType,
	compareDecimals,
	compileFormula,
	decimalFromInteger,
	describeFormulaType,
	formulaFieldType,
	isFormulaKeyword
} from '../formula';
import {
	QUESTION_MAX_LIST_ITEMS,
	QUESTION_MAX_PRECISION,
	QUESTION_RATING_HIGHEST,
	QUESTION_RATING_LOWEST,
	QUESTION_SET_MAX_HELP_LENGTH,
	QUESTION_SET_MAX_KEY_LENGTH,
	QUESTION_SET_MAX_LABEL_LENGTH,
	QUESTION_SET_MAX_LANGUAGE_CODE_LENGTH,
	QUESTION_SET_MAX_LANGUAGES,
	QUESTION_SET_MAX_OPTIONS,
	QUESTION_SET_MAX_QUESTIONS,
	QUESTION_SET_MAX_SECTIONS
} from './question-set.constants';
import { conditionFault, questionSetFault } from './question-set-fault';
import { boundedOwnNames, isFieldHolder, isWholeNumberWithin, ownField, ownSlot } from './question-set-reading';
import {
	IQuestionTypeRule,
	QUESTION_TYPE_RULES,
	familyAllowsBound,
	questionTypeRule,
	readOrderedAnswer
} from './question-types';

/** The limits of a question that passed the checks, read in its type. A rating question's scale is its `min` and `max`. */
export interface ICheckedBounds {
	readonly minLength?: number;
	readonly maxLength?: number;
	readonly min?: IDecimal;
	readonly max?: IDecimal;
	readonly minItems?: number;
	readonly maxItems?: number;
}

/** A question that passed the checks, ready to validate its answers. */
export interface ICheckedQuestion {
	readonly key: string;

	/** Where it is in the definition: `sections.0.questions.2`. */
	readonly path: string;

	readonly rule: IQuestionTypeRule;
	readonly required: boolean;

	/** The option keys of a choice question; empty for any other. */
	readonly optionKeys: ReadonlySet<string>;

	/** The most digits after the point of a number answer: 0 for a whole number and a rating. */
	readonly precision: number;

	readonly bounds: ICheckedBounds;

	/** Its visible-when condition, parsed and checked; null for a question that is always asked. */
	readonly condition: FormulaNode | null;
}

/** A section that passed the checks. */
export interface ICheckedSection {
	readonly key: string;
	readonly path: string;
	readonly condition: FormulaNode | null;
	readonly questions: readonly ICheckedQuestion[];
}

/** A definition that passed the checks, in the order its questions are asked. */
export interface ICompiledQuestionSet {
	readonly version: number;
	readonly sections: readonly ICheckedSection[];

	/** Every question as a condition reads its answer. */
	readonly schema: IFormulaRecordType;

	/** Every question, by key. */
	readonly questions: ReadonlyMap<string, ICheckedQuestion>;
}

/** A definition ready to validate answers, or every fault the checks found in it. */
export type QuestionSetCompilation =
	{ ok: true; value: ICompiledQuestionSet } | { ok: false; faults: IQuestionSetFault[] };

/** What the checks carry while they walk a definition. */
interface ICheckState {
	readonly faults: IQuestionSetFault[];

	/** The section keys taken, in lower case: two keys may not differ by their letter case alone. */
	readonly sectionKeys: Set<string>;

	/** The question keys taken, in lower case. */
	readonly questionKeys: Set<string>;

	/** Every question key of the set as written, to say so when a condition reads a question asked after it. */
	readonly askedKeys: Set<string>;
}

/** A question after its own checks, before its condition is checked against the questions asked before it. */
interface IQuestionDraft {
	readonly path: string;

	/** Its key when the key is valid and its own: the question then joins what later conditions read. */
	readonly key: string | null;

	readonly rule: IQuestionTypeRule | null;
	readonly visibleWhen: unknown;

	/** The question, its condition left out; null when its own checks found a fault. */
	readonly checked: ICheckedQuestion | null;
}

/** A section as the checks first read it: its slot and its questions, each read once. */
interface IMeasuredSection {
	readonly raw: unknown;
	readonly questions: unknown;

	/** How many questions it holds when they are a list, measured before any is read; 0 otherwise. */
	readonly questionCount: number;
}

/** A section after its own checks, before its conditions are checked. */
interface ISectionDraft {
	readonly path: string;
	readonly key: string | null;
	readonly visibleWhen: unknown;
	readonly questions: readonly IQuestionDraft[];
}

/** What a question's answer may be limited by, in the order they are checked. */
const BOUND_NAMES: readonly (keyof IQuestionBounds)[] = [
	'minLength',
	'maxLength',
	'min',
	'max',
	'minItems',
	'maxItems'
];

/** A section or question key: a name the formula language reads, so a condition can name the question. */
const KEY_PATTERN = /^[A-Za-z]\w*$/;

/** An option key. */
const OPTION_KEY_PATTERN = /^[\w-]+$/;

/** A language code, such as `en`, `pt-BR` or `zh_Hant`. */
const LANGUAGE_CODE_PATTERN = /^[A-Za-z]{2,3}(?:[-_][A-Za-z\d]{1,8})*$/;

const NO_OPTIONS: ReadonlySet<string> = new Set();

/**
 * @param state The checks.
 * @param code Why the definition is refused.
 * @param message A plain sentence saying what is wrong.
 * @param path Where.
 * @param questionKey The question, when the fault is about one.
 */
function report(
	state: ICheckState,
	code: QuestionSetFaultCode,
	message: string,
	path: string,
	questionKey?: string
): void {
	state.faults.push(questionSetFault(code, message, path, questionKey));
}

/**
 * @param raw A key.
 * @returns True for a section or question key: at most {@link QUESTION_SET_MAX_KEY_LENGTH} characters, a letter
 * then letters, digits or `_`, and not a word of the formula language.
 */
function isQuestionKey(raw: unknown): raw is string {
	if (typeof raw !== 'string' || raw.length > QUESTION_SET_MAX_KEY_LENGTH) {
		return false;
	}

	return KEY_PATTERN.test(raw) && !isFormulaKeyword(raw);
}

/**
 * @param raw A key.
 * @param path Where it is.
 * @param taken The keys of the same kind taken so far, in lower case.
 * @param state The checks.
 * @param kind What the key names, for the message.
 * @returns The key when it is valid and not taken, otherwise null.
 */
function checkKey(
	raw: unknown,
	path: string,
	taken: Set<string>,
	state: ICheckState,
	kind: 'section' | 'question'
): string | null {
	if (!isQuestionKey(raw)) {
		report(
			state,
			'INVALID_KEY',
			`A ${kind} key holds at most ${QUESTION_SET_MAX_KEY_LENGTH} letters, digits or "_", starts with a letter and is not a word of the formula language (and, or, not, true, false, null).`,
			path
		);

		return null;
	}

	const folded = raw.toLowerCase();

	if (taken.has(folded)) {
		report(
			state,
			'DUPLICATE_KEY',
			`The ${kind} key "${raw}" is already used in this set, whatever its letter case.`,
			path,
			raw
		);

		return null;
	}

	taken.add(folded);

	return raw;
}

/**
 * @param language A language code.
 * @returns True for a code such as `en` or `pt-BR`.
 */
function isLanguageCode(language: string): boolean {
	if (language.length > QUESTION_SET_MAX_LANGUAGE_CODE_LENGTH) {
		return false;
	}

	return LANGUAGE_CODE_PATTERN.test(language);
}

/**
 * Checks a text given in several languages.
 *
 * @param raw The texts, by language code.
 * @param path Where they are.
 * @param maxLength The longest text in one language.
 * @param state The checks.
 * @param questionKey The question, when the texts are about one.
 * @returns True when at least one language holds more than white space.
 */
function checkTexts(
	raw: unknown,
	path: string,
	maxLength: number,
	state: ICheckState,
	questionKey: string | undefined
): boolean {
	if (!isFieldHolder(raw)) {
		report(
			state,
			'INVALID_LABEL',
			'A text is given by language code, such as { "en": "Why are you leaving?" }.',
			path,
			questionKey
		);

		return false;
	}

	const languages = boundedOwnNames(raw, QUESTION_SET_MAX_LANGUAGES);

	if (languages === null) {
		report(
			state,
			'INVALID_LABEL',
			`A text is written in at most ${QUESTION_SET_MAX_LANGUAGES} languages.`,
			path,
			questionKey
		);

		return false;
	}

	let written = false;

	for (const language of languages) {
		const text = ownField(raw, language);

		if (!isLanguageCode(language)) {
			report(
				state,
				'INVALID_LABEL',
				'A language code is two or three letters, with an optional region such as "pt-BR".',
				path,
				questionKey
			);
		} else if (typeof text !== 'string' || text.length > maxLength) {
			report(
				state,
				'INVALID_LABEL',
				`A text in one language holds at most ${maxLength} characters.`,
				`${path}.${language}`,
				questionKey
			);
		} else if (text.trim() !== '') {
			written = true;
		}
	}

	return written;
}

/**
 * @param raw Texts a part of the set may leave out.
 * @param path Where they are.
 * @param maxLength The longest text in one language.
 * @param state The checks.
 * @param questionKey The question, when the texts are about one.
 */
function checkOptionalTexts(
	raw: unknown,
	path: string,
	maxLength: number,
	state: ICheckState,
	questionKey?: string
): void {
	if (raw === undefined) {
		return;
	}

	checkTexts(raw, path, maxLength, state, questionKey);
}

/**
 * @param raw The labels of a question or an option, which are required.
 * @param path Where they are.
 * @param state The checks.
 * @param questionKey The question.
 * @param missing The message for labels that name nothing.
 */
function checkRequiredLabels(
	raw: unknown,
	path: string,
	state: ICheckState,
	questionKey: string | undefined,
	missing: string
): void {
	if (raw === undefined) {
		report(state, 'INVALID_LABEL', missing, path, questionKey);

		return;
	}

	const faultsBefore = state.faults.length;
	const written = checkTexts(raw, path, QUESTION_SET_MAX_LABEL_LENGTH, state, questionKey);
	const otherwiseValid = state.faults.length === faultsBefore;

	if (!written && otherwiseValid) {
		report(state, 'INVALID_LABEL', missing, path, questionKey);
	}
}

/**
 * @param raw A question's type.
 * @param path Where it is.
 * @param state The checks.
 * @param questionKey The question.
 * @returns What the type means, or null for a type this version does not know.
 */
function checkType(
	raw: unknown,
	path: string,
	state: ICheckState,
	questionKey: string | undefined
): IQuestionTypeRule | null {
	const rule = questionTypeRule(raw);

	if (rule === null) {
		report(
			state,
			'UNKNOWN_TYPE',
			'The question type is not one this version of the platform knows.',
			path,
			questionKey
		);
	}

	return rule;
}

/**
 * @param raw Whether a question is required.
 * @param path Where it is.
 * @param state The checks.
 * @param questionKey The question.
 * @returns The flag; false when it is left out.
 */
function checkRequired(raw: unknown, path: string, state: ICheckState, questionKey: string | undefined): boolean {
	if (raw === undefined) {
		return false;
	}

	if (typeof raw !== 'boolean') {
		report(state, 'INVALID_DEFINITION', 'Whether a question is required is true or false.', path, questionKey);

		return false;
	}

	return raw;
}

/**
 * @param raw An option's key.
 * @returns True for 1 to {@link QUESTION_SET_MAX_KEY_LENGTH} letters, digits, `_` or `-`.
 */
function isOptionKey(raw: unknown): raw is string {
	if (typeof raw !== 'string' || raw.length > QUESTION_SET_MAX_KEY_LENGTH) {
		return false;
	}

	return OPTION_KEY_PATTERN.test(raw);
}

/**
 * @param raw An option.
 * @param path Where it is.
 * @param keys The option keys of the question so far.
 * @param state The checks.
 * @param questionKey The question.
 */
function checkOption(
	raw: unknown,
	path: string,
	keys: Set<string>,
	state: ICheckState,
	questionKey: string | undefined
): void {
	if (!isFieldHolder(raw)) {
		report(state, 'INVALID_DEFINITION', 'An option is an object with a key and labels.', path, questionKey);

		return;
	}

	const key = ownField(raw, 'key');

	if (!isOptionKey(key)) {
		report(
			state,
			'INVALID_KEY',
			`An option key holds 1 to ${QUESTION_SET_MAX_KEY_LENGTH} letters, digits, "_" or "-".`,
			`${path}.key`,
			questionKey
		);
	} else if (keys.has(key)) {
		report(
			state,
			'DUPLICATE_KEY',
			`The option key "${key}" is already used by this question.`,
			`${path}.key`,
			questionKey
		);
	} else {
		keys.add(key);
	}

	checkRequiredLabels(
		ownField(raw, 'labels'),
		`${path}.labels`,
		state,
		questionKey,
		'An option has a label in at least one language.'
	);
}

/**
 * @param question A question.
 * @param rule What its type means.
 * @param path Where it is.
 * @param state The checks.
 * @param questionKey The question.
 * @returns The option keys of a choice question; none for any other.
 */
function checkOptions(
	question: Readonly<Record<string, unknown>>,
	rule: IQuestionTypeRule,
	path: string,
	state: ICheckState,
	questionKey: string | undefined
): ReadonlySet<string> {
	const options = ownField(question, 'options');
	const optionsPath = `${path}.options`;
	const choice = rule.family === 'choice' || rule.family === 'choices';

	if (!choice) {
		if (options !== undefined) {
			report(state, 'INVALID_OPTIONS', 'Only a choice question has options.', optionsPath, questionKey);
		}

		return NO_OPTIONS;
	}

	const atLeastOne = 'A choice question offers a list of at least one option.';

	if (!Array.isArray(options)) {
		report(state, 'INVALID_OPTIONS', atLeastOne, optionsPath, questionKey);

		return NO_OPTIONS;
	}

	const count = options.length;

	if (count === 0) {
		report(state, 'INVALID_OPTIONS', atLeastOne, optionsPath, questionKey);

		return NO_OPTIONS;
	}

	if (count > QUESTION_SET_MAX_OPTIONS) {
		report(
			state,
			'TOO_MANY_OPTIONS',
			`A question offers at most ${QUESTION_SET_MAX_OPTIONS} options.`,
			optionsPath,
			questionKey
		);

		return NO_OPTIONS;
	}

	const keys = new Set<string>();

	for (let index = 0; index < count; index += 1) {
		checkOption(ownSlot(options, index), `${optionsPath}.${index}`, keys, state, questionKey);
	}

	reportChangedList(options, count, optionsPath, state, questionKey);

	return keys;
}

/**
 * A list is walked up to the length measured before its first slot was read. A getter of a live value can change the
 * list during the walk; what the checks read is then not what the caller holds, so the list is refused.
 *
 * @param list The list.
 * @param length Its length when the walk started.
 * @param path Where it is.
 * @param state The checks.
 * @param questionKey The question, when the list belongs to one.
 */
function reportChangedList(
	list: readonly unknown[],
	length: number,
	path: string,
	state: ICheckState,
	questionKey?: string
): void {
	if (list.length !== length) {
		report(state, 'INVALID_DEFINITION', 'The list changed while it was read.', path, questionKey);
	}
}

/**
 * @param question A question.
 * @param rule What its type means.
 * @param path Where it is.
 * @param state The checks.
 * @param questionKey The question.
 * @returns The scale of a rating question as its lowest and highest limits; none for any other, or for a scale at
 * fault.
 */
function checkRatingScale(
	question: Readonly<Record<string, unknown>>,
	rule: IQuestionTypeRule,
	path: string,
	state: ICheckState,
	questionKey: string | undefined
): ICheckedBounds | null {
	const scale = ownField(question, 'ratingScale');
	const scalePath = `${path}.ratingScale`;

	if (rule.family !== 'rating') {
		if (scale !== undefined) {
			report(state, 'INVALID_RATING_SCALE', 'Only a rating question has a rating scale.', scalePath, questionKey);
		}

		return null;
	}

	const range = readRatingRange(scale);

	if (range === null || !isFieldHolder(scale)) {
		report(
			state,
			'INVALID_RATING_SCALE',
			`A rating scale goes from a whole number to a higher one, from ${QUESTION_RATING_LOWEST} to ${QUESTION_RATING_HIGHEST}.`,
			scalePath,
			questionKey
		);

		return null;
	}

	checkOptionalTexts(
		ownField(scale, 'minLabels'),
		`${scalePath}.minLabels`,
		QUESTION_SET_MAX_LABEL_LENGTH,
		state,
		questionKey
	);
	checkOptionalTexts(
		ownField(scale, 'maxLabels'),
		`${scalePath}.maxLabels`,
		QUESTION_SET_MAX_LABEL_LENGTH,
		state,
		questionKey
	);

	return { min: decimalFromInteger(range.min), max: decimalFromInteger(range.max) };
}

/**
 * @param scale A rating scale.
 * @param end `min` or `max`.
 * @returns The point, or null for a scale that is not an object or a point that is not a whole number in range.
 */
function readRatingPoint(scale: unknown, end: 'min' | 'max'): number | null {
	if (!isFieldHolder(scale)) {
		return null;
	}

	const point = ownField(scale, end);

	if (!isWholeNumberWithin(point, QUESTION_RATING_LOWEST, QUESTION_RATING_HIGHEST)) {
		return null;
	}

	return point;
}

/**
 * @param scale A rating scale.
 * @returns Its lowest and highest points, or null when either cannot be read or the lowest is not below the highest.
 */
function readRatingRange(scale: unknown): { min: number; max: number } | null {
	const min = readRatingPoint(scale, 'min');
	const max = readRatingPoint(scale, 'max');

	if (min === null || max === null) {
		return null;
	}

	if (min >= max) {
		return null;
	}

	return { min, max };
}

/**
 * @param question A question.
 * @param rule What its type means.
 * @param path Where it is.
 * @param state The checks.
 * @param questionKey The question.
 * @returns The most digits after the point of its number answers: 0 for a whole number and a rating, the precision
 * set or {@link QUESTION_MAX_PRECISION} for a decimal.
 */
function checkPrecision(
	question: Readonly<Record<string, unknown>>,
	rule: IQuestionTypeRule,
	path: string,
	state: ICheckState,
	questionKey: string | undefined
): number {
	const precision = ownField(question, 'precision');
	const decimal = rule === QUESTION_TYPE_RULES.DECIMAL;

	if (precision === undefined) {
		return defaultPrecision(rule);
	}

	if (!decimal) {
		report(
			state,
			'INVALID_PRECISION',
			'Only a decimal question has a precision.',
			`${path}.precision`,
			questionKey
		);

		return defaultPrecision(rule);
	}

	if (!isWholeNumberWithin(precision, 0, QUESTION_MAX_PRECISION)) {
		report(
			state,
			'INVALID_PRECISION',
			`A precision is a whole number of digits from 0 to ${QUESTION_MAX_PRECISION}.`,
			`${path}.precision`,
			questionKey
		);

		return QUESTION_MAX_PRECISION;
	}

	return precision;
}

/**
 * @param rule What a question's type means.
 * @returns The digits after the point its answers carry when it sets no precision.
 */
function defaultPrecision(rule: IQuestionTypeRule): number {
	const whole = rule === QUESTION_TYPE_RULES.WHOLE_NUMBER || rule === QUESTION_TYPE_RULES.RATING;

	if (whole) {
		return 0;
	}

	return QUESTION_MAX_PRECISION;
}

/**
 * @param bounds A question's limits.
 * @param rule What its type means.
 * @param path Where they are.
 * @param state The checks.
 * @param questionKey The question.
 * @returns The limits the type takes; the others are reported.
 */
function applicableBounds(
	bounds: Readonly<Record<string, unknown>>,
	rule: IQuestionTypeRule,
	path: string,
	state: ICheckState,
	questionKey: string | undefined
): ReadonlySet<keyof IQuestionBounds> {
	const applicable = new Set<keyof IQuestionBounds>();
	const names = boundedOwnNames(bounds, BOUND_NAMES.length);
	const onlyLimits = `A question sets only the limits ${BOUND_NAMES.join(', ')}.`;

	if (names === null) {
		report(state, 'INVALID_BOUNDS', onlyLimits, path, questionKey);

		return applicable;
	}

	for (const name of names) {
		const bound = BOUND_NAMES.find((candidate) => candidate === name);

		if (bound === undefined) {
			report(state, 'INVALID_BOUNDS', onlyLimits, path, questionKey);
		} else if (!familyAllowsBound(rule.family, bound)) {
			report(
				state,
				'INVALID_BOUNDS',
				`The limit "${bound}" does not apply to this type of question.`,
				`${path}.${bound}`,
				questionKey
			);
		} else {
			applicable.add(bound);
		}
	}

	return applicable;
}

/**
 * @param bounds A question's limits.
 * @param name A limit on a count: of characters or of values.
 * @param ceiling The highest count the question allows.
 * @param context Where the limits are, which of them apply, and the checks.
 * @returns The count, or undefined when it is not set, does not apply or is at fault.
 */
function readCountBound(
	bounds: Readonly<Record<string, unknown>>,
	name: 'minLength' | 'maxLength' | 'minItems' | 'maxItems',
	ceiling: number,
	context: IBoundsContext
): number | undefined {
	if (!context.applicable.has(name)) {
		return undefined;
	}

	const count = ownField(bounds, name);

	if (!isWholeNumberWithin(count, 0, ceiling)) {
		report(
			context.state,
			'INVALID_BOUNDS',
			`The limit "${name}" is a whole number from 0 to ${ceiling}.`,
			`${context.path}.${name}`,
			context.questionKey
		);

		return undefined;
	}

	return count;
}

/**
 * @param bounds A question's limits.
 * @param name `min` or `max`.
 * @param rule What the question's type means.
 * @param context Where the limits are, which of them apply, the question's precision, and the checks.
 * @returns The limit read as an answer of the type, or undefined when it is not set, does not apply or is at fault.
 * A number limit carries no more digits after the point than the question's answers, so each limit is itself an
 * answer and a lowest limit not above the highest always leaves one.
 */
function readOrderedBound(
	bounds: Readonly<Record<string, unknown>>,
	name: 'min' | 'max',
	rule: IQuestionTypeRule,
	context: IBoundsContext
): IDecimal | undefined {
	if (!context.applicable.has(name)) {
		return undefined;
	}

	const read = readOrderedAnswer(rule.family, ownField(bounds, name));

	if (read === null) {
		report(
			context.state,
			'INVALID_BOUNDS',
			`The limit "${name}" is written as an answer of the question: ${rule.description}.`,
			`${context.path}.${name}`,
			context.questionKey
		);

		return undefined;
	}

	if (read.scale > context.precision) {
		report(
			context.state,
			'INVALID_BOUNDS',
			`The limit "${name}" carries at most ${context.precision} digits after the point, as the answers of the question do.`,
			`${context.path}.${name}`,
			context.questionKey
		);

		return undefined;
	}

	return read;
}

/** What reading a question's limits needs besides the limits. */
interface IBoundsContext {
	readonly path: string;
	readonly applicable: ReadonlySet<keyof IQuestionBounds>;

	/** The most digits after the point of the question's answers. */
	readonly precision: number;

	readonly state: ICheckState;
	readonly questionKey: string | undefined;
}

/**
 * @param lowest A lowest limit, when set.
 * @param highest A highest limit, when set.
 * @returns True when both are set and the lowest is above the highest.
 */
function countsCross(lowest: number | undefined, highest: number | undefined): boolean {
	if (lowest === undefined || highest === undefined) {
		return false;
	}

	return lowest > highest;
}

/**
 * @param lowest A lowest limit, when set.
 * @param highest A highest limit, when set.
 * @returns True when both are set and the lowest is above the highest.
 */
function decimalsCross(lowest: IDecimal | undefined, highest: IDecimal | undefined): boolean {
	if (lowest === undefined || highest === undefined) {
		return false;
	}

	return compareDecimals(lowest, highest) > 0;
}

/**
 * @param question A question.
 * @param rule What its type means.
 * @param optionCount How many options it offers.
 * @param precision The most digits after the point of its answers.
 * @param path Where it is.
 * @param state The checks.
 * @param questionKey The question.
 * @returns Its limits, read in its type.
 */
function checkBounds(
	question: Readonly<Record<string, unknown>>,
	rule: IQuestionTypeRule,
	optionCount: number,
	precision: number,
	path: string,
	state: ICheckState,
	questionKey: string | undefined
): ICheckedBounds {
	const bounds = ownField(question, 'bounds');
	const boundsPath = `${path}.bounds`;

	if (bounds === undefined) {
		return {};
	}

	if (!isFieldHolder(bounds)) {
		report(state, 'INVALID_BOUNDS', 'The limits of a question are an object.', boundsPath, questionKey);

		return {};
	}

	const applicable = applicableBounds(bounds, rule, boundsPath, state, questionKey);
	const context: IBoundsContext = { path: boundsPath, applicable, precision, state, questionKey };
	const itemCeiling = itemCeilingOf(rule, optionCount);
	const lengthCeiling = rule.maxLength ?? 0;
	const checked: ICheckedBounds = {
		minLength: readCountBound(bounds, 'minLength', lengthCeiling, context),
		maxLength: readCountBound(bounds, 'maxLength', lengthCeiling, context),
		min: readOrderedBound(bounds, 'min', rule, context),
		max: readOrderedBound(bounds, 'max', rule, context),
		minItems: readCountBound(bounds, 'minItems', itemCeiling, context),
		maxItems: readCountBound(bounds, 'maxItems', itemCeiling, context)
	};
	const lengthsCross = countsCross(checked.minLength, checked.maxLength);
	const itemsCross = countsCross(checked.minItems, checked.maxItems);
	const orderCross = decimalsCross(checked.min, checked.max);

	if (lengthsCross || itemsCross || orderCross) {
		report(state, 'INVALID_BOUNDS', 'A lowest limit is above its highest limit.', boundsPath, questionKey);
	}

	return checked;
}

/**
 * A highest limit of 0 leaves room only for no answer, and so does a highest length below the shortest answer the
 * type's form allows, such as 4 characters for an email address: an optional question may set it, a required one never
 * could be answered.
 *
 * @param bounds A question's limits, read in its type.
 * @param rule What the question's type means.
 * @param required Whether the question is required.
 * @param path Where the question is.
 * @param state The checks.
 * @param questionKey The question.
 */
function checkRoomForAnswer(
	bounds: ICheckedBounds,
	rule: IQuestionTypeRule,
	required: boolean,
	path: string,
	state: ICheckState,
	questionKey: string | undefined
): void {
	const noText = bounds.maxLength === 0;
	const noItems = bounds.maxItems === 0;
	const shortest = rule.minLength ?? 0;
	const tooShort = bounds.maxLength !== undefined && bounds.maxLength < shortest;

	if (!required) {
		return;
	}

	if (noText || noItems) {
		report(
			state,
			'INVALID_BOUNDS',
			'A required question leaves room for an answer: its highest limit is above 0.',
			`${path}.bounds`,
			questionKey
		);

		return;
	}

	if (tooShort) {
		report(
			state,
			'INVALID_BOUNDS',
			`A required question leaves room for an answer: ${rule.description} holds at least ${shortest} characters.`,
			`${path}.bounds`,
			questionKey
		);
	}
}

/**
 * @param rule What a question's type means.
 * @param optionCount How many options it offers.
 * @returns The most values its answer may hold: as many as a list answer holds, and no more than its options for a
 * multiple choice.
 */
function itemCeilingOf(rule: IQuestionTypeRule, optionCount: number): number {
	if (rule.family === 'choices') {
		return Math.min(optionCount, QUESTION_MAX_LIST_ITEMS);
	}

	return QUESTION_MAX_LIST_ITEMS;
}

/**
 * @param path Where a question is.
 * @returns The draft of a question that could not be read at all.
 */
function unreadQuestion(path: string): IQuestionDraft {
	return { path, key: null, rule: null, visibleWhen: undefined, checked: null };
}

/**
 * Runs a question's own checks; its condition is checked later, against the questions asked before it.
 *
 * @param raw The question.
 * @param path Where it is.
 * @param state The checks.
 * @returns The question's draft.
 */
function checkQuestion(raw: unknown, path: string, state: ICheckState): IQuestionDraft {
	if (!isFieldHolder(raw)) {
		report(state, 'INVALID_DEFINITION', 'A question is an object with a key, a type and labels.', path);

		return unreadQuestion(path);
	}

	const faultsBefore = state.faults.length;
	const key = checkKey(ownField(raw, 'key'), `${path}.key`, state.questionKeys, state, 'question');
	const questionKey = key ?? undefined;

	if (key !== null) {
		state.askedKeys.add(key);
	}

	const rule = checkType(ownField(raw, 'type'), `${path}.type`, state, questionKey);

	checkRequiredLabels(
		ownField(raw, 'labels'),
		`${path}.labels`,
		state,
		questionKey,
		'A question has a label in at least one language.'
	);
	checkOptionalTexts(ownField(raw, 'help'), `${path}.help`, QUESTION_SET_MAX_HELP_LENGTH, state, questionKey);

	const required = checkRequired(ownField(raw, 'required'), `${path}.required`, state, questionKey);
	const visibleWhen = ownField(raw, 'visibleWhen');

	if (rule === null) {
		return { path, key, rule, visibleWhen, checked: null };
	}

	const optionKeys = checkOptions(raw, rule, path, state, questionKey);
	const ratingScale = checkRatingScale(raw, rule, path, state, questionKey);
	const precision = checkPrecision(raw, rule, path, state, questionKey);
	const declaredBounds = checkBounds(raw, rule, optionKeys.size, precision, path, state, questionKey);
	const bounds = ratingScale ?? declaredBounds;

	checkRoomForAnswer(declaredBounds, rule, required, path, state, questionKey);

	const clean = state.faults.length === faultsBefore;

	if (!clean || key === null) {
		return { path, key, rule, visibleWhen, checked: null };
	}

	const checked: ICheckedQuestion = { key, path, rule, required, optionKeys, precision, bounds, condition: null };

	return { path, key, rule, visibleWhen, checked };
}

/**
 * @param section A section, with its questions as they were read when the definition was measured.
 * @param path Where it is.
 * @param state The checks.
 * @returns The section's draft, with the drafts of its questions.
 */
function checkSection(section: IMeasuredSection, path: string, state: ICheckState): ISectionDraft {
	const raw = section.raw;

	if (!isFieldHolder(raw)) {
		report(state, 'INVALID_DEFINITION', 'A section is an object with a key and a list of questions.', path);

		return { path, key: null, visibleWhen: undefined, questions: [] };
	}

	const key = checkKey(ownField(raw, 'key'), `${path}.key`, state.sectionKeys, state, 'section');
	const questions = section.questions;
	const visibleWhen = ownField(raw, 'visibleWhen');

	checkOptionalTexts(ownField(raw, 'labels'), `${path}.labels`, QUESTION_SET_MAX_LABEL_LENGTH, state);
	checkOptionalTexts(ownField(raw, 'help'), `${path}.help`, QUESTION_SET_MAX_HELP_LENGTH, state);

	if (!Array.isArray(questions)) {
		report(state, 'INVALID_DEFINITION', 'A section holds its questions in a list.', `${path}.questions`);

		return { path, key, visibleWhen, questions: [] };
	}

	const drafts: IQuestionDraft[] = [];

	for (let index = 0; index < section.questionCount; index += 1) {
		drafts.push(checkQuestion(ownSlot(questions, index), `${path}.questions.${index}`, state));
	}

	reportChangedList(questions, section.questionCount, `${path}.questions`, state);

	return { path, key, visibleWhen, questions: drafts };
}

/**
 * @param path A field path the formula language names.
 * @returns Its first segment: the question it reads.
 */
function firstSegment(path: string): string {
	return path.split('.')[0];
}

/**
 * @param error Why the formula language refused a condition.
 * @param askedKeys Every question key of the set.
 * @param schema The questions asked before the condition.
 * @returns The fault's message: a condition that reads a question of the set not asked before it is told so.
 */
function conditionRefusal(error: IFormulaError, askedKeys: ReadonlySet<string>, schema: IFormulaRecordType): string {
	const unknownField = error.code === FormulaErrorCode.UNKNOWN_FIELD;
	const fieldPath = error.path ?? '';
	const question = firstSegment(fieldPath);
	const askedBefore = formulaFieldType(schema, question) !== null;
	const askedLater = askedKeys.has(question) && !askedBefore;

	if (unknownField && askedLater) {
		return `The condition reads "${question}", which is not asked before it: a condition reads only the questions asked before it.`;
	}

	return `The condition is refused: ${error.message}`;
}

/**
 * @param type The type a condition computes.
 * @param ast The condition.
 * @returns The error for a condition that is not yes or no, as the condition evaluator words it.
 */
function notACondition(type: FormulaType, ast: FormulaNode): IFormulaError {
	return {
		code: FormulaErrorCode.TYPE_MISMATCH,
		message: `A condition must be a yes-or-no value, not ${describeFormulaType(type)}.`,
		position: ast.position
	};
}

/**
 * Parses a visible-when condition and checks it against the questions asked before it.
 *
 * @param source The condition as written, or nothing.
 * @param path Where it is.
 * @param schema The questions asked before it.
 * @param state The checks.
 * @param questionKey The question it belongs to, when it belongs to one.
 * @returns The condition ready to evaluate, or null for no condition or a condition at fault.
 */
function checkCondition(
	source: unknown,
	path: string,
	schema: IFormulaRecordType,
	state: ICheckState,
	questionKey: string | undefined
): FormulaNode | null {
	if (source === undefined || source === null) {
		return null;
	}

	if (typeof source !== 'string') {
		report(state, 'INVALID_CONDITION', 'A condition is a formula written as a text.', path, questionKey);

		return null;
	}

	const compiled = compileFormula(source, { schema });

	if (compiled.ok === false) {
		for (const error of compiled.errors) {
			state.faults.push(
				conditionFault(
					'INVALID_CONDITION',
					conditionRefusal(error, state.askedKeys, schema),
					path,
					error,
					questionKey
				)
			);
		}

		return null;
	}

	const { ast, type } = compiled.value;

	if (type.kind !== 'boolean') {
		const error = notACondition(type, ast);

		state.faults.push(
			conditionFault('INVALID_CONDITION', `The condition is refused: ${error.message}`, path, error, questionKey)
		);

		return null;
	}

	return ast;
}

/** The sections and questions of a definition once its conditions are checked. */
interface ICheckedConditions {
	readonly sections: ICheckedSection[];
	readonly schema: IFormulaRecordType;
	readonly questions: Map<string, ICheckedQuestion>;
}

/**
 * Checks every condition, in the order the questions are asked, against the questions asked before it.
 *
 * @param drafts The sections after their own checks.
 * @param state The checks.
 * @returns The sections and questions with their conditions, and the schema of every question.
 */
function checkConditions(drafts: readonly ISectionDraft[], state: ICheckState): ICheckedConditions {
	// The schema grows as the walk goes, so each condition is checked against the questions asked before it.
	const fields: Record<string, FormulaType> = {};
	const schema = FormulaTypes.record(fields);
	const sections: ICheckedSection[] = [];
	const questions = new Map<string, ICheckedQuestion>();

	for (const draft of drafts) {
		const condition = checkCondition(draft.visibleWhen, `${draft.path}.visibleWhen`, schema, state, undefined);
		const checkedQuestions: ICheckedQuestion[] = [];

		for (const question of draft.questions) {
			const questionKey = question.key ?? undefined;
			const questionCondition = checkCondition(
				question.visibleWhen,
				`${question.path}.visibleWhen`,
				schema,
				state,
				questionKey
			);

			if (question.key !== null && question.rule !== null) {
				fields[question.key] = question.rule.formulaType;
			}

			if (question.checked !== null) {
				const checked: ICheckedQuestion = { ...question.checked, condition: questionCondition };

				checkedQuestions.push(checked);
				questions.set(checked.key, checked);
			}
		}

		sections.push({ key: draft.key ?? '', path: draft.path, condition, questions: checkedQuestions });
	}

	return { sections, schema, questions };
}

/**
 * @param raw A section, as its slot holds it.
 * @returns The section with its questions, each read once: the checks then walk the list they measured.
 */
function measureSection(raw: unknown): IMeasuredSection {
	if (!isFieldHolder(raw)) {
		return { raw, questions: undefined, questionCount: 0 };
	}

	const questions = ownField(raw, 'questions');

	if (!Array.isArray(questions)) {
		return { raw, questions, questionCount: 0 };
	}

	return { raw, questions, questionCount: questions.length };
}

/**
 * @param sections The sections of a definition.
 * @param sectionCount Their number, at most {@link QUESTION_SET_MAX_SECTIONS}.
 * @returns Each section with its questions, its slot and its questions read once.
 */
function measureSections(sections: readonly unknown[], sectionCount: number): IMeasuredSection[] {
	const measured: IMeasuredSection[] = [];

	for (let index = 0; index < sectionCount; index += 1) {
		measured.push(measureSection(ownSlot(sections, index)));
	}

	return measured;
}

/**
 * @param raw A definition's version.
 * @param state The checks.
 * @returns The version, or null when it is not a whole number from 1.
 */
function checkVersion(raw: unknown, state: ICheckState): number | null {
	if (!isWholeNumberWithin(raw, 1, Number.MAX_SAFE_INTEGER)) {
		report(state, 'INVALID_VERSION', 'A question set version is a whole number from 1.', 'version');

		return null;
	}

	return raw;
}

/**
 * @param code Why the definition is refused.
 * @param message A plain sentence saying what is wrong.
 * @param path Where.
 * @returns The refusal carrying that one fault.
 */
function refused(code: QuestionSetFaultCode, message: string, path: string): QuestionSetCompilation {
	return { ok: false, faults: [questionSetFault(code, message, path)] };
}

/**
 * @param measured A definition's sections, measured.
 * @param state The checks.
 * @returns A refusal when the definition holds more questions than the checks read, otherwise null. The sizes are
 * measured before any question is read, so a definition of any size costs at most the limits.
 */
function questionCountRefusal(
	measured: readonly IMeasuredSection[],
	state: ICheckState
): QuestionSetCompilation | null {
	let questionCount = 0;

	for (const section of measured) {
		questionCount += section.questionCount;
	}

	if (questionCount > QUESTION_SET_MAX_QUESTIONS) {
		report(
			state,
			'TOO_MANY_QUESTIONS',
			`A question set holds at most ${QUESTION_SET_MAX_QUESTIONS} questions.`,
			'sections'
		);

		return { ok: false, faults: state.faults };
	}

	return null;
}

/**
 * @param definition A definition, as it arrived.
 * @returns What {@link compileQuestionSet} returns; an exception a value throws while it is read is not caught here.
 */
function compileDefinition(definition: unknown): QuestionSetCompilation {
	if (!isFieldHolder(definition)) {
		return refused('INVALID_DEFINITION', 'A question set definition is an object with a version and sections.', '');
	}

	const state: ICheckState = { faults: [], sectionKeys: new Set(), questionKeys: new Set(), askedKeys: new Set() };
	const version = checkVersion(ownField(definition, 'version'), state);
	const sections = ownField(definition, 'sections');

	if (!Array.isArray(sections)) {
		report(state, 'INVALID_DEFINITION', 'A question set holds its sections in a list.', 'sections');

		return { ok: false, faults: state.faults };
	}

	const sectionCount = sections.length;

	if (sectionCount > QUESTION_SET_MAX_SECTIONS) {
		report(
			state,
			'TOO_MANY_SECTIONS',
			`A question set holds at most ${QUESTION_SET_MAX_SECTIONS} sections.`,
			'sections'
		);

		return { ok: false, faults: state.faults };
	}

	const measured = measureSections(sections, sectionCount);
	const tooLarge = questionCountRefusal(measured, state);

	if (tooLarge !== null) {
		return tooLarge;
	}

	const drafts = measured.map((section, index) => checkSection(section, `sections.${index}`, state));

	reportChangedList(sections, sectionCount, 'sections', state);

	const checked = checkConditions(drafts, state);

	if (state.faults.length > 0 || version === null) {
		return { ok: false, faults: state.faults };
	}

	return { ok: true, value: { version, ...checked } };
}

/**
 * Runs the definition checks and prepares the definition for answers: unique keys, known types, valid labels,
 * options, rating scales, precisions and limits, a version number, and conditions that parse and type-check against
 * the questions asked before them. Nothing throws for a mistake in the definition: every fault is returned.
 *
 * @param definition A definition, as it arrived: from a database, an editor or an API body.
 * @returns The definition ready to validate answers, or every fault found.
 */
export function compileQuestionSet(definition: unknown): QuestionSetCompilation {
	try {
		return compileDefinition(definition);
	} catch {
		// A getter or a proxy of a live object can throw while it is read; the checks return their faults instead.
		return refused('INVALID_DEFINITION', 'The question set definition could not be read.', '');
	}
}

/**
 * Checks a question set definition before it is published, in the editor and on the server alike.
 *
 * @param definition A definition, as it arrived.
 * @returns Whether it is valid, and every fault found.
 */
export function checkQuestionSetDefinition(definition: unknown): IQuestionSetDefinitionVerdict {
	const compiled = compileQuestionSet(definition);

	if (compiled.ok === false) {
		return { valid: false, faults: compiled.faults };
	}

	return { valid: true, faults: [] };
}

import type {
	IQuestionSetAnswersVerdict,
	IQuestionSetDefinition,
	IQuestionSetFault,
	QuestionSetFaultCode
} from '@gauzy/contracts';
import {
	FormulaNode,
	IDecimal,
	IFormulaRecordType,
	IFormulaStepBudget,
	compareDecimals,
	createFormulaStepBudget,
	dayNumberOfInstant,
	evaluateFormulaCondition,
	formatIsoDate
} from '../formula';
import {
	QUESTION_LIST_ITEM_MAX_LENGTH,
	QUESTION_LONG_TEXT_MAX_LENGTH,
	QUESTION_MAX_LIST_ITEMS,
	QUESTION_SET_MAX_KEY_LENGTH,
	QUESTION_SET_MAX_QUESTIONS,
	QUESTION_SET_STEP_BUDGET
} from './question-set.constants';
import { ICheckedQuestion, ICompiledQuestionSet, compileQuestionSet } from './question-set-definition';
import { conditionFault, questionSetFault } from './question-set-fault';
import {
	boundedOwnNames,
	copySlots,
	isFieldHolder,
	isWholeNumberWithin,
	ownField,
	ownSlot
} from './question-set-reading';
import { QuestionFamily, numberAnswerText, readOrderedAnswer } from './question-types';

/** A file id: no white space anywhere. */
const FILE_ID_PATTERN = /^\S+$/;

/** How answers are validated. */
export interface IValidateAnswersOptions {
	/**
	 * Today, written `YYYY-MM-DD`, for the conditions that read it. The current date in UTC, read once per validation,
	 * when left out; a browser and a server that must agree pass the same day.
	 */
	today?: string;
}

/** What the validation carries while it walks the questions in the order they are asked. */
interface IAnswersState {
	readonly schema: IFormulaRecordType;
	readonly values: Readonly<Record<string, unknown>>;
	readonly faults: IQuestionSetFault[];

	/**
	 * The answers later conditions read: those of the questions asked and answered validly so far. A hidden question
	 * keeps its answer, but reads as unanswered, so an answer left behind when a person changed their mind does not
	 * show or require a question after it.
	 */
	readonly conditionValues: Record<string, unknown>;

	readonly visibleQuestionKeys: string[];
	readonly hiddenQuestionKeys: string[];

	/** One budget for every condition of the validation, so the whole set is bounded, not each condition alone. */
	readonly budget: IFormulaStepBudget;

	/** The day every condition of the validation reads as today. */
	readonly today: string;
}

/**
 * @param options How the answers are validated.
 * @returns The day the conditions read as today: the caller's, or the current day in UTC, read once so that two
 * conditions of one validation never read two days across midnight.
 */
function validationDay(options: IValidateAnswersOptions): string {
	if (options.today !== undefined) {
		return options.today;
	}

	return formatIsoDate(dayNumberOfInstant(Date.now()));
}

/**
 * @param faults Why the answers were refused before any question was read.
 * @returns The verdict.
 */
function refusedVerdict(faults: IQuestionSetFault[]): IQuestionSetAnswersVerdict {
	return { valid: false, faults, visibleQuestionKeys: [], hiddenQuestionKeys: [] };
}

/**
 * @param code Why the answers are refused.
 * @param message A plain sentence saying what is wrong.
 * @param path Where.
 * @returns The verdict carrying that one fault.
 */
function refusedWith(code: QuestionSetFaultCode, message: string, path: string): IQuestionSetAnswersVerdict {
	return refusedVerdict([questionSetFault(code, message, path)]);
}

/**
 * @param key A question key.
 * @returns Where its answer is: `values.age`.
 */
function answerPath(key: string): string {
	return `values.${key}`;
}

/** The families whose answer is a list: an empty list is no answer to them, and a wrong answer to any other. */
const LIST_FAMILIES: ReadonlySet<QuestionFamily> = new Set<QuestionFamily>(['choices', 'files']);

/**
 * The families whose answer is, or may be written as, a text: a text of white space is no answer to them, and a wrong
 * answer to a yes-or-no or a list question.
 */
const TEXT_FAMILIES: ReadonlySet<QuestionFamily> = new Set<QuestionFamily>([
	'text',
	'number',
	'rating',
	'date',
	'datetime',
	'time',
	'choice',
	'file'
]);

/**
 * @param question A question.
 * @param raw Its answer.
 * @returns True when nothing is answered: nothing, a text of white space to a question answered with a text, or an
 * empty list to a question answered with a list. A `false` and a zero are answers, and so is a value of the wrong kind,
 * which its type then refuses. A text longer than any answer is not read, and is refused as too long rather than as
 * missing.
 */
function isEmptyAnswer(question: ICheckedQuestion, raw: unknown): boolean {
	if (raw === undefined || raw === null) {
		return true;
	}

	const family = question.rule.family;

	if (typeof raw === 'string') {
		return TEXT_FAMILIES.has(family) && raw.length <= QUESTION_LONG_TEXT_MAX_LENGTH && raw.trim() === '';
	}

	if (Array.isArray(raw)) {
		return LIST_FAMILIES.has(family) && raw.length === 0;
	}

	return false;
}

/**
 * @param question A question.
 * @returns The fault for an answer that is not a value of its type.
 */
function invalidAnswer(question: ICheckedQuestion): IQuestionSetFault {
	return questionSetFault(
		'INVALID_ANSWER',
		`The answer to "${question.key}" is not ${question.rule.description}.`,
		answerPath(question.key),
		question.key
	);
}

/**
 * @param question A question.
 * @param code Why its answer is refused.
 * @param message A plain sentence saying what is wrong.
 * @returns The fault about its answer.
 */
function answerFault(question: ICheckedQuestion, code: QuestionSetFaultCode, message: string): IQuestionSetFault {
	return questionSetFault(code, message, answerPath(question.key), question.key);
}

/**
 * @param question A text question.
 * @returns The most characters its answer holds: its own limit, or its type's.
 */
function longestText(question: ICheckedQuestion): number {
	const ownLimit = question.bounds.maxLength;

	if (ownLimit !== undefined) {
		return ownLimit;
	}

	return question.rule.maxLength ?? QUESTION_LONG_TEXT_MAX_LENGTH;
}

/**
 * @param question A text question.
 * @param raw Its answer, not empty.
 * @returns The fault, or null for a valid answer.
 */
function textAnswerFault(question: ICheckedQuestion, raw: unknown): IQuestionSetFault | null {
	if (typeof raw !== 'string') {
		return invalidAnswer(question);
	}

	const longest = longestText(question);
	const shortest = question.bounds.minLength ?? 0;
	const pattern = question.rule.pattern;

	if (raw.length > longest) {
		return answerFault(
			question,
			'ANSWER_TOO_LONG',
			`The answer to "${question.key}" holds at most ${longest} characters.`
		);
	}

	if (raw.length < shortest) {
		return answerFault(
			question,
			'ANSWER_TOO_SHORT',
			`The answer to "${question.key}" holds at least ${shortest} characters.`
		);
	}

	if (pattern !== undefined && !pattern.test(raw)) {
		return invalidAnswer(question);
	}

	return null;
}

/**
 * @param question A number question.
 * @param value Its answer.
 * @returns The fault for an answer with more digits after the point than the question allows, or null.
 */
function precisionFault(question: ICheckedQuestion, value: IDecimal): IQuestionSetFault | null {
	if (value.scale <= question.precision) {
		return null;
	}

	if (question.precision === 0) {
		return invalidAnswer(question);
	}

	return answerFault(
		question,
		'INVALID_ANSWER',
		`The answer to "${question.key}" has at most ${question.precision} digits after the point.`
	);
}

/**
 * @param question A question whose answers have an order.
 * @param value Its answer, read.
 * @returns The fault for an answer outside the question's limits, or null.
 */
function rangeFault(question: ICheckedQuestion, value: IDecimal): IQuestionSetFault | null {
	const lowest = question.bounds.min;
	const highest = question.bounds.max;

	if (lowest !== undefined && compareDecimals(value, lowest) < 0) {
		return answerFault(
			question,
			'ANSWER_OUT_OF_RANGE',
			`The answer to "${question.key}" is below its lowest limit.`
		);
	}

	if (highest !== undefined && compareDecimals(value, highest) > 0) {
		return answerFault(
			question,
			'ANSWER_OUT_OF_RANGE',
			`The answer to "${question.key}" is above its highest limit.`
		);
	}

	return null;
}

/**
 * @param question A number, rating, date, date and time or time of day question.
 * @param raw Its answer, not empty.
 * @returns The fault, or null for a valid answer.
 */
function orderedAnswerFault(question: ICheckedQuestion, raw: unknown): IQuestionSetFault | null {
	const value = readOrderedAnswer(question.rule.family, raw);

	if (value === null) {
		return invalidAnswer(question);
	}

	const digitsFault = precisionFault(question, value);

	if (digitsFault !== null) {
		return digitsFault;
	}

	return rangeFault(question, value);
}

/**
 * @param question A yes-or-no question.
 * @param raw Its answer, not empty.
 * @returns The fault, or null for `true` or `false`.
 */
function booleanAnswerFault(question: ICheckedQuestion, raw: unknown): IQuestionSetFault | null {
	if (typeof raw !== 'boolean') {
		return invalidAnswer(question);
	}

	return null;
}

/**
 * @param question A choice question.
 * @param raw Its answer, not empty.
 * @returns The fault, or null for one of its options.
 */
function choiceAnswerFault(question: ICheckedQuestion, raw: unknown): IQuestionSetFault | null {
	if (typeof raw !== 'string') {
		return invalidAnswer(question);
	}

	return optionFault(question, raw);
}

/**
 * @param question A choice question.
 * @param key A choice.
 * @returns The fault for a choice that is not one of the question's options, or null.
 */
function optionFault(question: ICheckedQuestion, key: string): IQuestionSetFault | null {
	if (question.optionKeys.has(key)) {
		return null;
	}

	return answerFault(question, 'UNKNOWN_OPTION', `The answer to "${question.key}" is not one of its options.`);
}

/**
 * @param question A file question.
 * @param id A file id.
 * @returns The fault for a value that is not a file id, or null.
 */
function fileIdFault(question: ICheckedQuestion, id: string): IQuestionSetFault | null {
	const fits = id.length <= QUESTION_LIST_ITEM_MAX_LENGTH;

	if (!fits || !FILE_ID_PATTERN.test(id)) {
		return invalidAnswer(question);
	}

	return null;
}

/**
 * @param question A file question.
 * @param raw Its answer, not empty.
 * @returns The fault, or null for a file id.
 */
function fileAnswerFault(question: ICheckedQuestion, raw: unknown): IQuestionSetFault | null {
	if (typeof raw !== 'string') {
		return invalidAnswer(question);
	}

	return fileIdFault(question, raw);
}

/**
 * A multiple choice or files answer: a list, within the question's counts, of texts that each appear once and each
 * pass the item check.
 *
 * @param question The question.
 * @param raw Its answer, not empty.
 * @param itemFault Checks one value of the list.
 * @returns The fault, or null for a valid answer.
 */
function listAnswerFault(
	question: ICheckedQuestion,
	raw: unknown,
	itemFault: (question: ICheckedQuestion, item: string) => IQuestionSetFault | null
): IQuestionSetFault | null {
	if (!Array.isArray(raw)) {
		return invalidAnswer(question);
	}

	const most = question.bounds.maxItems ?? QUESTION_MAX_LIST_ITEMS;
	const fewest = question.bounds.minItems ?? 0;

	if (raw.length > most) {
		return answerFault(question, 'TOO_MANY_ITEMS', `The answer to "${question.key}" holds at most ${most} values.`);
	}

	if (raw.length < fewest) {
		return answerFault(
			question,
			'TOO_FEW_ITEMS',
			`The answer to "${question.key}" holds at least ${fewest} values.`
		);
	}

	const seen = new Set<string>();

	for (let index = 0; index < raw.length; index += 1) {
		const item = ownSlot(raw, index);

		if (typeof item !== 'string') {
			return invalidAnswer(question);
		}

		if (seen.has(item)) {
			return answerFault(question, 'INVALID_ANSWER', `The answer to "${question.key}" holds a value twice.`);
		}

		const fault = itemFault(question, item);

		if (fault !== null) {
			return fault;
		}

		seen.add(item);
	}

	return null;
}

/**
 * @param question A question that is asked.
 * @param raw Its answer, not empty.
 * @returns The first fault of the answer in the question's type, or null for a valid answer.
 */
function typedAnswerFault(question: ICheckedQuestion, raw: unknown): IQuestionSetFault | null {
	switch (question.rule.family) {
		case 'text':
			return textAnswerFault(question, raw);
		case 'boolean':
			return booleanAnswerFault(question, raw);
		case 'choice':
			return choiceAnswerFault(question, raw);
		case 'choices':
			return listAnswerFault(question, raw, optionFault);
		case 'file':
			return fileAnswerFault(question, raw);
		case 'files':
			return listAnswerFault(question, raw, fileIdFault);
		default:
			return orderedAnswerFault(question, raw);
	}
}

/** An answer as it is validated and as later conditions read it, or why it could not be read. */
type AnswerRead = { ok: true; value: unknown } | { ok: false; fault: IQuestionSetFault };

/**
 * Reads an answer once. A list is measured, checked against the size every answer keeps, then copied slot by slot:
 * the copy is what is validated and what later conditions read, so a getter of a live value cannot change a list
 * after it was validated or grow it past its checked length.
 *
 * @param key The question.
 * @param raw Its answer, as the values hold it.
 * @returns The answer, or the fault for a list larger than any answer or one that changed while it was read.
 */
function readAnswer(key: string, raw: unknown): AnswerRead {
	if (!Array.isArray(raw)) {
		return { ok: true, value: raw };
	}

	const length = raw.length;

	if (length > QUESTION_MAX_LIST_ITEMS) {
		const message = `The answer to "${key}" holds at most ${QUESTION_MAX_LIST_ITEMS} values.`;

		return { ok: false, fault: questionSetFault('TOO_MANY_ITEMS', message, answerPath(key), key) };
	}

	const copy = copySlots(raw, length);

	if (copy === null) {
		const message = `The answer to "${key}" changed while it was read.`;

		return { ok: false, fault: questionSetFault('INVALID_ANSWER', message, answerPath(key), key) };
	}

	return { ok: true, value: copy };
}

/**
 * @param key The question.
 * @param raw The answer of a hidden question: a list already read by {@link readAnswer}, within the size every answer
 * keeps.
 * @returns The fault for a list that is not of texts an answer holds, or null.
 */
function keptListFault(key: string, raw: readonly unknown[]): IQuestionSetFault | null {
	for (let index = 0; index < raw.length; index += 1) {
		const item = ownSlot(raw, index);

		if (typeof item !== 'string') {
			return keptValueFault(key);
		}

		if (item.length > QUESTION_LIST_ITEM_MAX_LENGTH) {
			return keptValueFault(key);
		}
	}

	return null;
}

/**
 * @param key The question.
 * @returns The fault for a hidden question's answer that is no value of the format.
 */
function keptValueFault(key: string): IQuestionSetFault {
	return questionSetFault(
		'INVALID_ANSWER',
		`The answer to "${key}" is not a value an answer holds: a text, a number, yes or no, or a list of texts.`,
		answerPath(key),
		key
	);
}

/**
 * A hidden question is neither required nor validated, and its answer is kept; it must still be a value of the
 * format, within the sizes every answer keeps, so that what is kept stays bounded.
 *
 * @param key The question.
 * @param raw Its answer.
 * @returns The fault for an answer outside the format, or null.
 */
function keptAnswerFault(key: string, raw: unknown): IQuestionSetFault | null {
	const nothing = raw === undefined || raw === null;

	if (nothing || typeof raw === 'boolean') {
		return null;
	}

	if (typeof raw === 'number') {
		if (!Number.isFinite(raw)) {
			return keptValueFault(key);
		}

		return null;
	}

	if (typeof raw === 'string') {
		if (raw.length > QUESTION_LONG_TEXT_MAX_LENGTH) {
			return questionSetFault(
				'ANSWER_TOO_LONG',
				`The answer to "${key}" holds at most ${QUESTION_LONG_TEXT_MAX_LENGTH} characters.`,
				answerPath(key),
				key
			);
		}

		return null;
	}

	if (Array.isArray(raw)) {
		return keptListFault(key, raw);
	}

	return keptValueFault(key);
}

/**
 * Evaluates a visible-when condition on the condition evaluator a browser and a server share.
 *
 * @param condition The condition, or null for none.
 * @param path Where it is in the definition.
 * @param questionKey The question it belongs to, when it belongs to one.
 * @param state The validation.
 * @returns True when the condition holds. A condition that cannot be decided does not hold, as the evaluator
 * decides, and the fault says why.
 */
function conditionHolds(
	condition: FormulaNode | null,
	path: string,
	questionKey: string | undefined,
	state: IAnswersState
): boolean {
	if (condition === null) {
		return true;
	}

	const outcome = evaluateFormulaCondition(condition, state.conditionValues, {
		schema: state.schema,
		today: state.today,
		budget: state.budget
	});

	if (outcome.error !== undefined) {
		state.faults.push(
			conditionFault(
				'CONDITION_FAILED',
				`The condition could not be decided on these answers: ${outcome.error.message}`,
				`${path}.visibleWhen`,
				outcome.error,
				questionKey
			)
		);
	}

	return outcome.matched;
}

/**
 * @param question A question that is asked.
 * @param state The validation.
 */
function validateVisibleAnswer(question: ICheckedQuestion, state: IAnswersState): void {
	const read = readAnswer(question.key, ownField(state.values, question.key));

	state.visibleQuestionKeys.push(question.key);

	if (read.ok === false) {
		state.faults.push(read.fault);

		return;
	}

	const raw = read.value;

	if (isEmptyAnswer(question, raw)) {
		if (question.required) {
			state.faults.push(answerFault(question, 'REQUIRED', `The question "${question.key}" needs an answer.`));
		}

		return;
	}

	const fault = typedAnswerFault(question, raw);

	if (fault !== null) {
		state.faults.push(fault);

		return;
	}

	state.conditionValues[question.key] = conditionValueOf(question, raw);
}

/**
 * @param question A question that is asked.
 * @param raw Its valid answer.
 * @returns The answer as later conditions read it: a number answer as its decimal text, which the formula language
 * reads exactly however the answer was sent.
 */
function conditionValueOf(question: ICheckedQuestion, raw: unknown): unknown {
	const family = question.rule.family;
	const numeric = family === 'number' || family === 'rating';

	if (!numeric) {
		return raw;
	}

	return numberAnswerText(raw);
}

/**
 * @param question A question its section or its own condition hides.
 * @param state The validation.
 */
function keepHiddenAnswer(question: ICheckedQuestion, state: IAnswersState): void {
	const read = readAnswer(question.key, ownField(state.values, question.key));

	state.hiddenQuestionKeys.push(question.key);

	if (read.ok === false) {
		state.faults.push(read.fault);

		return;
	}

	const fault = keptAnswerFault(question.key, read.value);

	if (fault !== null) {
		state.faults.push(fault);
	}
}

/**
 * Walks the questions in the order they are asked: a section's condition, then each question's, each read against
 * the answers given before it.
 *
 * @param set The definition, checked.
 * @param state The validation.
 */
function walkQuestions(set: ICompiledQuestionSet, state: IAnswersState): void {
	for (const section of set.sections) {
		const sectionShown = conditionHolds(section.condition, section.path, undefined, state);

		for (const question of section.questions) {
			let shown = false;

			if (sectionShown) {
				shown = conditionHolds(question.condition, question.path, question.key, state);
			}

			if (shown) {
				validateVisibleAnswer(question, state);
			} else {
				keepHiddenAnswer(question, state);
			}
		}
	}
}

/**
 * @param set The definition, checked.
 * @param names The keys of the answers.
 * @param faults Where the faults go.
 */
function reportUnknownQuestions(
	set: ICompiledQuestionSet,
	names: readonly string[],
	faults: IQuestionSetFault[]
): void {
	for (const name of names) {
		if (set.questions.has(name)) {
			continue;
		}

		// A key longer than any question key is not echoed: it can be of any length.
		let path = 'values';

		if (name.length <= QUESTION_SET_MAX_KEY_LENGTH) {
			path = answerPath(name);
		}

		faults.push(
			questionSetFault(
				'UNKNOWN_QUESTION',
				`Version ${set.version} of the question set has no question of this key.`,
				path
			)
		);
	}
}

/**
 * @param set The definition, checked.
 * @param answers The answers, as they arrived.
 * @param options Today.
 * @returns What {@link validateAnswers} returns; an exception a value throws while it is read is not caught here.
 */
function validateCompiledAnswers(
	set: ICompiledQuestionSet,
	answers: unknown,
	options: IValidateAnswersOptions
): IQuestionSetAnswersVerdict {
	if (!isFieldHolder(answers)) {
		return refusedWith(
			'INVALID_ANSWERS',
			'Answers are an object with the version they answer and their values by question key.',
			''
		);
	}

	const version = ownField(answers, 'questionSetVersion');

	if (!isWholeNumberWithin(version, 1, Number.MAX_SAFE_INTEGER)) {
		return refusedWith(
			'INVALID_ANSWERS',
			'Answers name the version they answer, a whole number from 1.',
			'questionSetVersion'
		);
	}

	if (version !== set.version) {
		return refusedWith(
			'VERSION_MISMATCH',
			`These answers are to version ${version} of the question set, not version ${set.version}: answers are validated against the version they answer.`,
			'questionSetVersion'
		);
	}

	// The values are read only once the version is known to match: answers to another version are refused as such,
	// whatever their values hold.
	const values = ownField(answers, 'values');

	if (!isFieldHolder(values)) {
		return refusedWith('INVALID_ANSWERS', 'The values of answers are an object, by question key.', 'values');
	}

	const names = boundedOwnNames(values, QUESTION_SET_MAX_QUESTIONS);

	if (names === null) {
		return refusedWith(
			'TOO_MANY_ANSWERS',
			`Answers hold at most ${QUESTION_SET_MAX_QUESTIONS} values, one per question.`,
			'values'
		);
	}

	const state: IAnswersState = {
		schema: set.schema,
		values,
		faults: [],
		conditionValues: {},
		visibleQuestionKeys: [],
		hiddenQuestionKeys: [],
		budget: createFormulaStepBudget(QUESTION_SET_STEP_BUDGET),
		today: validationDay(options)
	};

	walkQuestions(set, state);
	reportUnknownQuestions(set, names, state.faults);

	return {
		valid: state.faults.length === 0,
		faults: state.faults,
		visibleQuestionKeys: state.visibleQuestionKeys,
		hiddenQuestionKeys: state.hiddenQuestionKeys
	};
}

/**
 * Validates one person's answers against the version of the question set they answer, as the browser does while
 * they type and the server does again before it saves: the two run this one pure function and reach the same verdict
 * on the same answers.
 *
 * The definition is checked first, and its faults are the verdict when it has any. Then each question is asked or
 * hidden by its section's condition and its own, evaluated by the shared condition evaluator on the answers given
 * before it. A question that is asked is required when it says so, and its answer is validated in its type; a
 * hidden question is neither required nor validated, and its answer is kept. Nothing throws for a mistake in the
 * definition or the answers: every fault is returned.
 *
 * @param definition The version of the question set the answers answer.
 * @param answers The answers, as they arrived: `{ questionSetVersion, values }`.
 * @param options Today, for the conditions that read it.
 * @returns Whether the answers are valid, every fault, and which questions were asked and which were hidden.
 */
export function validateAnswers(
	definition: IQuestionSetDefinition,
	answers: unknown,
	options: IValidateAnswersOptions = {}
): IQuestionSetAnswersVerdict {
	const compiled = compileQuestionSet(definition);

	if (compiled.ok === false) {
		return refusedVerdict(compiled.faults);
	}

	try {
		return validateCompiledAnswers(compiled.value, answers, options);
	} catch {
		// A getter or a proxy of a live object can throw while it is read; the validation returns its fault instead.
		return refusedWith('INVALID_ANSWERS', 'The answers could not be read.', '');
	}
}

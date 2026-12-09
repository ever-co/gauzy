import type { IQuestionBounds, QuestionType } from '@gauzy/contracts';
import {
	FormulaType,
	FormulaTypes,
	IDecimal,
	decimalFromInteger,
	parseBoundedDecimal,
	parseIsoDate,
	parseIsoDateTime
} from '../formula';
import {
	QUESTION_EMAIL_MAX_LENGTH,
	QUESTION_LIST_ITEM_MAX_LENGTH,
	QUESTION_LONG_TEXT_MAX_LENGTH,
	QUESTION_NUMBER_DIGITS,
	QUESTION_NUMBER_MAX_TEXT_LENGTH,
	QUESTION_PHONE_MAX_LENGTH,
	QUESTION_SHORT_TEXT_MAX_LENGTH,
	QUESTION_URL_MAX_LENGTH
} from './question-set.constants';

/** How the answers of a type are written and read. */
export type QuestionFamily =
	'text' | 'number' | 'rating' | 'date' | 'datetime' | 'time' | 'boolean' | 'choice' | 'choices' | 'file' | 'files';

/** What a question type means for its answers. */
export interface IQuestionTypeRule {
	readonly family: QuestionFamily;

	/** What a condition reads an answer of the type as. */
	readonly formulaType: FormulaType;

	/** How a message names an answer of the type: "an email address". */
	readonly description: string;

	/** The longest text answer, for a text or a file type. */
	readonly maxLength?: number;

	/** The shortest text answer its form allows, for a text type whose form needs more than one character. */
	readonly minLength?: number;

	/** The form a text answer of the type has. */
	readonly pattern?: RegExp;
}

// Each pattern splits its input at characters its parts cannot share, so a refused text costs one pass.
const SINGLE_LINE_PATTERN = /^[^\r\n\u2028\u2029]*$/;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/;
const PHONE_PATTERN = /^\+?\(?\d[\d ().-]*$/;
const URL_PATTERN = /^https?:\/\/[^\s/?#]+(?:[/?#]\S*)?$/i;
const TIME_OF_DAY_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/;

/** A number as `String` writes it with an exponent: `1e-7`, `-1.5e+21`. */
const EXPONENT_FORM = /^(-?)(\d)(?:\.(\d+))?e([+-]\d+)$/;

/** Every type a question may have, with what it means for its answers. */
export const QUESTION_TYPE_RULES: Readonly<Record<QuestionType, IQuestionTypeRule>> = {
	SHORT_TEXT: {
		family: 'text',
		formulaType: FormulaTypes.text,
		description: 'one line of text',
		maxLength: QUESTION_SHORT_TEXT_MAX_LENGTH,
		pattern: SINGLE_LINE_PATTERN
	},
	LONG_TEXT: {
		family: 'text',
		formulaType: FormulaTypes.text,
		description: 'a text',
		maxLength: QUESTION_LONG_TEXT_MAX_LENGTH
	},
	EMAIL: {
		family: 'text',
		formulaType: FormulaTypes.text,
		description: 'an email address',
		maxLength: QUESTION_EMAIL_MAX_LENGTH,
		// `a@b.c`
		minLength: 5,
		pattern: EMAIL_PATTERN
	},
	PHONE: {
		family: 'text',
		formulaType: FormulaTypes.text,
		description: 'a phone number',
		maxLength: QUESTION_PHONE_MAX_LENGTH,
		pattern: PHONE_PATTERN
	},
	URL: {
		family: 'text',
		formulaType: FormulaTypes.text,
		description: 'a web address starting with http:// or https://',
		maxLength: QUESTION_URL_MAX_LENGTH,
		// `http://a`
		minLength: 8,
		pattern: URL_PATTERN
	},
	WHOLE_NUMBER: {
		family: 'number',
		formulaType: FormulaTypes.number,
		description: 'a whole number'
	},
	DECIMAL: {
		family: 'number',
		formulaType: FormulaTypes.number,
		description: 'a number'
	},
	RATING: {
		family: 'rating',
		formulaType: FormulaTypes.number,
		description: 'a point of the rating scale'
	},
	DATE: {
		family: 'date',
		formulaType: FormulaTypes.date,
		description: 'a date written YYYY-MM-DD'
	},
	DATE_TIME: {
		family: 'datetime',
		formulaType: FormulaTypes.datetime,
		description: 'a date and time in ISO 8601 with its offset'
	},
	TIME_OF_DAY: {
		family: 'time',
		formulaType: FormulaTypes.text,
		description: 'a time of day written HH:MM'
	},
	YES_NO: {
		family: 'boolean',
		formulaType: FormulaTypes.boolean,
		description: 'yes or no'
	},
	SINGLE_CHOICE: {
		family: 'choice',
		formulaType: FormulaTypes.text,
		description: 'the key of one option'
	},
	MULTIPLE_CHOICE: {
		family: 'choices',
		formulaType: FormulaTypes.list(FormulaTypes.text),
		description: 'a list of option keys'
	},
	FILE: {
		family: 'file',
		formulaType: FormulaTypes.text,
		description: 'a file id',
		maxLength: QUESTION_LIST_ITEM_MAX_LENGTH
	},
	FILES: {
		family: 'files',
		formulaType: FormulaTypes.list(FormulaTypes.text),
		description: 'a list of file ids',
		maxLength: QUESTION_LIST_ITEM_MAX_LENGTH
	}
};

/** The limits each family of answers may set. */
const FAMILY_BOUNDS: Readonly<Record<QuestionFamily, readonly (keyof IQuestionBounds)[]>> = {
	text: ['minLength', 'maxLength'],
	number: ['min', 'max'],
	rating: [],
	date: ['min', 'max'],
	datetime: ['min', 'max'],
	time: ['min', 'max'],
	boolean: [],
	choice: [],
	choices: ['minItems', 'maxItems'],
	file: [],
	files: ['minItems', 'maxItems']
};

/**
 * @param type A question's type, as the definition holds it.
 * @returns What the type means, or null for a value that is not a type this version knows. Only the table's own
 * entries count, so `constructor` is not a type.
 */
export function questionTypeRule(type: unknown): IQuestionTypeRule | null {
	if (typeof type !== 'string') {
		return null;
	}

	if (!Object.prototype.hasOwnProperty.call(QUESTION_TYPE_RULES, type)) {
		return null;
	}

	return QUESTION_TYPE_RULES[type as QuestionType];
}

/**
 * @param family A family of answers.
 * @param bound A limit a question sets.
 * @returns True when questions of the family may set it.
 */
export function familyAllowsBound(family: QuestionFamily, bound: keyof IQuestionBounds): boolean {
	return FAMILY_BOUNDS[family].includes(bound);
}

/**
 * @param value A number.
 * @returns Its shortest text that reads back as the same number, which is what a person typed, with an exponent
 * written out: `1e-7` is `0.0000001` and `1e21` is `1000000000000000000000`, exactly. The formula language refuses an
 * exponent, so a number sent as a number reads as the same answer as its decimal text.
 */
function plainNumberText(value: number): string {
	const text = String(value);
	const match = EXPONENT_FORM.exec(text);

	if (match === null) {
		return text;
	}

	const [, sign, lead, fraction = '', exponentText] = match;
	const exponent = Number(exponentText);
	const digits = `${lead}${fraction}`;

	if (exponent < 0) {
		return `${sign}0.${'0'.repeat(-exponent - 1)}${digits}`;
	}

	// A number is written with a positive exponent only from 1e21 up, where its digits never reach past the point.
	return `${sign}${digits.padEnd(exponent + 1, '0')}`;
}

/**
 * @param raw A number answer, or a number limit.
 * @returns The text it is read from: a number with its exponent written out, a text as it is; null for anything else.
 */
export function numberAnswerText(raw: unknown): string | null {
	if (typeof raw === 'number') {
		return plainNumberText(raw);
	}

	if (typeof raw === 'string') {
		return raw;
	}

	return null;
}

/**
 * @param raw A number answer: a number, or its decimal text.
 * @returns The decimal, or null for anything else, a text longer than any number answer, or a number with more digits
 * than an answer carries.
 */
function readNumber(raw: unknown): IDecimal | null {
	const text = numberAnswerText(raw);

	if (text === null || text.length > QUESTION_NUMBER_MAX_TEXT_LENGTH) {
		return null;
	}

	const read = parseBoundedDecimal(text, QUESTION_NUMBER_DIGITS);

	if (read.ok === false) {
		return null;
	}

	return read.decimal;
}

/**
 * @param raw A text answer.
 * @param parse Reads the text into a whole number, null when it cannot.
 * @returns The whole number as a decimal, or null.
 */
function readWholeFromText(raw: unknown, parse: (text: string) => number | null): IDecimal | null {
	if (typeof raw !== 'string') {
		return null;
	}

	const read = parse(raw);

	if (read === null) {
		return null;
	}

	return decimalFromInteger(read);
}

/**
 * @param text A time of day written `HH:MM` or `HH:MM:SS`.
 * @returns The seconds since midnight, or null.
 */
function secondsOfTimeOfDay(text: string): number | null {
	const match = TIME_OF_DAY_PATTERN.exec(text);

	if (match === null) {
		return null;
	}

	const [, hours, minutes, seconds = '0'] = match;

	return Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds);
}

/**
 * Reads an answer, or a limit, of a family whose answers have an order. Dates, dates and times and times of day are
 * read as whole numbers (days since 1970, milliseconds since 1970, seconds since midnight), so that every ordered
 * answer compares as an exact decimal.
 *
 * @param family The family.
 * @param raw The answer or the limit.
 * @returns Its place in the order, or null when it is not a value of the family.
 */
export function readOrderedAnswer(family: QuestionFamily, raw: unknown): IDecimal | null {
	switch (family) {
		case 'number':
		case 'rating':
			return readNumber(raw);
		case 'date':
			return readWholeFromText(raw, parseIsoDate);
		case 'datetime':
			return readWholeFromText(raw, parseIsoDateTime);
		case 'time':
			return readWholeFromText(raw, secondsOfTimeOfDay);
		default:
			return null;
	}
}

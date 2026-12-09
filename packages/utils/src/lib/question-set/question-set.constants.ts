import { FORMULA_DEFAULT_STEP_BUDGET, FORMULA_MAX_TEXT_LENGTH } from '../formula';

/** The most sections a question set holds. */
export const QUESTION_SET_MAX_SECTIONS = 50;

/** The most questions a question set holds, all sections together: as many as the custom fields of a record type. */
export const QUESTION_SET_MAX_QUESTIONS = 300;

/** The most options a choice question offers: as many as a choice field. */
export const QUESTION_SET_MAX_OPTIONS = 2000;

/** The longest section, question or option key. */
export const QUESTION_SET_MAX_KEY_LENGTH = 64;

/** The most languages a label or a help text is written in. */
export const QUESTION_SET_MAX_LANGUAGES = 50;

/** The longest language code, such as `en` or `pt-BR`. */
export const QUESTION_SET_MAX_LANGUAGE_CODE_LENGTH = 35;

/** The longest label, in one language. */
export const QUESTION_SET_MAX_LABEL_LENGTH = 1000;

/** The longest help text, in one language. */
export const QUESTION_SET_MAX_HELP_LENGTH = 4000;

/** The lowest and the highest point a rating scale may have. */
export const QUESTION_RATING_LOWEST = 0;
export const QUESTION_RATING_HIGHEST = 100;

/** The most digits after the point a decimal answer may carry, and what a decimal question allows when it sets none. */
export const QUESTION_MAX_PRECISION = 9;

/** The digits a number answer carries, on each side of its point: those of a decimal custom field. */
export const QUESTION_NUMBER_DIGITS = Object.freeze({ integerDigits: 19, fractionDigits: QUESTION_MAX_PRECISION });

/**
 * The longest text a number answer or a number limit is read from: a sign, its integer digits, the point and its
 * fraction digits. A longer text is refused before it is read, whatever zeros or spaces pad its digits.
 */
export const QUESTION_NUMBER_MAX_TEXT_LENGTH =
	1 + QUESTION_NUMBER_DIGITS.integerDigits + 1 + QUESTION_NUMBER_DIGITS.fractionDigits;

/** The longest answer to a short text question. */
export const QUESTION_SHORT_TEXT_MAX_LENGTH = 255;

/** The longest answer to a long text question, and the longest text any answer holds: a condition reads it whole. */
export const QUESTION_LONG_TEXT_MAX_LENGTH = FORMULA_MAX_TEXT_LENGTH;

/** The longest email address. */
export const QUESTION_EMAIL_MAX_LENGTH = 254;

/** The longest phone number. */
export const QUESTION_PHONE_MAX_LENGTH = 32;

/** The longest web address. */
export const QUESTION_URL_MAX_LENGTH = 2048;

/** The longest file id, and the longest value of a list answer. */
export const QUESTION_LIST_ITEM_MAX_LENGTH = 255;

/**
 * The most values a list answer holds, options of a multiple choice or files: as many as a multi-value field holds, so a
 * 501st value is refused, however many options the question offers.
 */
export const QUESTION_MAX_LIST_ITEMS = 500;

/**
 * The steps every condition of one validation may take together. A browser and a server must stop at the same step
 * to reach the same verdict, so the budget is fixed rather than chosen by the caller.
 */
export const QUESTION_SET_STEP_BUDGET = 10 * FORMULA_DEFAULT_STEP_BUDGET;

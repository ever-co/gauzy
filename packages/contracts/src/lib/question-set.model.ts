/**
 * Question sets: the one format of the questionnaires other features ask, such as application questions, review
 * templates, exit interviews and web forms.
 *
 * A definition is published as a numbered version that never changes. Answers are kept by question key with the
 * version they answer, and the browser and the server validate them with the same checks (`checkQuestionSetDefinition`
 * and `validateAnswers` of `@gauzy/utils`). The owning feature stores its versions and answers on its own records; a
 * question set needs no table and no feature switched on.
 */

/** The types a question is answered in: the field types of the platform a person can answer in a form. */
export const QuestionType = {
	/** One line of text, up to 255 characters. */
	SHORT_TEXT: 'SHORT_TEXT',
	/** Several lines of text. */
	LONG_TEXT: 'LONG_TEXT',
	EMAIL: 'EMAIL',
	PHONE: 'PHONE',
	/** A web address starting with `http://` or `https://`. */
	URL: 'URL',
	WHOLE_NUMBER: 'WHOLE_NUMBER',
	/** A number with at most `precision` digits after the point. */
	DECIMAL: 'DECIMAL',
	/** A whole number on the question's rating scale. */
	RATING: 'RATING',
	/** A day written `YYYY-MM-DD`. */
	DATE: 'DATE',
	/** An instant written in ISO 8601 with its offset, such as `2026-03-02T09:30:00+01:00`. */
	DATE_TIME: 'DATE_TIME',
	/** A time written `HH:MM` or `HH:MM:SS`, from `00:00` to `23:59:59`. */
	TIME_OF_DAY: 'TIME_OF_DAY',
	/** `true` or `false`. */
	YES_NO: 'YES_NO',
	/** The key of one of the question's options. */
	SINGLE_CHOICE: 'SINGLE_CHOICE',
	/** The keys of some of the question's options, each once. */
	MULTIPLE_CHOICE: 'MULTIPLE_CHOICE',
	/** The id of one uploaded file. */
	FILE: 'FILE',
	/** The ids of uploaded files, each once. */
	FILES: 'FILES'
} as const;

/** A type a question is answered in. */
export type QuestionType = (typeof QuestionType)[keyof typeof QuestionType];

/** A text in several languages, by language code such as `en` or `fr`. */
export type QuestionSetText = Readonly<Record<string, string>>;

/** One option of a choice question. */
export interface IQuestionOption {
	/** What an answer stores: letters, digits, `_` and `-`, unique within the question. */
	readonly key: string;
	readonly labels: QuestionSetText;
}

/** The whole numbers a rating question offers, from `min` to `max`, both from 0 to 100. */
export interface IQuestionRatingScale {
	readonly min: number;
	readonly max: number;
	/** What the lowest and the highest points mean, such as "Poor" and "Excellent". */
	readonly minLabels?: QuestionSetText;
	readonly maxLabels?: QuestionSetText;
}

/**
 * The limits an answer keeps, each for the types it applies to. A limit set on a type it does not apply to is a
 * mistake in the definition.
 */
export interface IQuestionBounds {
	/** The fewest and most characters of a text answer; a required question keeps its highest limit above 0. */
	readonly minLength?: number;
	readonly maxLength?: number;

	/**
	 * The lowest and highest answer, inclusive, written as an answer of the question is: a number (or its decimal
	 * text), a `YYYY-MM-DD` date, an ISO 8601 date and time with its offset, or an `HH:MM` time of day. A number limit
	 * carries no more digits after the point than the question's answers (none for a whole number), so each limit is
	 * itself a possible answer.
	 */
	readonly min?: number | string;
	readonly max?: number | string;

	/**
	 * The fewest and most options or files of a multiple choice or files answer; a required question keeps its highest
	 * limit above 0.
	 */
	readonly minItems?: number;
	readonly maxItems?: number;
}

/** One question. */
export interface IQuestionSetQuestion {
	/**
	 * What its answer is kept under and what a condition names: a letter, then letters, digits or `_`, unique in the
	 * set whatever its letter case.
	 */
	readonly key: string;
	readonly type: QuestionType;
	readonly labels: QuestionSetText;
	readonly help?: QuestionSetText;

	/** Whether a visible question needs an answer. A hidden question is never required. */
	readonly required?: boolean;

	/** The options of a single or multiple choice question, in the order they are offered. */
	readonly options?: readonly IQuestionOption[];

	/** The scale of a rating question. */
	readonly ratingScale?: IQuestionRatingScale;

	/** The most digits after the point of a decimal answer, 0 to 9; 9 when left out. */
	readonly precision?: number;

	readonly bounds?: IQuestionBounds;

	/**
	 * A yes-or-no formula over the answers of the questions before it. The question is asked only while it is true;
	 * a hidden question is neither required nor validated, and its answer is kept.
	 */
	readonly visibleWhen?: string;
}

/** A group of questions, asked together. */
export interface IQuestionSetSection {
	/** Unique among the sections, with the rules of a question key. */
	readonly key: string;
	readonly labels?: QuestionSetText;
	readonly help?: QuestionSetText;

	/** A yes-or-no formula over the answers of the questions before the section; it hides all its questions. */
	readonly visibleWhen?: string;

	readonly questions: readonly IQuestionSetQuestion[];
}

/** One published version of a question set. It never changes: a change is published as the next version. */
export interface IQuestionSetDefinition {
	/** The version number, from 1. */
	readonly version: number;
	readonly sections: readonly IQuestionSetSection[];
}

/** An answer as it is kept: a text, a number, yes or no, a list of option keys or file ids, or nothing. */
export type QuestionAnswerValue = string | number | boolean | null | readonly string[];

/** The answers one person gave to one version of a question set. */
export interface IQuestionSetAnswers {
	/** The version answered: answers are always validated against the version they answer. */
	readonly questionSetVersion: number;

	/** The answers by question key. A question left out is unanswered. */
	readonly values: Readonly<Record<string, QuestionAnswerValue>>;
}

/** Why a definition or answers were refused. */
export const QuestionSetFaultCode = {
	/** The definition, a section, a question or an option is not an object of the format. */
	INVALID_DEFINITION: 'INVALID_DEFINITION',
	/** The version is not a whole number from 1. */
	INVALID_VERSION: 'INVALID_VERSION',
	TOO_MANY_SECTIONS: 'TOO_MANY_SECTIONS',
	TOO_MANY_QUESTIONS: 'TOO_MANY_QUESTIONS',
	TOO_MANY_OPTIONS: 'TOO_MANY_OPTIONS',
	/** A section, question or option key that breaks the key rules. */
	INVALID_KEY: 'INVALID_KEY',
	/** A key already used by another section, question or option of the same list. */
	DUPLICATE_KEY: 'DUPLICATE_KEY',
	/** Labels or help that are not texts by language, are too long, or give a question or option no label. */
	INVALID_LABEL: 'INVALID_LABEL',
	/** A question type this version of the platform does not know. */
	UNKNOWN_TYPE: 'UNKNOWN_TYPE',
	/** A choice question without options, or options on a question that is not a choice. */
	INVALID_OPTIONS: 'INVALID_OPTIONS',
	/** A rating question without a valid scale, or a scale on a question that is not a rating. */
	INVALID_RATING_SCALE: 'INVALID_RATING_SCALE',
	/** A precision outside 0 to 9, or on a question that is not a decimal. */
	INVALID_PRECISION: 'INVALID_PRECISION',
	/** A limit that does not apply to the type, cannot be read in it, or is above its other end. */
	INVALID_BOUNDS: 'INVALID_BOUNDS',
	/** A condition that does not parse, names an unknown question or a later one, or is not yes or no. */
	INVALID_CONDITION: 'INVALID_CONDITION',
	/** The answers are not an object of the format. */
	INVALID_ANSWERS: 'INVALID_ANSWERS',
	/** The answers are to another version than the definition given. */
	VERSION_MISMATCH: 'VERSION_MISMATCH',
	/** More answers than the set has questions. */
	TOO_MANY_ANSWERS: 'TOO_MANY_ANSWERS',
	/** An answer to a key the version has no question for. */
	UNKNOWN_QUESTION: 'UNKNOWN_QUESTION',
	/** A visible required question without an answer. */
	REQUIRED: 'REQUIRED',
	/** An answer that is not a value of its question's type. */
	INVALID_ANSWER: 'INVALID_ANSWER',
	/** A choice that is not one of the question's options. */
	UNKNOWN_OPTION: 'UNKNOWN_OPTION',
	ANSWER_TOO_SHORT: 'ANSWER_TOO_SHORT',
	ANSWER_TOO_LONG: 'ANSWER_TOO_LONG',
	/** A number, date or time outside the question's limits, or a rating outside its scale. */
	ANSWER_OUT_OF_RANGE: 'ANSWER_OUT_OF_RANGE',
	TOO_FEW_ITEMS: 'TOO_FEW_ITEMS',
	TOO_MANY_ITEMS: 'TOO_MANY_ITEMS',
	/** A condition that could not be decided on these answers; its question is treated as hidden. */
	CONDITION_FAILED: 'CONDITION_FAILED'
} as const;

/** A reason a definition or answers were refused. */
export type QuestionSetFaultCode = (typeof QuestionSetFaultCode)[keyof typeof QuestionSetFaultCode];

/** The formula language's own error about a condition: its code, its message and the part of the formula at fault. */
export interface IQuestionSetConditionError {
	readonly code: string;
	readonly message: string;
	readonly position: { readonly start: number; readonly end: number };
	/** The question key the error names, when it is about one. */
	readonly path?: string;
}

/** One reason a definition or answers were refused. */
export interface IQuestionSetFault {
	readonly code: QuestionSetFaultCode;

	/** A plain English sentence, for logs and for a caller with no translation of its own. */
	readonly message: string;

	/** Where the fault is, as a dotted path: `sections.0.questions.2.options` in a definition, `values.age` in answers. */
	readonly path: string;

	/** The question the fault is about, when it is about one. */
	readonly questionKey?: string;

	/** Why the condition was refused or could not be decided, for `INVALID_CONDITION` and `CONDITION_FAILED`. */
	readonly conditionError?: IQuestionSetConditionError;
}

/** What the definition checks decided. */
export interface IQuestionSetDefinitionVerdict {
	readonly valid: boolean;
	readonly faults: readonly IQuestionSetFault[];
}

/** What `validateAnswers` decided. */
export interface IQuestionSetAnswersVerdict extends IQuestionSetDefinitionVerdict {
	/** The questions asked, in the order of the set: those whose section and own conditions hold. */
	readonly visibleQuestionKeys: readonly string[];

	/** The questions hidden by a condition, in the order of the set: not required, not validated, answers kept. */
	readonly hiddenQuestionKeys: readonly string[];
}

/** The longest formula accepted, in characters. */
export const FORMULA_MAX_LENGTH = 2000;

/**
 * How deeply parentheses, function calls and the prefix operators `-` and `not` may nest.
 *
 * Operators between two values do not count: `a + b * c - d` nests nothing, and the length limit bounds how many a
 * formula holds.
 */
export const FORMULA_MAX_DEPTH = 32;

/** The most digits a number may carry before its decimal point. */
export const FORMULA_MAX_INTEGER_DIGITS = 30;

/** The most digits a number may carry after its decimal point; a result with more is rounded half away from zero. */
export const FORMULA_MAX_SCALE = 18;

/** The digits a number written in a formula or held by a field may carry, on each side of its point. */
export const FORMULA_DIGIT_LIMITS = Object.freeze({
	integerDigits: FORMULA_MAX_INTEGER_DIGITS,
	fractionDigits: FORMULA_MAX_SCALE
});

/**
 * The longest text a formula holds, in UTF-16 code units: the length JavaScript gives a string, so a character outside
 * the Basic Multilingual Plane, such as an emoji, counts as two. About as long as a MySQL `TEXT` column.
 *
 * A stored text that is longer is refused before it is used, and an operation whose result would be longer stops
 * with a `TEXT_TOO_LONG` error instead of building it, so no text the language reads or builds is longer than this,
 * whatever the fields hold.
 */
export const FORMULA_MAX_TEXT_LENGTH = 65_536;

/**
 * The steps one evaluation may take unless its caller gives it a budget: every node, every row a list holds, and every
 * {@link FORMULA_TEXT_CHARACTERS_PER_STEP} characters a text operation reads or writes.
 */
export const FORMULA_DEFAULT_STEP_BUDGET = 10_000;

/**
 * The characters a text operation (`&`, `len`, `left`, `upper`, `contains` and the others) may read or write for each
 * step it takes from the budget, so a long text costs steps the way a long list does.
 */
export const FORMULA_TEXT_CHARACTERS_PER_STEP = 1000;

/** The words a field or code cannot be named, in any letter case. */
export const FORMULA_KEYWORDS: readonly string[] = ['and', 'or', 'not', 'true', 'false', 'null'];

/**
 * @param word A name.
 * @returns True when the name is a keyword of the formula language, whatever its letter case.
 */
export function isFormulaKeyword(word: string): boolean {
	return FORMULA_KEYWORDS.includes(word.toLowerCase());
}

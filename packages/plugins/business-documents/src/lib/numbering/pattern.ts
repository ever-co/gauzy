import { addDaysToDay, daysBetween, isRealDay } from '@gauzy/core';
import { IDocumentFiscalYear } from '../business-documents.types';

/**
 * The patterns document numbers are written with: fixed text, date tokens, the organization's short code and one
 * counter, for example `INV-{ORG}-{FISCAL_YEAR}-{#####}`.
 *
 * Everything here is pure. A pattern is resolved for one day, and what surrounds the counter then names the counter
 * itself (see {@link numberCounterKey}): a pattern with a year or month token starts again each year or month because it
 * counts in another row, not because a row is reset.
 */

/** The tokens a pattern may hold beside its counter, each written between braces. */
export enum NumberPatternToken {
	/** The calendar year, four digits. */
	YYYY = 'YYYY',
	/** The last two digits of the calendar year. */
	YY = 'YY',
	MM = 'MM',
	DD = 'DD',
	/** The day of the year, `001` to `366`. */
	DAY_OF_YEAR = 'DAY_OF_YEAR',
	/** The week of the calendar year, `00` to `53`: see {@link weekOfYear}. */
	WEEK = 'WEEK',
	/** The label of the fiscal year. */
	FISCAL_YEAR = 'FISCAL_YEAR',
	/** The calendar year the fiscal year starts in. */
	FISCAL_START = 'FISCAL_START',
	/** The organization's short code. */
	ORG = 'ORG'
}

/** The longest pattern a series stores (`business_document_series.pattern`). */
export const NUMBER_PATTERN_MAX_LENGTH = 120;

/** The longest number a document stores (`business_document.number`). */
export const DOCUMENT_NUMBER_MAX_LENGTH = 64;

/** The longest counter key a number record stores (`business_document_number.sequenceKey`). */
export const NUMBER_COUNTER_KEY_MAX_LENGTH = 160;

/** What comes between a series' key base and its resolved prefix in the key of a counter. */
export const NUMBER_COUNTER_KEY_SEPARATOR = '@';

/**
 * What stands for the counter in the key of a pattern with text after it. Fixed text holds no brace, and one in a short
 * code or a fiscal year label is doubled in the key (see {@link inCounterKey}), so no other pattern writes the same key.
 */
const COUNTER_MARK = '{#}';

/**
 * The longest key base of a series: every number a document can store then has a counter key that fits. Only a brace in a
 * short code or a fiscal year label takes a character more, and {@link numberCounterKey} refuses a key it makes too long.
 */
export const SERIES_KEY_BASE_MAX_LENGTH =
	NUMBER_COUNTER_KEY_MAX_LENGTH -
	NUMBER_COUNTER_KEY_SEPARATOR.length -
	COUNTER_MARK.length -
	(DOCUMENT_NUMBER_MAX_LENGTH - 1);

/** A piece of a pattern around its counter. */
type SurroundingPart = { kind: 'TEXT'; text: string } | { kind: 'TOKEN'; token: NumberPatternToken };

/** One piece of a pattern. */
type NumberPatternPart = SurroundingPart | { kind: 'COUNTER'; padding: number };

/** A pattern split into its pieces around its one counter. */
interface ParsedNumberPattern {
	before: SurroundingPart[];
	padding: number;
	after: SurroundingPart[];
}

/** What the tokens of a pattern are read from. */
export interface INumberPatternContext {
	/**
	 * The day the number is given for, `YYYY-MM-DD`: the document date, or the day of the confirmation in the
	 * organization's time zone when the series says so.
	 */
	day: string;
	/** The organization's short code, when it has one. */
	organizationCode?: string | null;
	/** The fiscal year `day` falls in; needed only by a pattern {@link usesFiscalYear} answers true for. */
	fiscalYear?: IDocumentFiscalYear;
}

/** A pattern with every token replaced, waiting for its counter. */
export interface IResolvedNumberPattern {
	/** The text before the counter. */
	prefix: string;
	/** The least digits the counter shows. */
	padding: number;
	/** The text after the counter, empty for a pattern that ends with it. */
	suffix: string;
}

/** Fixed text, a token between braces, or a brace that belongs to no token. */
const PIECE_PATTERN = /\{([^{}]*)\}|([^{}]+)|[{}]/g;
const COUNTER_PATTERN = /^#+$/;

const TOKENS: ReadonlySet<string> = new Set(Object.values(NumberPatternToken));

/** The tokens as a refusal lists them. */
const TOKEN_LIST = ['{#####}', ...Object.values(NumberPatternToken).map((token) => `{${token}}`)].join(', ');

/** The fewest characters each token shows; a fiscal year label and a short code have at least one. */
const TOKEN_MIN_LENGTH: Readonly<Record<NumberPatternToken, number>> = {
	[NumberPatternToken.YYYY]: 4,
	[NumberPatternToken.YY]: 2,
	[NumberPatternToken.MM]: 2,
	[NumberPatternToken.DD]: 2,
	[NumberPatternToken.DAY_OF_YEAR]: 3,
	[NumberPatternToken.WEEK]: 2,
	[NumberPatternToken.FISCAL_YEAR]: 1,
	[NumberPatternToken.FISCAL_START]: 4,
	[NumberPatternToken.ORG]: 1
};

const FISCAL_TOKENS: ReadonlySet<NumberPatternToken> = new Set([
	NumberPatternToken.FISCAL_YEAR,
	NumberPatternToken.FISCAL_START
]);

function isToken(name: string): name is NumberPatternToken {
	return TOKENS.has(name);
}

/**
 * Splits a pattern into its pieces.
 *
 * @throws RangeError with what is wrong when the pattern cannot number a document.
 */
function parse(pattern: string): ParsedNumberPattern {
	if (typeof pattern !== 'string' || pattern.trim() === '') {
		throw new RangeError('The pattern is empty.');
	}
	if (pattern.length > NUMBER_PATTERN_MAX_LENGTH) {
		throw new RangeError(
			`The pattern is ${pattern.length} characters long; it holds at most ${NUMBER_PATTERN_MAX_LENGTH}.`
		);
	}

	const parts = [...pattern.matchAll(PIECE_PATTERN)].map((piece) => partOf(pattern, piece));
	const counters = parts.filter((part) => part.kind === 'COUNTER');
	if (counters.length === 0) {
		throw new RangeError(`The pattern "${pattern}" has no counter: add one, for example {#####}.`);
	}
	if (counters.length > 1) {
		throw new RangeError(`The pattern "${pattern}" has ${counters.length} counters; a number has one.`);
	}

	const position = parts.indexOf(counters[0]);
	const surrounding = (some: NumberPatternPart[]) => some.filter((part) => part.kind !== 'COUNTER');
	const parsed: ParsedNumberPattern = {
		before: surrounding(parts.slice(0, position)),
		padding: counters[0].padding,
		after: surrounding(parts.slice(position + 1))
	};
	const problem = lengthProblem(pattern, parsed);
	if (problem) {
		throw new RangeError(problem);
	}
	return parsed;
}

/**
 * What is wrong with a pattern whose shortest number is already longer than a document stores, or `null`.
 *
 * @param shortCode The organization's short code, when it is known.
 */
function lengthProblem(pattern: string, parsed: ParsedNumberPattern, shortCode?: string): string | null {
	const lengthOf = (part: SurroundingPart): number => {
		if (part.kind === 'TEXT') {
			return part.text.length;
		}
		const isKnownShortCode = part.token === NumberPatternToken.ORG && shortCode !== undefined;
		return isKnownShortCode ? shortCode.length : TOKEN_MIN_LENGTH[part.token];
	};
	const shortest = [...parsed.before, ...parsed.after].reduce((sum, part) => sum + lengthOf(part), parsed.padding);
	return shortest > DOCUMENT_NUMBER_MAX_LENGTH
		? `The pattern "${pattern}" gives numbers of at least ${shortest} characters; a document holds at most ${DOCUMENT_NUMBER_MAX_LENGTH}.`
		: null;
}

/** The part a piece of the pattern text stands for. */
function partOf(pattern: string, [piece, name, text]: RegExpMatchArray): NumberPatternPart {
	if (text !== undefined) {
		return { kind: 'TEXT', text };
	}
	if (name === undefined) {
		throw new RangeError(`The pattern "${pattern}" has an unmatched "${piece}": a token is written {TOKEN}.`);
	}
	if (COUNTER_PATTERN.test(name)) {
		return { kind: 'COUNTER', padding: name.length };
	}
	if (isToken(name)) {
		return { kind: 'TOKEN', token: name };
	}
	throw new RangeError(`The pattern "${pattern}" has the unknown token ${piece}. The tokens are ${TOKEN_LIST}.`);
}

/** Whether a parsed pattern holds one of some tokens. */
function holdsToken(parsed: ParsedNumberPattern, tokens: ReadonlySet<NumberPatternToken>): boolean {
	return [...parsed.before, ...parsed.after].some((part) => part.kind === 'TOKEN' && tokens.has(part.token));
}

/** The short code a caller stated, or `null` when the organization has none. */
function shortCodeOf(organizationCode: string | null | undefined): string | null {
	return organizationCode?.trim() || null;
}

/** The refusal of a pattern that shows a short code the organization does not have. */
function missingShortCode(pattern: string): string {
	return `The pattern "${pattern}" has {ORG}, and the organization has no short code.`;
}

/**
 * What is wrong with a pattern on its own, or `null` when it can number documents. It says nothing about an
 * organization, so it is what a document type's default pattern is checked with.
 *
 * @param pattern The pattern.
 */
export function numberPatternProblem(pattern: string): string | null {
	try {
		parse(pattern);
		return null;
	} catch (error) {
		if (error instanceof RangeError) {
			return error.message;
		}
		throw error;
	}
}

/**
 * What is wrong with a pattern for one organization, or `null` when its documents can be numbered with it: the check
 * made before a series is saved.
 *
 * @param pattern The pattern.
 * @param organizationCode The organization's short code, when it has one.
 */
export function organizationNumberPatternProblem(
	pattern: string,
	organizationCode: string | null | undefined
): string | null {
	const problem = numberPatternProblem(pattern);
	if (problem) {
		return problem;
	}
	const parsed = parse(pattern);
	if (!holdsToken(parsed, new Set([NumberPatternToken.ORG]))) {
		return null;
	}
	const shortCode = shortCodeOf(organizationCode);
	return shortCode ? lengthProblem(pattern, parsed, shortCode) : missingShortCode(pattern);
}

/**
 * Whether a pattern shows the fiscal year, so its caller looks it up only when it is needed.
 *
 * @throws RangeError when the pattern cannot number a document.
 */
export function usesFiscalYear(pattern: string): boolean {
	return holdsToken(parse(pattern), FISCAL_TOKENS);
}

/** The day of the year, 1 for January 1. */
function dayOfYear(day: string): number {
	return daysBetween(`${day.slice(0, 4)}-01-01`, day) + 1;
}

/**
 * The week of the calendar year, weeks starting on Monday and week 1 being the one that holds January 4 (ISO 8601).
 *
 * The count stays inside the calendar year of the day. The days before week 1 are week 0 and the days after week 52
 * that ISO 8601 counts to the next year are week 53: `{YYYY}-{WEEK}` would otherwise show 2025-12-30 as `2025-01`, on
 * the counter January 2025 used.
 */
function weekOfYear(day: string): number {
	const januaryFourth = `${day.slice(0, 4)}-01-04`;
	// 1970-01-05 was a Monday.
	const daysSinceMonday = ((daysBetween('1970-01-05', januaryFourth) % 7) + 7) % 7;
	const firstMonday = addDaysToDay(januaryFourth, -daysSinceMonday);
	return Math.floor(daysBetween(firstMonday, day) / 7) + 1;
}

function digits(value: number, width: number): string {
	return String(value).padStart(width, '0');
}

/** The fiscal year of the context, which a pattern with a fiscal token cannot do without. */
function fiscalYearOf(pattern: string, context: INumberPatternContext): IDocumentFiscalYear {
	const { fiscalYear } = context;
	if (!fiscalYear?.label?.trim() || !isRealDay(fiscalYear.startOn)) {
		throw new RangeError(`The pattern "${pattern}" shows the fiscal year, and none is known for ${context.day}.`);
	}
	return fiscalYear;
}

/** The text a token stands for. Date tokens have a fixed width, so a counter beside one never reads as part of the date. */
function textOfToken(pattern: string, token: NumberPatternToken, context: INumberPatternContext): string {
	const { day } = context;
	switch (token) {
		case NumberPatternToken.YYYY:
			return day.slice(0, 4);
		case NumberPatternToken.YY:
			return day.slice(2, 4);
		case NumberPatternToken.MM:
			return day.slice(5, 7);
		case NumberPatternToken.DD:
			return day.slice(8, 10);
		case NumberPatternToken.DAY_OF_YEAR:
			return digits(dayOfYear(day), 3);
		case NumberPatternToken.WEEK:
			return digits(weekOfYear(day), 2);
		case NumberPatternToken.FISCAL_YEAR:
			return fiscalYearOf(pattern, context).label.trim();
		case NumberPatternToken.FISCAL_START:
			return fiscalYearOf(pattern, context).startOn.slice(0, 4);
		case NumberPatternToken.ORG: {
			const shortCode = shortCodeOf(context.organizationCode);
			if (!shortCode) {
				throw new RangeError(missingShortCode(pattern));
			}
			return shortCode;
		}
	}
}

/**
 * Replaces every token of a pattern for one day and organization, leaving its counter open.
 *
 * @param pattern The pattern.
 * @param context The day, and the short code and fiscal year where the pattern shows them.
 * @returns The text around the counter.
 * @throws RangeError when the pattern cannot number a document, when the day is not one, or when the pattern shows a
 *   short code or a fiscal year the context does not have.
 */
export function resolveNumberPattern(pattern: string, context: INumberPatternContext): IResolvedNumberPattern {
	const { before, padding, after } = parse(pattern);
	if (!isRealDay(context.day)) {
		throw new RangeError(`The day a number is given for is not a day: ${String(context.day)}.`);
	}

	const textOf = (parts: SurroundingPart[]): string =>
		parts.map((part) => (part.kind === 'TEXT' ? part.text : textOfToken(pattern, part.token, context))).join('');

	return { prefix: textOf(before), padding, suffix: textOf(after) };
}

/** Text around the counter as its key holds it: with each `{` doubled, it never reads as the counter's mark. */
function inCounterKey(text: string): string {
	return text.replace(/\{/g, '{{');
}

/**
 * The key of the counter a resolved pattern counts on: `<seriesKeyBase>@<prefix>`, the core sequence row of that name.
 *
 * Text after the counter is part of the key, behind a `{#}` that stands for the counter, so `{####}/{YYYY}` starts again
 * each year as `{YYYY}/{####}` does.
 *
 * @param seriesKeyBase The key base of the series.
 * @param resolved The resolved pattern.
 * @throws RangeError when the key is longer than a number record stores.
 */
export function numberCounterKey(seriesKeyBase: string, resolved: IResolvedNumberPattern): string {
	const afterCounter = resolved.suffix ? `${COUNTER_MARK}${inCounterKey(resolved.suffix)}` : '';
	const key = `${seriesKeyBase}${NUMBER_COUNTER_KEY_SEPARATOR}${inCounterKey(resolved.prefix)}${afterCounter}`;
	if (key.length > NUMBER_COUNTER_KEY_MAX_LENGTH) {
		throw new RangeError(
			`The counter key "${key}" is ${key.length} characters long; it holds at most ${NUMBER_COUNTER_KEY_MAX_LENGTH}.`
		);
	}
	return key;
}

/**
 * The number a resolved pattern gives for one value of its counter. A value with more digits than the padding is shown
 * whole.
 *
 * @param resolved The resolved pattern.
 * @param value The value the counter handed out.
 * @throws RangeError when the value is not a whole number from 0, or the number is longer than a document stores.
 */
export function formatDocumentNumber(resolved: IResolvedNumberPattern, value: number): string {
	if (!Number.isSafeInteger(value) || value < 0) {
		throw new RangeError(`A counter hands out whole numbers from 0, and ${String(value)} is not one.`);
	}
	const number = `${resolved.prefix}${digits(value, resolved.padding)}${resolved.suffix}`;
	if (number.length > DOCUMENT_NUMBER_MAX_LENGTH) {
		throw new RangeError(
			`The number "${number}" is ${number.length} characters long; a document holds at most ${DOCUMENT_NUMBER_MAX_LENGTH}.`
		);
	}
	return number;
}

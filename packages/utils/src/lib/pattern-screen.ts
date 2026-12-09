import { IPatternAnalysisOptions, IPatternVerdict, analyzePattern } from './pattern-safety';

/** The maximum length of a `MATCHES` pattern. */
export const RULE_MAX_PATTERN_LENGTH = 256;

/** How a caller of {@link isSafePattern} or {@link describePattern} compiles the pattern it asks about. */
export type PatternSafetyOptions = Partial<Pick<IPatternAnalysisOptions, 'caseInsensitive'>>;

/**
 * How the rule engine compiles a `MATCHES` pattern — anchored, and with no flags — stated once so that
 * the write path and the evaluator analyse a pattern the same way and cannot reach different verdicts.
 */
export const RULE_MATCHES_PATTERN_OPTIONS: Readonly<PatternSafetyOptions> = Object.freeze({ caseInsensitive: false });

/**
 * Whether a pattern may be compiled and run.
 *
 * The decision itself lives in {@link analyzePattern}, which states what it checks and — as
 * importantly — what it cannot. This is the yes-or-no face of it; {@link describePattern} is the face
 * that says why, for a caller that has to tell an author what to change.
 *
 * The screen this replaced was two regular expressions and was bypassed by `(a|a)+`, `(?:a|a?)+`,
 * `((a+))+`, `(a+){2,}` and `.*.*.*.*x`, none of which contains a `+` or `*` directly inside a flat
 * group followed by another — the only thing it looked for. A rule carrying one of those was accepted,
 * stored, and then run against buyer-controlled text on every cart write, where it pinned the event
 * loop for every tenant on the pod.
 *
 * @param pattern The pattern to inspect, without the anchors the caller adds.
 * @param options Whether the caller compiles with `i`. A caller that does not say gets the verdict
 * that holds either way, because a pattern safe without `i` can still backtrack with it: `(?:a|A)+`.
 * @returns True when the pattern is a full-match expression that cannot backtrack catastrophically.
 */
export function isSafePattern(pattern: string, options: PatternSafetyOptions = {}): boolean {
	return describePattern(pattern, options).safe;
}

/**
 * Whether a pattern may be compiled and run, and why not when it may not.
 *
 * @param pattern The pattern to inspect, without the anchors the caller adds.
 * @param options Whether the caller compiles with `i`; see {@link isSafePattern} for the default.
 * @returns The verdict, carrying the reason and a sentence naming the offending construct.
 */
export function describePattern(pattern: string, options: PatternSafetyOptions = {}): IPatternVerdict {
	return analyzePattern(pattern, {
		maxLength: RULE_MAX_PATTERN_LENGTH,
		caseInsensitive: options.caseInsensitive ?? true
	});
}

/** A pattern the analysis has screened: the verdict, and the source to compile when it passed. */
export interface ISanitizedPattern extends IPatternVerdict {
	/**
	 * The anchored source, `^(?:pattern)$`. Present only when the analysis accepted the pattern, and the
	 * only string an author's pattern is ever compiled to run from.
	 */
	source?: string;
}

/**
 * Screens an author's pattern and returns the one form in which it may be compiled to run.
 *
 * A `MATCHES` rule and a postal-code pattern are regular expressions on purpose — the column holds one
 * — so the pattern is sanitised by screening it, not by escaping it: escaping would turn every pattern
 * into a literal and remove the feature. The verdict is {@link describePattern}'s, and the source is
 * produced only when that verdict is safe, anchored as `^(?:…)$` so that a pattern states what the
 * whole value is. A caller that compiles `source` therefore cannot run a pattern the analysis refused,
 * nor anchor it differently from the form the analysis modelled — both were one forgotten `if` away
 * while every caller checked the verdict and then rebuilt `^(?:${pattern})$` for itself.
 *
 * @param pattern The pattern as the author wrote it, without anchors.
 * @param options Whether the caller compiles with `i`; see {@link isSafePattern} for the default. The
 * caller compiles `source` with the flags it stated here.
 * @returns The verdict, carrying `source` when, and only when, the pattern is safe.
 */
export function sanitizeRegExp(pattern: string, options: PatternSafetyOptions = {}): ISanitizedPattern {
	const verdict = describePattern(pattern, options);

	return verdict.safe ? { ...verdict, source: `^(?:${pattern})$` } : verdict;
}

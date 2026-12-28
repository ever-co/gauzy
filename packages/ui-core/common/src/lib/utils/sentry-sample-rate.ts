/** The share of transactions and session replays sent to Sentry when no usable rate is configured. */
const DEFAULT_SENTRY_SAMPLE_RATE = 0.01;

/**
 * Reads `SENTRY_TRACES_SAMPLE_RATE` as the decimal it is: `0.1` samples one in ten, `0` turns sampling off and `1`
 * samples everything.
 *
 * Anything Sentry would refuse falls back to 1 in 100: a value that is not a number (empty, or a `DOCKER_…`
 * placeholder nobody replaced) and a number outside 0 to 1. The whole value has to be a number: `parseFloat` would
 * read `1%` as 1, everything, and `0,1` as 0, nothing.
 *
 * @param value The rate as configured.
 * @returns A rate between 0 and 1.
 */
export function parseSentrySampleRate(value: string | null | undefined): number {
	// `Number` reads an empty text as 0.
	const rate = value?.trim() ? Number(value) : NaN;
	// NaN fails both comparisons.
	return rate >= 0 && rate <= 1 ? rate : DEFAULT_SENTRY_SAMPLE_RATE;
}

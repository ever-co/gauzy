/**
 * Arithmetic on stretches of time. The engine counts in the whole minutes a clock shows: a check-in at 07:10:40 is one
 * at 07:10, so what people read in the list of their check-ins adds up to the total of the day.
 */

const MINUTE = 60_000;

/** From one minute since the epoch to another; the last one is not part of it. */
export interface IMinuteSpan {
	readonly from: number;
	readonly to: number;
}

/** The minute a clock shows at the instant, since the epoch. */
export function minuteOf(instant: Date): number {
	return Math.floor(instant.getTime() / MINUTE);
}

/** The minutes from `from` to `to`, never negative. */
function lengthOf({ from, to }: IMinuteSpan): number {
	return Math.max(0, to - from);
}

/** The time the spans cover together, in order: what overlaps or touches becomes one span, and empty ones go. */
export function joinSpans(spans: readonly IMinuteSpan[]): IMinuteSpan[] {
	const joined: IMinuteSpan[] = [];
	const ordered = spans.filter((span) => lengthOf(span) > 0).sort((left, right) => left.from - right.from);
	for (const span of ordered) {
		const last = joined.at(-1);
		if (last && span.from <= last.to) {
			joined[joined.length - 1] = { from: last.from, to: Math.max(last.to, span.to) };
		} else {
			joined.push({ from: span.from, to: span.to });
		}
	}
	return joined;
}

/** The time of the spans that none of the others covers. */
export function subtractSpans(spans: readonly IMinuteSpan[], others: readonly IMinuteSpan[]): IMinuteSpan[] {
	const holes = joinSpans(others);
	return joinSpans(spans).flatMap((span) => {
		const rest: IMinuteSpan[] = [];
		let from = span.from;
		for (const hole of holes) {
			rest.push({ from, to: Math.min(hole.from, span.to) });
			from = Math.max(from, hole.to);
		}
		rest.push({ from, to: span.to });
		return rest.filter((part) => lengthOf(part) > 0);
	});
}

/** The time both lists of spans cover. */
export function intersectSpans(spans: readonly IMinuteSpan[], others: readonly IMinuteSpan[]): IMinuteSpan[] {
	return subtractSpans(spans, subtractSpans(spans, others));
}

/** The minutes the spans cover, each once. */
export function minutesIn(spans: readonly IMinuteSpan[]): number {
	return joinSpans(spans).reduce((total, span) => total + lengthOf(span), 0);
}

/** The time between the spans, from the first to the last. */
export function gapsBetween(spans: readonly IMinuteSpan[]): IMinuteSpan[] {
	const joined = joinSpans(spans);
	return joined.slice(1).map((span, index) => ({ from: joined[index].to, to: span.from }));
}

/** The minutes the spans cover before a minute, and from it on. */
export function minutesAround(spans: readonly IMinuteSpan[], minute: number): { before: number; after: number } {
	const before = minutesIn(intersectSpans(spans, [{ from: -Infinity, to: minute }]));
	return { before, after: minutesIn(spans) - before };
}

/** The last `minutes` minutes the spans cover. */
export function lastMinutes(spans: readonly IMinuteSpan[], minutes: number): IMinuteSpan[] {
	const tail: IMinuteSpan[] = [];
	let missing = minutes;
	for (const span of joinSpans(spans).reverse()) {
		if (missing <= 0) {
			break;
		}
		const taken = Math.min(missing, lengthOf(span));
		tail.unshift({ from: span.to - taken, to: span.to });
		missing -= taken;
	}
	return tail;
}

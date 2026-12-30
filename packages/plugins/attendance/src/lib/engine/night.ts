import { IMinuteSpan, intersectSpans, minuteOf } from './intervals';
import { addDays, localDateOf, periodOn } from './local-time';

const MINUTE = 60_000;

/** The night period in clock times, `HH:mm`; an end that is not after the start is on the next day. */
export interface INightPeriod {
	nightStart?: string | null;
	nightEnd?: string | null;
}

/**
 * The part of the spans inside the night period, on every night they touch. The night is read on the clock of the
 * zone, so it is an hour shorter or longer when the clocks change.
 */
export function nightSpans(spans: readonly IMinuteSpan[], period: INightPeriod, timeZone: string): IMinuteSpan[] {
	const { nightStart, nightEnd } = period;
	if (!nightStart || !nightEnd || nightStart === nightEnd || spans.length === 0) {
		return [];
	}
	const first = Math.min(...spans.map(({ from }) => from));
	const last = Math.max(...spans.map(({ to }) => to));
	const nights: IMinuteSpan[] = [];
	const lastDate = localDateOf(new Date(last * MINUTE), timeZone);
	// The night before the first date may reach into it.
	let date = addDays(localDateOf(new Date(first * MINUTE), timeZone), -1);
	while (date <= lastDate) {
		const { startsAt, endsAt } = periodOn(date, nightStart, nightEnd, timeZone);
		nights.push({ from: minuteOf(startsAt), to: minuteOf(endsAt) });
		date = addDays(date, 1);
	}
	return intersectSpans(spans, nights);
}

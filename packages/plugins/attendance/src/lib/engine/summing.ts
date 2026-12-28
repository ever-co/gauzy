import { ShiftSummingEnum } from '@gauzy/contracts';
import { IMinuteSpan, gapsBetween, joinSpans, minuteOf, minutesIn, subtractSpans } from './intervals';
import { IPairedMarks } from './pairing';

/**
 * The time somebody worked: the check-ins summed as the shift says, joined with the time of the other sources, so
 * what two sources saw at once counts once. A break of any source is taken off the check-ins, and time another source
 * recorded as work during a break is work.
 *
 * @param checkIns The paired check-ins.
 * @param summing From the first in to the last out, or each pair on its own.
 * @param others The paired marks of tracked time and of the calendar, which are always summed pair by pair.
 */
export function workedSpans(
	checkIns: IPairedMarks,
	summing: ShiftSummingEnum,
	others: readonly IPairedMarks[]
): IMinuteSpan[] {
	const breaks = [checkIns, ...others].flatMap((source) => source.breaks);
	const present = summing === ShiftSummingEnum.FIRST_LAST ? envelopeOf(checkIns.pairs) : checkIns.pairs;
	return joinSpans([
		...subtractSpans(present, [...breaks, ...checkIns.unfinishedBreaks]),
		...others.flatMap((source) => subtractSpans(source.pairs, [...source.breaks, ...source.unfinishedBreaks]))
	]);
}

/** One span from the start of the first to the end of the last. */
function envelopeOf(spans: readonly IMinuteSpan[]): IMinuteSpan[] {
	const joined = joinSpans(spans);
	return joined.length > 0 ? [{ from: joined[0].from, to: joined[joined.length - 1].to }] : [];
}

/**
 * The minutes between two stretches of work. A stretch between them that holds a mark without its counterpart is left
 * out: nobody knows whether it was a break.
 */
export function recordedBreakMinutes(worked: readonly IMinuteSpan[], sources: readonly IPairedMarks[]): number {
	const unpaired = sources.flatMap((source) => source.unpaired.map(({ mark }) => minuteOf(mark.occurredAt)));
	const known = gapsBetween(worked).filter(({ from, to }) => !unpaired.some((at) => at >= from && at <= to));
	return minutesIn(known);
}

/**
 * How much of the unpaid break is still to be taken off the worked time: what no recorded break covers. It comes off
 * the time beyond half the day only, so somebody who worked half a day has worked all of it.
 */
export function unpaidBreakLeft(
	unpaidBreakMinutes: number,
	recordedMinutes: number,
	presentMinutes: number,
	fullMinutes: number
): number {
	const beyondHalf = Math.max(0, presentMinutes - Math.ceil(fullMinutes / 2));
	return Math.min(Math.max(0, unpaidBreakMinutes - recordedMinutes), beyondHalf);
}

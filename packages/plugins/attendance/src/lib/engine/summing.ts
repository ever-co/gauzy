import { CheckInDirectionEnum, ShiftSummingEnum } from '@gauzy/contracts';
import { IMinuteSpan, gapsBetween, joinSpans, minuteOf, minutesIn, subtractSpans } from './intervals';
import { IPairedMarks, IResolvedMark } from './pairing';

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

/**
 * One span from the start of the first to the end of the last. A check-out missing in between takes nothing off: the
 * span is the same whenever it was.
 */
function envelopeOf(spans: readonly IMinuteSpan[]): IMinuteSpan[] {
	const joined = joinSpans(spans);
	return joined.length > 0 ? [{ from: joined[0].from, to: joined[joined.length - 1].to }] : [];
}

/**
 * The minutes somebody was surely on a break: the breaks they recorded, and between two stretches of work the time from
 * going to coming back. A mark without its counterpart in between, such as a badge read twice, hides no more than the
 * part nobody knows about.
 */
export function recordedBreakMinutes(worked: readonly IMinuteSpan[], sources: readonly IPairedMarks[]): number {
	const recorded = sources.flatMap((source) => source.breaks);
	const unpaired = sources
		.flatMap((source) => source.unpaired)
		.sort((left, right) => left.mark.occurredAt.getTime() - right.mark.occurredAt.getTime());
	const away = gapsBetween(worked).flatMap((gap) => awayIn(gap, unpaired));
	return minutesIn([...subtractSpans(recorded, worked), ...away]);
}

/**
 * The minutes of the day that count as nothing already: the recorded breaks, a break nobody knows the end of, and all
 * of the time between two stretches of work. No unpaid break is taken off the work for what they cover.
 */
export function uncountedMinutes(worked: readonly IMinuteSpan[], sources: readonly IPairedMarks[]): number {
	const breaks = sources.flatMap((source) => [...source.breaks, ...source.unfinishedBreaks]);
	return minutesIn([...subtractSpans(breaks, worked), ...gapsBetween(worked)]);
}

/**
 * The parts of a gap that begin with a departure and end with an arrival. Its own edges are one each; of the marks
 * without a counterpart, in the order they were made, an out is a departure, an in an arrival, and a break mark neither.
 */
function awayIn(gap: IMinuteSpan, unpaired: readonly IResolvedMark[]): IMinuteSpan[] {
	const away: IMinuteSpan[] = [];
	let leftAt: number | null = gap.from;
	for (const { mark, direction } of unpaired) {
		const at = minuteOf(mark.occurredAt);
		if (at < gap.from || at > gap.to) {
			continue;
		}
		if (leftAt !== null && direction === CheckInDirectionEnum.IN) {
			away.push({ from: leftAt, to: at });
		}
		leftAt = direction === CheckInDirectionEnum.OUT ? at : null;
	}
	return leftAt === null ? away : [...away, { from: leftAt, to: gap.to }];
}

/**
 * How much of the unpaid break is still to be taken off the worked time: what no uncounted time covers. It comes off
 * the time beyond half the day only, so somebody who worked half a day has worked all of it.
 */
export function unpaidBreakLeft(
	unpaidBreakMinutes: number,
	uncounted: number,
	presentMinutes: number,
	fullMinutes: number
): number {
	const beyondHalf = Math.max(0, presentMinutes - Math.ceil(fullMinutes / 2));
	return Math.min(Math.max(0, unpaidBreakMinutes - uncounted), beyondHalf);
}

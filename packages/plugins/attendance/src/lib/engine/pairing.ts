import { CheckInDirectionEnum, ShiftPairingEnum } from '@gauzy/contracts';
import { AttendanceMark } from './engine.types';
import { IMinuteSpan, minuteOf } from './intervals';

const { IN, OUT, BREAK_START, BREAK_END, UNSPECIFIED } = CheckInDirectionEnum;

/** A mark with the direction it was read as. */
export interface IResolvedMark {
	mark: AttendanceMark;
	direction: CheckInDirectionEnum;
}

/** The marks of one source, put in pairs. */
export interface IPairedMarks {
	/** Every mark in the order it was read. */
	marks: IResolvedMark[];
	/** From each in to its out, breaks included. */
	pairs: IMinuteSpan[];
	/** From each break start to its end. */
	breaks: IMinuteSpan[];
	/** From a break start to the out that followed without an end: nobody knows how long the break was. */
	unfinishedBreaks: IMinuteSpan[];
	/** The marks without their counterpart. What they would have begun or ended counts as nothing. */
	unpaired: IResolvedMark[];
}

interface IPairingState {
	pairing: ShiftPairingEnum;
	openIn: IResolvedMark | null;
	openBreak: IResolvedMark | null;
	result: IPairedMarks;
}

/**
 * Of marks at the same instant, the order that closes before it opens: a run that ends when the next one starts, or a
 * break that ends as its run goes on.
 */
const ORDER_AT_ONE_INSTANT = [BREAK_END, OUT, IN, BREAK_START];

/**
 * Puts check-ins in pairs. By direction, an in goes with the out that follows it, and a mark that does not say what it
 * is continues from the last state: it ends a break, else it is an out for somebody who is in and an in for somebody
 * who is not. Alternately, marks are in, out, in, out whatever they say. Break marks are always read as they are.
 *
 * Nothing is made up for a mark without its counterpart: it is named, and counts as nothing.
 */
export function pairMarks(marks: readonly AttendanceMark[], pairing: ShiftPairingEnum): IPairedMarks {
	const state: IPairingState = {
		pairing,
		openIn: null,
		openBreak: null,
		result: { marks: [], pairs: [], breaks: [], unfinishedBreaks: [], unpaired: [] }
	};
	const waiting = [...marks].sort(inReadingOrder);
	while (waiting.length > 0) {
		const [mark] = waiting.splice(nextIndex(waiting, state), 1);
		read({ mark, direction: directionOf(mark, state) }, state);
	}
	const { openIn, openBreak, result } = state;
	for (const open of [openIn, openBreak]) {
		if (open) {
			result.unpaired.push(open);
		}
	}
	result.unpaired.sort((left, right) => timeOf(left.mark) - timeOf(right.mark));
	return result;
}

/**
 * The order marks are read in, whatever order they arrive in. Of two at the same instant, the one that says no
 * direction goes first, so the one that does has the last word; between equals, the id decides.
 */
export function inReadingOrder(left: AttendanceMark, right: AttendanceMark): number {
	return (
		timeOf(left) - timeOf(right) ||
		Number(right.direction === UNSPECIFIED) - Number(left.direction === UNSPECIFIED) ||
		Number(left.id > right.id) - Number(left.id < right.id)
	);
}

function timeOf(mark: AttendanceMark): number {
	return mark.occurredAt.getTime();
}

/** The next mark to read: of those at the earliest instant, one that fits the state, closing marks first. */
function nextIndex(waiting: readonly AttendanceMark[], state: IPairingState): number {
	const atOnce = waiting.filter((mark) => timeOf(mark) === timeOf(waiting[0]));
	if (atOnce.length === 1) {
		return 0;
	}
	const ranks = atOnce.map((mark) => {
		const direction = directionOf(mark, state);
		const unfit = fits(direction, state) ? 0 : ORDER_AT_ONE_INSTANT.length;
		return unfit + ORDER_AT_ONE_INSTANT.indexOf(direction);
	});
	return ranks.indexOf(Math.min(...ranks));
}

function isBreakMark(direction: CheckInDirectionEnum): boolean {
	return direction === BREAK_START || direction === BREAK_END;
}

function directionOf(
	{ direction }: AttendanceMark,
	{ pairing, openIn, openBreak }: IPairingState
): CheckInDirectionEnum {
	if (isBreakMark(direction)) {
		return direction;
	}
	const alternates = pairing === ShiftPairingEnum.ALTERNATE;
	if (!alternates && direction !== UNSPECIFIED) {
		return direction;
	}
	if (!alternates && openBreak) {
		return BREAK_END;
	}
	return openIn ? OUT : IN;
}

function fits(direction: CheckInDirectionEnum, { openIn, openBreak }: IPairingState): boolean {
	switch (direction) {
		case IN:
			return !openIn;
		case OUT:
			return Boolean(openIn);
		case BREAK_START:
			return !openBreak;
		default:
			return Boolean(openBreak);
	}
}

function spanOf(start: IResolvedMark, end: IResolvedMark): IMinuteSpan {
	return { from: minuteOf(start.mark.occurredAt), to: minuteOf(end.mark.occurredAt) };
}

function read(next: IResolvedMark, state: IPairingState): void {
	state.result.marks.push(next);
	switch (next.direction) {
		case IN:
			return readIn(next, state);
		case OUT:
			return readOut(next, state);
		case BREAK_START:
			return readBreakStart(next, state);
		default:
			return readBreakEnd(next, state);
	}
}

function readIn(next: IResolvedMark, state: IPairingState): void {
	if (state.openBreak) {
		// Back from the break: whoever was in before it still is.
		state.result.breaks.push(spanOf(state.openBreak, next));
		state.openBreak = null;
		state.openIn ??= next;
		return;
	}
	if (state.openIn) {
		state.result.unpaired.push(state.openIn);
	}
	state.openIn = next;
}

function readOut(next: IResolvedMark, state: IPairingState): void {
	const { openIn, openBreak, result } = state;
	// Whoever leaves is on no break any more, so what comes next does not end one.
	state.openIn = null;
	state.openBreak = null;
	if (openBreak) {
		result.unpaired.push(openBreak);
	}
	if (!openIn) {
		result.unpaired.push(next);
		return;
	}
	if (openBreak) {
		result.unfinishedBreaks.push(spanOf(openBreak, next));
	}
	result.pairs.push(spanOf(openIn, next));
}

function readBreakStart(next: IResolvedMark, state: IPairingState): void {
	if (state.openBreak) {
		// The break goes on from its first start.
		state.result.unpaired.push(next);
		return;
	}
	state.openBreak = next;
}

function readBreakEnd(next: IResolvedMark, state: IPairingState): void {
	if (!state.openBreak) {
		state.result.unpaired.push(next);
		return;
	}
	state.result.breaks.push(spanOf(state.openBreak, next));
	state.openBreak = null;
}

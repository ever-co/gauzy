/** `YYYY-MM-DD`, as a date field holds it. */
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** The day a date field holds as local midnight, or nothing for an empty or unfinished field. */
function localDay(value: string | null | undefined, daysLater = 0): Date | null {
	const match = DAY.exec(value ?? '');
	if (!match) return null;
	const day = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + daysLater);
	return Number.isNaN(day.getTime()) ? null : day;
}

/** The first instant of the day, in the reader's time zone. */
export function startOfDay(value: string | null | undefined): Date | null {
	return localDay(value);
}

/** The first instant after the day, for a bound that is itself left out of the range. */
export function startOfNextDay(value: string | null | undefined): Date | null {
	return localDay(value, 1);
}

/** The last instant of the day, in the reader's time zone, so that a range includes its last day. */
export function endOfDay(value: string | null | undefined): Date | null {
	const next = startOfNextDay(value);
	return next ? new Date(next.getTime() - 1) : null;
}

/**
 * Minutes of a late arrival, counted from the start and not from the end of the grace; 0 within the grace.
 *
 * @param arrivedAt The minute of the first in, or null when nobody knows it.
 */
export function lateMinutes(arrivedAt: number | null, startsAt: number, graceMinutes: number): number {
	return beyondGrace(arrivedAt === null ? 0 : arrivedAt - startsAt, graceMinutes);
}

/**
 * Minutes of an early departure, counted to the end of the shift; 0 within the grace.
 *
 * @param leftAt The minute of the last out, or null when nobody knows it.
 */
export function earlyMinutes(leftAt: number | null, endsAt: number, graceMinutes: number): number {
	return beyondGrace(leftAt === null ? 0 : endsAt - leftAt, graceMinutes);
}

function beyondGrace(minutes: number, graceMinutes: number): number {
	return minutes > graceMinutes ? minutes : 0;
}

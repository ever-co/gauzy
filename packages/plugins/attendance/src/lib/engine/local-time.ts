import * as moment from 'moment-timezone';

const DATE = 'YYYY-MM-DD';
const DATE_AND_TIME = 'YYYY-MM-DD HH:mm';

/**
 * The instant a clock in the zone shows the time on the date. A time the clock skips when daylight saving begins is
 * read as the one an hour later; of a time it shows twice when daylight saving ends, the first is meant.
 *
 * @throws RangeError for a zone or a time that does not exist: a wrong hour would be somebody's pay.
 */
export function instantAt(date: string, time: string, timeZone: string): Date {
	assertZone(timeZone);
	const instant = moment.tz(`${date} ${time}`, DATE_AND_TIME, true, timeZone);
	if (!instant.isValid()) {
		throw new RangeError(`No such date and time: "${date} ${time}"`);
	}
	return instant.toDate();
}

/** The date a calendar in the zone shows at the instant. */
export function localDateOf(instant: Date, timeZone: string): string {
	assertZone(timeZone);
	return moment.tz(instant, timeZone).format(DATE);
}

/** The date some days later, or earlier for a negative number. */
export function addDays(date: string, days: number): string {
	return moment.utc(date, DATE, true).add(days, 'days').format(DATE);
}

/**
 * The start and the end of a period of a day that is given by its clock times: an end that is not after the start is
 * on the next day.
 */
export function periodOn(date: string, start: string, end: string, timeZone: string): { startsAt: Date; endsAt: Date } {
	const endDate = end > start ? date : addDays(date, 1);
	return { startsAt: instantAt(date, start, timeZone), endsAt: instantAt(endDate, end, timeZone) };
}

function assertZone(timeZone: string): void {
	if (!moment.tz.zone(timeZone)) {
		throw new RangeError(`Unknown time zone: "${timeZone}"`);
	}
}

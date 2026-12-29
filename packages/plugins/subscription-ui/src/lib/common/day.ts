/** The day of a date field (`2026-12-28`), in the time zone of the person who chose it. */
function partsOf(day: string): [number, number, number] | null {
	const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
	return match ? [Number(match[1]), Number(match[2]) - 1, Number(match[3])] : null;
}

/** A day as a date field writes it. */
export function dayOf(date: Date): string {
	const two = (value: number) => String(value).padStart(2, '0');
	return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

export function dayAfter(date: Date): string {
	return dayOf(new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1));
}

/** The first moment of a day. */
export function startOfDay(day: string): string | undefined {
	const parts = partsOf(day);
	return parts ? new Date(...parts).toISOString() : undefined;
}

/** The last moment of a day that is over; nothing for today, which is not over: the API then takes the present. */
export function endOfDay(day: string, now: Date): string | undefined {
	const parts = partsOf(day);
	if (!parts || day >= dayOf(now)) return undefined;
	const [year, month, date] = parts;
	return new Date(year, month, date, 23, 59, 59, 999).toISOString();
}

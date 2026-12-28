/** The part of a link a collection is known by, made of its name: "Summer sale 2027" becomes "summer-sale-2027". */
export function slugOf(name: string): string {
	return name
		.normalize('NFD')
		.replace(/[\u0300-\u036f]/g, '')
		.normalize('NFC')
		.toLowerCase()
		.replace(/[^\p{L}\p{M}\p{N}]+/gu, '-')
		.replace(/^-+|-+$/g, '');
}

/** A moment as a `datetime-local` field holds it: the person's own time, to the minute. */
export function toFieldTime(moment: string | Date | null | undefined): string {
	if (!moment) return '';
	const date = new Date(moment);
	if (Number.isNaN(date.getTime())) return '';
	const two = (value: number) => String(value).padStart(2, '0');
	const day = `${String(date.getFullYear()).padStart(4, '0')}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
	return `${day}T${two(date.getHours())}:${two(date.getMinutes())}`;
}

/**
 * The moment a `datetime-local` field names. A field that still says what it was filled with names the moment it was
 * filled from: the field holds no seconds, and an hour that comes twice in autumn only once.
 */
export function momentIn(text: string, filledFrom?: string | Date | null): Date {
	return new Date(filledFrom && text === toFieldTime(filledFrom) ? filledFrom : text);
}

/** The moment a `datetime-local` field names, as the API takes it. */
export function fromFieldTime(text: string, filledFrom?: string | Date | null): string | null {
	return text ? momentIn(text, filledFrom).toISOString() : null;
}

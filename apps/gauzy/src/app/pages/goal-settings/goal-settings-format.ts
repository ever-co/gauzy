/**
 * The i18n key of an enum's value: the record stores the VALUE ('Numerical'), the keys are indexed by the enum KEY.
 * A value the enum does not have is returned as it is, which the translation leaves alone.
 */
export function enumKey(value: string, enumType: Record<string, string>, i18nPrefix: string): string | null {
	const key = Object.keys(enumType).find((name) => enumType[name] === value);
	return key ? `${i18nPrefix}.${key}` : value || null;
}

/** A value in the viewer's number format, followed by its unit. */
export function formatValue(
	value: number | null | undefined,
	unit: string | null | undefined,
	locale: string
): string | null {
	if (value === null || value === undefined) {
		return null;
	}
	const number = new Intl.NumberFormat(locale).format(value);
	return unit ? `${number} ${unit}` : number;
}

/** A 3- or 6-digit hex colour, with or without its `#`. */
const HEX_COLOR = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i;

/** The lozenge of a size or priority with no colour of its own: a neutral grey. */
const NEUTRAL_COLOR = '#8993a4';

/** The colour a size or priority lozenge is tinted with: its own, when it is a valid hex colour. */
export function taskLozengeColorOf(item: { color?: string } | null | undefined): string {
	const color = item?.color?.trim();
	if (color && HEX_COLOR.test(color)) {
		return color.startsWith('#') ? color : `#${color}`;
	}
	return NEUTRAL_COLOR;
}

/** A size or priority as its lozenge names it: `x-large` reads "x large" (the lozenge sets it in capitals). */
export function taskLozengeLabelOf(item: { name?: string } | null | undefined): string {
	return (item?.name ?? '').replace(/-/g, ' ');
}

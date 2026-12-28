/** The list with the entry at `from` moved one place up or down; the same list where there is no such place. */
export function moved<T>(list: readonly T[], from: number, step: -1 | 1): T[] {
	const to = from + step;
	const next = [...list];
	if (from < 0 || from >= list.length || to < 0 || to >= list.length) return next;
	[next[from], next[to]] = [next[to], next[from]];
	return next;
}

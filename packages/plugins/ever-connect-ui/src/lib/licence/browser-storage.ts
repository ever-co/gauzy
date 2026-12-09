import type { KeyValueStore } from './licence.logic';

/**
 * This browser's `localStorage`, or `null` where there is none or it may not be used (a private window,
 * a blocked site setting): the suggestions then remember nothing and still work.
 */
export function browserStorage(): KeyValueStore | null {
	try {
		return typeof window === 'undefined' ? null : (window.localStorage ?? null);
	} catch {
		return null;
	}
}

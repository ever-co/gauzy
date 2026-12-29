import { ID } from '@gauzy/contracts';
import { isPassedThrough } from '../../core/interceptors/transform.interceptor';

/** The relation of an employee, a team and a task that holds their daily plans. */
export const DAILY_PLANS = 'dailyPlans';

/** A record read with its daily plans. */
export interface IDailyPlansHolder {
	[DAILY_PLANS]: Array<{ id?: ID }>;
}

/** Whether the names on the way to a relation end at daily plans, or go on from them. */
export function leadsToDailyPlans(path: readonly string[]): boolean {
	return path.some((name) => name.toLowerCase() === DAILY_PLANS.toLowerCase());
}

/**
 * Every record of an answer that was read with its daily plans, however deep it is.
 *
 * @param answer - The answer of a route.
 */
export function holdersOfDailyPlans(answer: unknown): IDailyPlansHolder[] {
	const holders: IDailyPlansHolder[] = [];
	const seen = new Set<unknown>();
	const waiting = [answer];
	while (waiting.length > 0) {
		const value = waiting.pop();
		// A number, a file or a stream holds no record
		if (value === undefined || isPassedThrough(value) || seen.has(value)) {
			continue;
		}
		seen.add(value);
		if (holdsDailyPlans(value)) {
			holders.push(value);
		}
		for (const child of Object.values(value)) {
			waiting.push(child);
		}
	}
	return holders;
}

function holdsDailyPlans(value: unknown): value is IDailyPlansHolder {
	return Array.isArray((value as Partial<IDailyPlansHolder>)[DAILY_PLANS]);
}

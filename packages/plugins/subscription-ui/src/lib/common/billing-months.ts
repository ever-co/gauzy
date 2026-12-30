import { CycleStatus, ISubscriptionCycle } from '../models/subscription.model';

/** How far the heat map looks back. */
export const HEAT_MAP_MONTHS = 36;

const MONTHS_OF_A_YEAR = 12;

/** Of several bills in one month the map shows the one that asks for the most attention. */
const BY_ATTENTION: readonly CycleStatus[] = ['FAILED', 'PENDING', 'INVOICED', 'REFUNDED', 'WAIVED', 'PAID'];

/** One month of the heat map: the billing periods that began in it, and the outcome it is drawn with. */
export interface IBillingMonth {
	/** `2026-03`. */
	key: string;
	year: number;
	/** 0 for January. */
	month: number;
	cycles: ISubscriptionCycle[];
	/** Nothing for a month without a bill. */
	outcome: CycleStatus | null;
}

/** A year of the heat map: twelve places, empty for the months the map does not reach. */
export interface IBillingYear {
	year: number;
	months: (IBillingMonth | null)[];
}

export function monthKey(instant: string | Date): string {
	const date = new Date(instant);
	return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

/**
 * The outcomes of the last 36 months, this one included, a row a year with the newest first, as the billing history
 * lists them. A period belongs to the month it begins in, in the time zone its dates are shown in.
 */
export function billingYears(cycles: readonly ISubscriptionCycle[], now: Date): IBillingYear[] {
	const byMonth = new Map<string, ISubscriptionCycle[]>();
	for (const cycle of cycles) {
		const key = monthKey(cycle.periodStart);
		byMonth.set(key, [...(byMonth.get(key) ?? []), cycle]);
	}
	const years = new Map<number, IBillingYear>();
	for (let back = 0; back < HEAT_MAP_MONTHS; back++) {
		const date = new Date(now.getFullYear(), now.getMonth() - back, 1);
		const [year, month, key] = [date.getFullYear(), date.getMonth(), monthKey(date)];
		const inMonth = byMonth.get(key) ?? [];
		const inYear = years.get(year) ?? { year, months: new Array(MONTHS_OF_A_YEAR).fill(null) };
		inYear.months[month] = {
			key,
			year,
			month,
			cycles: inMonth,
			outcome: BY_ATTENTION.find((status) => inMonth.some((cycle) => cycle.status === status)) ?? null
		};
		years.set(year, inYear);
	}
	return [...years.values()];
}

import { EntitlementPeriodEnum, ITimeOffPeriodCharge } from '@gauzy/contracts';
import { CalendarDay } from '@gauzy/core';
import { addDays, dayOfYear, isCalendarDay } from './calendar-days';

/** The entitlement year of a policy, and the dates of the organization and the employee it follows. */
export interface IEntitlementYear {
	period: EntitlementPeriodEnum;
	/** The first day of a fiscal year of the organization, of any year. */
	fiscalYearStart?: CalendarDay | null;
	/** The day the employee started work. */
	employmentStart?: CalendarDay | null;
}

/** A period of an entitlement, both days included, and the year its balance is kept under. */
export type IEntitlementPeriod = Omit<ITimeOffPeriodCharge, 'amount'>;

/** The day whose month and day begin each period; 1 January where the date the policy follows is not known. */
function anchorOf({ period, fiscalYearStart, employmentStart }: IEntitlementYear): CalendarDay {
	const followed = {
		[EntitlementPeriodEnum.CALENDAR_YEAR]: null,
		[EntitlementPeriodEnum.FISCAL_YEAR]: fiscalYearStart,
		[EntitlementPeriodEnum.ANNIVERSARY_YEAR]: employmentStart
	}[period];
	return followed && isCalendarDay(followed) ? followed : '2000-01-01';
}

/**
 * The entitlement period a day falls in.
 *
 * A year that begins on 29 February begins on the 28th in common years.
 *
 * @param day The day.
 * @param entitlementYear The entitlement year of the policy for this employee.
 * @returns The period, kept under the year it starts in.
 */
export function entitlementPeriodOf(day: CalendarDay, entitlementYear: IEntitlementYear): IEntitlementPeriod {
	const anchor = anchorOf(entitlementYear);
	const startIn = (year: number) => dayOfYear(year, Number(anchor.slice(5, 7)), Number(anchor.slice(8, 10)));
	const yearOfDay = Number(day.slice(0, 4));
	const year = startIn(yearOfDay) <= day ? yearOfDay : yearOfDay - 1;
	return { periodStart: startIn(year), periodEnd: addDays(startIn(year + 1), -1), year };
}

/** A quantity without the noise of adding fractions, with two decimals at most. */
export function roundedQuantity(value: number): number {
	return Math.round(value * 100) / 100;
}

/**
 * What each entitlement period is charged with: a request that runs across the end of a period takes each day from the
 * period it falls in.
 *
 * @param days The days with what each takes, earliest first.
 * @param entitlementYear The entitlement year of the policy for this employee.
 * @returns One charge per period a day takes something from, earliest first.
 */
export function splitByPeriod(
	days: ReadonlyArray<{ date: CalendarDay; amount: number }>,
	entitlementYear: IEntitlementYear
): ITimeOffPeriodCharge[] {
	const charges: ITimeOffPeriodCharge[] = [];
	for (const { date, amount } of days) {
		if (amount > 0) {
			const current = charges[charges.length - 1];
			if (current && date <= current.periodEnd) {
				current.amount = roundedQuantity(current.amount + amount);
			} else {
				charges.push({ ...entitlementPeriodOf(date, entitlementYear), amount });
			}
		}
	}
	return charges;
}

import moment from 'moment';
import { IEmployee } from '@gauzy/contracts';

/**
 * The name a report shows for an employee, or an empty text when the row has none.
 *
 * @param employee - The employee, as the report loads it.
 */
export function reportEmployeeName(employee: IEmployee | null | undefined): string {
	const user = employee?.user;
	return employee?.fullName || user?.name || [user?.firstName, user?.lastName].filter(Boolean).join(' ') || '';
}

/**
 * The day a report grid shows for the day of a group, as `YYYY-MM-DD`.
 *
 * The grid reads the day as an instant, midnight UTC, and shows it in the time zone of the browser (`dateFormat`
 * pipe): west of UTC that is the day before the one the API answers. The file has to name the day on screen.
 *
 * @param date - The day of the group, as the report loads it.
 * @returns The day the grid shows, or an empty text when it shows none.
 */
export function reportGridDay(date: string | null | undefined): string {
	if (!date) {
		return '';
	}
	const day = moment(new Date(date));
	// Always in Latin digits, whatever language the application formats dates in
	return day.isValid() ? day.locale('en').format('YYYY-MM-DD') : '';
}

/**
 * An amount as a plain number a spreadsheet can total: no currency symbol and no thousands separators.
 *
 * @param amount - The amount, as the report loads it (some databases answer a decimal column as text).
 * @returns The number, or `null` (an empty cell, not a zero) when there is no amount.
 */
export function reportAmount(amount: number | string | null | undefined): number | null {
	if (amount === null || amount === undefined || amount === '') {
		return null;
	}
	const value = Number(amount);
	return Number.isFinite(value) ? value : null;
}

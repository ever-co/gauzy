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

import {
	IPayrollItem,
	PayrollItemCategoryEnum,
	PayrollItemTypeEnum,
	PayrollRunStatusEnum,
	PermissionsEnum
} from '@gauzy/contracts';
import { dayOfDateOnly } from '@gauzy/ui-core/common';
import { EARNING_TYPES, PayrollLineRow } from './payroll-ui.types';

/*
|--------------------------------------------------------------------------
| Numbers
|--------------------------------------------------------------------------
*/

/** `1,200`: twelve hundred to one reader, one and a fifth to another. */
const COMMA_OF_THOUSANDS = /^[1-9]\d{0,2},\d{3}$/;
/** What the columns of the register hold: twelve digits before the point. */
const LARGEST = 999_999_999_999;

/** The digits after the point the API keeps. */
export const AMOUNT_DIGITS = 2;
export const QUANTITY_DIGITS = 4;

/**
 * Reads an amount a person typed. A comma is accepted as the decimal separator, except where it may as well separate
 * thousands: an amount is never guessed. A sign, an exponent or more digits than the API keeps is not accepted, nor a
 * quantity so large that a number cannot hold all its digits: what is sent is what was typed.
 *
 * @param value The text of the field.
 * @param digits The digits kept after the point.
 * @returns The number, or null when the text is not one.
 */
export function parseAmount(value: string | null | undefined, digits: number = AMOUNT_DIGITS): number | null {
	const typed = (value ?? '').trim();
	const match = COMMA_OF_THOUSANDS.test(typed) ? null : /^(\d*)(?:[.,](\d*))?$/.exec(typed);
	const fraction = (match?.[2] ?? '').replace(/0+$/, '');
	if (!match || !(match[1] || match[2]) || fraction.length > digits) {
		return null;
	}
	const amount = Number(`${match[1] || '0'}.${fraction || '0'}`);
	const isExact = amount <= LARGEST && wholeUnits(amount, digits) === BigInt(match[1] + fraction.padEnd(digits, '0'));
	return isExact ? amount : null;
}

/** An amount of the API as a field shows it. */
export function typedAmount(value: number | null | undefined): string {
	return value === null || value === undefined ? '' : String(value);
}

/** Quantity times unit price, to the cent. Counted in whole units, so no cent is lost to binary fractions. */
export function amountOf(quantity: number, unitPrice: number): number {
	const units = wholeUnits(quantity, QUANTITY_DIGITS);
	const cents = wholeUnits(unitPrice, AMOUNT_DIGITS);
	const scale = BigInt(10 ** QUANTITY_DIGITS);
	return Number((units * cents + scale / BigInt(2)) / scale) / 10 ** AMOUNT_DIGITS;
}

/** A number in units of its last digit, read from its text: multiplied, a large one could lose that digit. */
function wholeUnits(value: number, digits: number): bigint {
	return BigInt(value.toFixed(digits).replace('.', ''));
}

/*
|--------------------------------------------------------------------------
| Days
|--------------------------------------------------------------------------
*/

function dayText(year: number, month: number, day: number): string {
	const digits = (part: number, length: number) => String(part).padStart(length, '0');
	return `${digits(year, 4)}-${digits(month + 1, 2)}-${digits(day, 2)}`;
}

/** The day a run names, as a date field holds it (`YYYY-MM-DD`). */
export function dayField(value: Date | string | null | undefined): string {
	const day = dayOfDateOnly(value);
	return day ? dayText(...day) : '';
}

/** The first and the last day of the month `today` is in, for a new run. */
export function monthOf(today: Date): { first: string; last: string } {
	const year = today.getFullYear();
	const month = today.getMonth();
	return { first: dayText(year, month, 1), last: dayText(year, month, new Date(year, month + 1, 0).getDate()) };
}

/*
|--------------------------------------------------------------------------
| What may be done with a run
|--------------------------------------------------------------------------
*/

/** Whether the signed-in user holds a permission. */
export type HasPermission = (permission: PermissionsEnum) => boolean;

/** The steps that move a run on, each with a route of its own. */
export type PayrollRunStep = 'submit' | 'approve' | 'process' | 'cancel';

export type PayrollRunActions = Record<PayrollRunStep | 'edit', boolean>;

/**
 * What the user may do with a run in its status: the API's own rules, and the permission each route asks for. The API
 * also takes new details for a run that waits for approval or was approved; this screen does not offer that, so what
 * was approved is what is paid.
 *
 * @param status The status of the run.
 * @param can Whether the user holds a permission.
 */
export function runActions(status: PayrollRunStatusEnum, can: HasPermission): PayrollRunActions {
	const isDraft = status === PayrollRunStatusEnum.DRAFT;
	const isApproved = status === PayrollRunStatusEnum.APPROVED || status === PayrollRunStatusEnum.PROCESSING;
	const hasEnded = status === PayrollRunStatusEnum.PAID || status === PayrollRunStatusEnum.CANCELLED;
	const canEdit = can(PermissionsEnum.ORG_PAYROLL_EDIT);
	const canApprove = can(PermissionsEnum.ORG_PAYROLL_APPROVE);
	return {
		edit: isDraft && canEdit,
		submit: isDraft && canEdit,
		approve: status === PayrollRunStatusEnum.PENDING_APPROVAL && canApprove,
		process: isApproved && canApprove,
		cancel: !hasEnded && canEdit
	};
}

/** The color role of a status: what waits for somebody, what is on its way, what is done, what was dropped. */
export function statusTone(status: PayrollRunStatusEnum): 'neutral' | 'info' | 'warning' | 'success' | 'muted' {
	switch (status) {
		case PayrollRunStatusEnum.PENDING_APPROVAL:
			return 'warning';
		case PayrollRunStatusEnum.APPROVED:
		case PayrollRunStatusEnum.PROCESSING:
			return 'info';
		case PayrollRunStatusEnum.PAID:
			return 'success';
		case PayrollRunStatusEnum.CANCELLED:
			return 'muted';
		default:
			return 'neutral';
	}
}

/*
|--------------------------------------------------------------------------
| Lines
|--------------------------------------------------------------------------
*/

/** Whether a line of this kind adds to pay or takes from it, until the user says otherwise. */
export function categoryOf(type: PayrollItemTypeEnum): PayrollItemCategoryEnum {
	return EARNING_TYPES.includes(type) ? PayrollItemCategoryEnum.EARNING : PayrollItemCategoryEnum.DEDUCTION;
}

/** What a line does to the pay of its employee: a deduction counts below zero. */
export function signedAmount(line: Pick<IPayrollItem, 'amount' | 'category'>): number {
	return line.category === PayrollItemCategoryEnum.DEDUCTION && line.amount ? -line.amount : line.amount;
}

/** Rows by the name of their person, those without a name last. Rows of one name keep the order they had. */
export function inNameOrder<Row extends { name: string | null }>(rows: Row[]): Row[] {
	return [...rows].sort(
		(a, b) => Number(a.name === null) - Number(b.name === null) || (a.name ?? '').localeCompare(b.name ?? '')
	);
}

/**
 * The lines in the order a payslip has them: person after person, what is earned before what is deducted, then as they
 * were written. The API answers them in no order of its own.
 */
export function linesInOrder(lines: IPayrollItem[], names: ReadonlyMap<string, string>): PayrollLineRow[] {
	const isDeduction = (line: IPayrollItem) => Number(line.category === PayrollItemCategoryEnum.DEDUCTION);
	const writtenAt = (line: IPayrollItem) => new Date(line.createdAt ?? 0).getTime();
	const inOrder = [...lines].sort(
		(a, b) =>
			// Two people may share a name, and a name may be missing: the lines of one person stay together.
			(a.employeeId ?? '').localeCompare(b.employeeId ?? '') ||
			isDeduction(a) - isDeduction(b) ||
			writtenAt(a) - writtenAt(b)
	);
	return inNameOrder(inOrder.map((line) => ({ line, name: names.get(line.employeeId ?? '') ?? null })));
}

/*
|--------------------------------------------------------------------------
| What the API answered
|--------------------------------------------------------------------------
*/

/** What a page shows instead of its content. */
export type PayrollView = 'loading' | 'ready' | 'notFound' | 'forbidden' | 'error';

export function viewOfLoadError(error: unknown): PayrollView {
	const status = (error as { status?: number } | null)?.status;
	return status === 404 ? 'notFound' : status === 403 ? 'forbidden' : 'error';
}

export interface PayrollError {
	/** The translation key of the explanation. */
	key: string;
	/** What the API said, shown under the explanation. */
	detail: string;
}

/** Explains a refused request in the user's language, with what the API said about it. */
export function payrollError(error: unknown): PayrollError {
	const response = error as { status?: number; error?: { message?: unknown } | string } | null;
	const body = response?.error;
	const stated = typeof body === 'string' ? body : body?.message;
	const detail = (Array.isArray(stated) ? stated : [stated])
		.filter((message): message is string => typeof message === 'string' && message.length > 0)
		.join('; ');
	return { key: response?.status === 403 ? 'PAYROLL.ERRORS.FORBIDDEN' : 'PAYROLL.ERRORS.ACTION', detail };
}

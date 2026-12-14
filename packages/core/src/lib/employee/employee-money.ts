import { IPagination, PermissionsEnum } from '@gauzy/contracts';
import { RequestContext } from '../core/context';
import { isSameId } from './own-rates';
import { callerEmployeeId, withoutCriteriaKeys } from './pay-rate';

/**
 * The employee columns that state money: the billing rates and the averages computed from the employee's incomes,
 * expenses and bonuses. The employee reads answer them for the caller's own record, and for every record to a caller
 * who sees every employee's money (see {@link readsEveryEmployeeMoney}). The pay rate has its own route and rule
 * (`pay-rate.ts`).
 */
export const EMPLOYEE_MONEY_KEYS: ReadonlyArray<string> = [
	'billRateValue',
	'billRateCurrency',
	'minimumBillingRate',
	'averageIncome',
	'averageExpenses',
	'averageBonus'
];

/**
 * Whether the caller sees the money fields of every employee: an editor of employees, who sets their rates and reads
 * their pay rates (ORG_EMPLOYEES_EDIT), or a caller who may act for any employee (CHANGE_SELECTED_EMPLOYEE), who
 * already reads any employee's income, expense and bonus figures and time with its rates. SUPER_ADMIN and ADMIN hold
 * both by default. Picking an employee (SELECT_EMPLOYEE) or viewing the employee list (ORG_EMPLOYEES_VIEW) is not
 * enough.
 */
export function readsEveryEmployeeMoney(): boolean {
	return RequestContext.hasAnyPermission([
		PermissionsEnum.ORG_EMPLOYEES_EDIT,
		PermissionsEnum.CHANGE_SELECTED_EMPLOYEE
	]);
}

/**
 * The employee as the caller may see it: without its money fields unless it is the caller's own record or the caller
 * sees every employee's money. The fields are left out rather than emptied, so a client tells an amount it was not
 * given from an empty one. A record read without its id (a `select` that leaves it out) is not the caller's own.
 *
 * A record that loses fields is answered as a copy of the same class (an entity keeps its serialization); the record
 * read is left as it is.
 */
export function withoutOthersMoney<T>(employee: T): T {
	if (!employee || typeof employee !== 'object' || readsEveryEmployeeMoney()) {
		return employee;
	}
	const record = employee as Record<string, unknown>;
	const id = typeof record.id === 'string' ? record.id : null;
	if (isSameId(callerEmployeeId(), id)) {
		return employee;
	}
	const copy = Object.assign(Object.create(Object.getPrototypeOf(employee)), employee) as Record<string, unknown>;
	for (const key of EMPLOYEE_MONEY_KEYS) {
		delete copy[key];
	}
	return copy as T;
}

/** The page of employees, each as the caller may see it (see {@link withoutOthersMoney}). */
export function withoutOthersMoneyIn<T>(page: IPagination<T>): IPagination<T> {
	if (!Array.isArray(page?.items)) {
		return page;
	}
	return { ...page, items: page.items.map((employee) => withoutOthersMoney(employee)) };
}

interface EmployeeListCriteria {
	where?: unknown;
	order?: unknown;
}

/**
 * The criteria of an employee list without any money key in its filter or sort, for a caller who does not see every
 * employee's money: which employees come back, or in which order, would otherwise tell what the rows leave out.
 */
export function withoutMoneyCriteria<T extends EmployeeListCriteria>(options: T): T {
	if (readsEveryEmployeeMoney()) {
		return options;
	}
	const cleaned = { ...options };
	if (options.where !== undefined) {
		cleaned.where = withoutCriteriaKeys(options.where, EMPLOYEE_MONEY_KEYS) as T['where'];
	}
	if (options.order !== undefined) {
		cleaned.order = withoutCriteriaKeys(options.order, EMPLOYEE_MONEY_KEYS) as T['order'];
	}
	return cleaned;
}

/** The criteria of an employee count without any money key, for a caller who does not see every employee's money. */
export function withoutMoneyKeys<T>(criteria: T): T {
	if (readsEveryEmployeeMoney()) {
		return criteria;
	}
	return withoutCriteriaKeys(criteria, EMPLOYEE_MONEY_KEYS) as T;
}

import { ID, IPagination } from '@gauzy/contracts';
import { ConnectionFilter, ConnectionSortKey } from '../api/graphql-connection';
import { RequestContext } from '../core/context';
import {
	EMPLOYEE_MONEY_COLUMNS,
	EMPLOYEE_MONEY_READER_PERMISSIONS
} from '../core/util/caller-restricted-columns.config';
import { Model } from '../core/entities/base.entity';
import { Employee } from './employee.entity';
import { isSameId } from './own-rates';
import { callerEmployeeId, withoutCriteriaKeys } from './pay-rate';

/**
 * The employee columns that state money: the billing rates and the averages computed from the employee's incomes,
 * expenses and bonuses. Every route answers them for the caller's own record, and for every record to a caller who
 * sees every employee's money (see {@link readsEveryEmployeeMoney}); a caller's filter, sort or select names them on
 * the same terms (`caller-restricted-columns.config.ts`, where the list is kept). The pay rate has its own route and
 * rule (`pay-rate.ts`).
 */
export const EMPLOYEE_MONEY_KEYS: ReadonlyArray<string> = EMPLOYEE_MONEY_COLUMNS.Employee;

/**
 * Columns that only the employee entity declares, so a plain serialized object (a MikroORM read) that carries one is
 * an employee. A time log or a project membership carries a billing rate of its own, and none of these.
 */
const EMPLOYEE_ONLY_KEYS: ReadonlyArray<string> = [
	'averageIncome',
	'averageExpenses',
	'averageBonus',
	'totalWorkHours',
	'anonymousBonus',
	'employeeLevel',
	'isJobSearchActive',
	'show_anonymous_bonus',
	'show_average_bonus',
	'show_average_expenses',
	'show_average_income',
	'show_billrate',
	'show_payperiod',
	'show_start_work_on'
];

/**
 * Whether the caller sees the money fields of every employee: an editor of employees, who sets their rates and reads
 * their pay rates (ORG_EMPLOYEES_EDIT), or a caller who may act for any employee (CHANGE_SELECTED_EMPLOYEE), who
 * already reads any employee's income, expense and bonus figures and time with its rates. SUPER_ADMIN and ADMIN hold
 * both by default. Picking an employee (SELECT_EMPLOYEE) or viewing the employee list (ORG_EMPLOYEES_VIEW) is not
 * enough.
 */
export function readsEveryEmployeeMoney(): boolean {
	return RequestContext.hasAnyPermission([...EMPLOYEE_MONEY_READER_PERMISSIONS]);
}

/**
 * Whether the caller may read the money fields of an employee: their own employee's, or any employee's to a caller who
 * sees every employee's money (see {@link readsEveryEmployeeMoney}).
 */
export function mayReadMoneyOf(employeeId: ID | null | undefined): boolean {
	return readsEveryEmployeeMoney() || isSameId(callerEmployeeId(), employeeId);
}

/** Whether the caller may read the money fields of a time log's employee (see {@link mayReadMoneyOf}). */
export function mayReadMoneyOfLogEmployee(log: { employeeId?: ID | null; employee?: { id?: ID } | null }): boolean {
	return mayReadMoneyOf(log.employeeId ?? log.employee?.id);
}

/** A list, a plain object (a MikroORM read) or an entity (a TypeORM read): the nodes a response is built of. */
function isResponseNode(value: unknown): value is object {
	if (value === null || typeof value !== 'object') {
		return false;
	}
	if (Array.isArray(value) || value instanceof Model) {
		return true;
	}
	const prototype = Object.getPrototypeOf(value);
	return prototype === Object.prototype || prototype === null;
}

function isEmployeeNode(node: object): boolean {
	return node instanceof Employee || EMPLOYEE_ONLY_KEYS.some((key) => key in node);
}

/** Whether the node is an employee other than the caller's own that carries a money field. */
function carriesMoneyOfOther(node: object, ownEmployeeId: ID | null): boolean {
	if (Array.isArray(node) || !isEmployeeNode(node)) {
		return false;
	}
	const record = node as Record<string, unknown>;
	const id = typeof record.id === 'string' ? record.id : null;
	if (isSameId(ownEmployeeId, id)) {
		return false;
	}
	return EMPLOYEE_MONEY_KEYS.some((key) => Object.hasOwn(record, key) && record[key] !== undefined);
}

/**
 * Whether the response holds, at any depth, an employee other than the caller's own with a money field in it. Walked
 * without recursion and without copying, so an answer that holds none is answered as it is.
 */
function holdsMoneyOfOthers(response: unknown, ownEmployeeId: ID | null): boolean {
	const seen = new Set<object>();
	const pending: unknown[] = [response];
	while (pending.length > 0) {
		const node = pending.pop();
		if (!isResponseNode(node) || seen.has(node)) {
			continue;
		}
		seen.add(node);
		if (carriesMoneyOfOther(node, ownEmployeeId)) {
			return true;
		}
		const children = Array.isArray(node) ? node : Object.values(node);
		for (const child of children) {
			pending.push(child);
		}
	}
	return false;
}

interface MoneyWalk {
	/** The caller's own employee, whose money fields stay. */
	readonly ownEmployeeId: string | null;
	/** The copy made of each node already reached: a node reached twice is answered once, and a cycle ends. */
	readonly copies: Map<object, unknown>;
}

/**
 * A copy of the node with the money fields of every employee in it left out, but the caller's own. `isEmployee`
 * states that the node (or each item of a list) is an employee whatever it carries: a root record of an employee read.
 */
function withoutMoneyOfOthers(node: unknown, isEmployee: boolean, walk: MoneyWalk): unknown {
	if (!isResponseNode(node)) {
		return node;
	}
	if (walk.copies.has(node)) {
		return walk.copies.get(node);
	}
	if (Array.isArray(node)) {
		const items: unknown[] = [];
		walk.copies.set(node, items);
		for (const item of node) {
			items.push(withoutMoneyOfOthers(item, isEmployee, walk));
		}
		return items;
	}
	// The copy keeps the node's class, so an entity is serialized as before
	const copy = Object.create(Object.getPrototypeOf(node)) as Record<string, unknown>;
	walk.copies.set(node, copy);
	const record = node as Record<string, unknown>;
	const id = typeof record.id === 'string' ? record.id : null;
	const leavesMoneyOut = (isEmployee || isEmployeeNode(record)) && !isSameId(walk.ownEmployeeId, id);
	for (const key of Object.keys(record)) {
		if (leavesMoneyOut && EMPLOYEE_MONEY_KEYS.includes(key)) {
			continue;
		}
		Object.defineProperty(copy, key, {
			value: withoutMoneyOfOthers(record[key], false, walk),
			writable: true,
			enumerable: true,
			configurable: true
		});
	}
	return copy;
}

function startWalk(): MoneyWalk {
	return { ownEmployeeId: callerEmployeeId(), copies: new Map() };
}

/**
 * The employee as the caller may see it: the money fields of the employee, and of every employee in its relations,
 * are left out unless the employee is the caller's own or the caller sees every employee's money. The fields are left
 * out rather than emptied, so a client tells an amount it was not given from an empty one. A record read without its
 * id is not the caller's own. Everything else, a time log's or a project membership's own rate included, is kept.
 *
 * The answer is a copy (each entity keeps its class); the record read is left as it is.
 */
export function withoutOthersMoney<T>(employee: T): T {
	if (!employee || typeof employee !== 'object' || readsEveryEmployeeMoney()) {
		return employee;
	}
	return withoutMoneyOfOthers(employee, true, startWalk()) as T;
}

/**
 * Any route's answer as the caller may see it: every employee in it, whatever record it is reached through (a time
 * log's employee, a team's members, a report line), loses its money fields unless it is the caller's own; nothing else
 * changes, a time log's or a project membership's own rate included. An employee is told apart by its class, or, in
 * a plain object, by the columns only an employee has (see {@link isEmployeeNode}).
 *
 * The caller's access is not read here: the caller is one who does not see every employee's money (see
 * {@link readsEveryEmployeeMoney}), whose own employee is `ownEmployeeId`. An answer that holds no other employee's
 * money is answered as it is; any other is a copy (each entity keeps its class) and the records read are left as
 * they are.
 */
export function withoutMoneyOfOthersAnywhere<T>(response: T, ownEmployeeId: ID | null): T {
	if (!holdsMoneyOfOthers(response, ownEmployeeId)) {
		return response;
	}
	return withoutMoneyOfOthers(response, false, { ownEmployeeId, copies: new Map() }) as T;
}

/** The page of employees, each as the caller may see it (see {@link withoutOthersMoney}). */
export function withoutOthersMoneyIn<T>(page: IPagination<T>): IPagination<T> {
	if (!Array.isArray(page?.items) || readsEveryEmployeeMoney()) {
		return page;
	}
	return { ...page, items: withoutMoneyOfOthers(page.items, true, startWalk()) as T[] };
}

interface EmployeeListCriteria {
	select?: unknown;
	where?: unknown;
	order?: unknown;
}

/** Whether a `select` names any column, as an object of columns or a list of column names. */
function selectsColumns(select: unknown): boolean {
	if (Array.isArray(select)) {
		return select.length > 0;
	}
	return typeof select === 'object' && select !== null && Object.keys(select).length > 0;
}

/** Whether a select names a related record's money field by its path (`teams.employee.averageIncome`). */
function isRelatedMoneyPath(name: unknown): boolean {
	if (typeof name !== 'string' || !name.includes('.')) {
		return false;
	}
	return EMPLOYEE_MONEY_KEYS.some((key) => name.endsWith(`.${key}`));
}

/**
 * The select without a money field of a related record. A related record read with only some of its columns may not
 * carry what tells an employee apart (see {@link isEmployeeNode}); the employee's own columns stay selectable.
 */
function withoutRelatedMoney(select: unknown): unknown {
	if (Array.isArray(select)) {
		return select.filter((name) => !isRelatedMoneyPath(name));
	}
	const kept: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(select as Record<string, unknown>)) {
		if (isRelatedMoneyPath(key)) {
			continue;
		}
		if (typeof value !== 'object' || value === null) {
			kept[key] = value;
			continue;
		}
		const related = withoutCriteriaKeys(value, EMPLOYEE_MONEY_KEYS) as object;
		const emptied = Object.keys(related).length === 0 && Object.keys(value).length > 0;
		if (!emptied) {
			kept[key] = related;
		}
	}
	return kept;
}

/** The select with the employee's id in it, so the caller's own record is still told apart from the others. */
function withId(select: unknown): unknown {
	if (Array.isArray(select)) {
		return select.includes('id') ? select : [...select, 'id'];
	}
	return { ...(select as Record<string, unknown>), id: true };
}

/**
 * The criteria of an employee list as a caller who does not see every employee's money may state them: no money key
 * in the filter or the sort, at any depth, since which employees come back, or in which order, would tell what the
 * rows leave out; a select that names columns also reads the id, which tells the caller's own record apart; and a
 * select does not name a related record's money field.
 */
export function withoutMoneyCriteria<T extends EmployeeListCriteria>(options: T): T {
	if (readsEveryEmployeeMoney()) {
		return options;
	}
	const cleaned = { ...options };
	if (selectsColumns(options.select)) {
		cleaned.select = withId(withoutRelatedMoney(options.select)) as T['select'];
	}
	if (options.where !== undefined) {
		cleaned.where = withoutCriteriaKeys(options.where, EMPLOYEE_MONEY_KEYS) as T['where'];
	}
	if (options.order !== undefined) {
		cleaned.order = withoutCriteriaKeys(options.order, EMPLOYEE_MONEY_KEYS) as T['order'];
	}
	return cleaned;
}

/**
 * The criteria of an employee count without any money key at any depth, for a caller who does not see every
 * employee's money.
 */
export function withoutMoneyKeys<T>(criteria: T): T {
	if (readsEveryEmployeeMoney()) {
		return criteria;
	}
	return withoutCriteriaKeys(criteria, EMPLOYEE_MONEY_KEYS) as T;
}

/** The fields a GraphQL employee connection declares it filters and sorts by. */
interface ConnectionFields {
	readonly filterable: Readonly<Record<string, unknown>>;
	readonly sortable: readonly string[];
}

/**
 * The filter and the sort of a GraphQL employee connection as a caller who does not see every employee's money may
 * state them: without the money fields the connection declares, as on the REST routes, at any depth of the filter. The
 * connection evaluates them over the rows as the caller sees them, where another employee's money fields are absent.
 * A field the connection does not declare is left in place, and refused by the connection as before.
 */
export function withoutMoneyConnectionCriteria(
	filter: ConnectionFilter | undefined,
	sort: ConnectionSortKey[] | undefined,
	fields: ConnectionFields
): { filter: ConnectionFilter | undefined; sort: ConnectionSortKey[] | undefined } {
	if (readsEveryEmployeeMoney()) {
		return { filter, sort };
	}
	const filterableMoney = EMPLOYEE_MONEY_KEYS.filter((key) => key in fields.filterable);
	const sortableMoney = EMPLOYEE_MONEY_KEYS.filter((key) => fields.sortable.includes(key));
	const keptFilter = filter ? (withoutCriteriaKeys(filter, filterableMoney) as ConnectionFilter) : filter;
	// A sort left with no key falls back to the connection's default order
	const keptSort = Array.isArray(sort) ? sort.filter((key) => !sortableMoney.includes(key?.field)) : sort;
	return { filter: keptFilter, sort: keptSort };
}

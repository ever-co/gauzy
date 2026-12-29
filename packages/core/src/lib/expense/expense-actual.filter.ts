import { And, Equal, FindOperator, IsNull, Or } from 'typeorm';
import { ExpenseApprovalStateEnum } from '@gauzy/contracts';
import { MultiORM, MultiORMEnum } from '../core/utils';

/**
 * Which expense rows are spending.
 *
 * An expense recorded directly states no approval state and counts at once, as every row stored before claims
 * existed does. A line of an expense claim is stored in the same table from the moment it is drafted, and counts only
 * once it is `APPROVED`: a draft, submitted, rejected or cancelled line is in no list, count, total or chart.
 *
 * Every expense read of `ExpenseService` applies this. The tenant export and import do not: they copy the whole table.
 *
 * @param ormType The ORM the condition is for.
 * @returns TypeORM: find conditions, for find options and for a query builder's object `where`. MikroORM: a filter.
 */
export function actualExpenseCondition(ormType: MultiORM): Record<string, unknown> {
	if (ormType === MultiORMEnum.MikroORM) {
		// TypeORM's `Or` has no MikroORM translation, so the alternatives are two conditions.
		return { $or: [{ approvalState: null }, { approvalState: ExpenseApprovalStateEnum.APPROVED }] };
	}
	return { approvalState: Or(IsNull(), Equal(ExpenseApprovalStateEnum.APPROVED)) };
}

/**
 * A read's `where` narrowed to the expenses that are spending.
 *
 * The condition stands beside the caller's own, never over it: a list of alternatives keeps every alternative, each
 * narrowed, and a caller who filters on `approvalState` gets the rows that satisfy both.
 *
 * What comes back is always conditions, whatever was handed in: the list routes take the filter from the request as it
 * was sent, and a number or a boolean in its place, or among the alternatives, states no condition. Text becomes
 * conditions on columns that do not exist, which the read refuses.
 *
 * @param where The conditions of the read; none, or an empty list, means every row.
 * @param ormType The ORM the read runs on.
 * @returns The narrowed conditions.
 */
export function onlyActualExpenses<W>(where: W, ormType: MultiORM): W {
	if (Array.isArray(where) && where.length > 0) {
		return where.map((alternative) => onlyActualExpenses(alternative, ormType)) as W;
	}

	// Spread, never handed on: a number or a boolean spreads to nothing, text to its characters.
	const conditions = { ...((Array.isArray(where) ? {} : where) as Record<string, unknown>) };
	const actual = actualExpenseCondition(ormType);

	if (ormType === MultiORMEnum.MikroORM) {
		const stated = conditions['$and'];
		conditions['$and'] = [...(stated === undefined ? [] : [stated].flat()), actual];
		return conditions as W;
	}

	const stated = conditions['approvalState'];
	const allowed = actual['approvalState'] as FindOperator<unknown>;
	conditions['approvalState'] = stated === undefined ? allowed : And(asOperator(stated), allowed);
	return conditions as W;
}

/** The operator a stated condition is read as: itself, `IS NULL`, or an equality. */
function asOperator(stated: unknown): FindOperator<unknown> {
	if (stated instanceof FindOperator) {
		return stated;
	}
	return stated === null ? IsNull() : Equal(stated);
}

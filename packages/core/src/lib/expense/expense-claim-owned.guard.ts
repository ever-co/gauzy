import { HttpStatus } from '@nestjs/common';
import { FindOptionsWhere, IsNull, Not } from 'typeorm';
import { ID } from '@gauzy/contracts';
import { ApiErrorCode } from '../core/errors/api-error-codes';
import { ApiException } from '../core/errors/api-exception';
import type { Expense } from './expense.entity';

/**
 * The conditions an expense matches when an expense claim owns it: it names its claim, or states an approval state.
 *
 * Either is enough, and the state is not looked at: an approved line is owned as much as a draft, because the claim
 * and what was posted from it hold the amount that was approved.
 *
 * @param id The expense.
 * @returns The alternatives, for a read of one row.
 */
export function claimOwnedCondition(id: ID): FindOptionsWhere<Expense>[] {
	return [
		{ id, expenseClaimId: Not(IsNull()) },
		{ id, approvalState: Not(IsNull()) }
	];
}

/**
 * The `409 EXPENSE_CLAIM_OWNED` a change of a claim's expense is refused with, whichever surface asked for it.
 */
export class ExpenseClaimOwnedException extends ApiException {
	/**
	 * @param expenseId The expense that was to be changed.
	 */
	constructor(expenseId: ID) {
		super(
			HttpStatus.CONFLICT,
			ApiErrorCode.EXPENSE_CLAIM_OWNED,
			'This expense belongs to an expense claim and can only be changed from its claim.',
			{ expenseId }
		);
	}
}

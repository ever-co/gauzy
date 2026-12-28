import '../../../core/entities/internal';

import { NotFoundException } from '@nestjs/common';
import { ExpenseClaimOwnedException } from '../../expense-claim-owned.guard';
import { ExpenseDeleteCommand } from '../expense.delete.command';
import { ExpenseDeleteHandler } from './expense.delete.handler';

/**
 * `DELETE /expense/:id` and `deleteExpense`. The deletion answers any failure of its own as a 403; the refusal of an
 * expense that belongs to a claim passes as it is, or the caller could not tell a claim's expense from one they may not
 * delete.
 */
describe('ExpenseDeleteHandler', () => {
	const EXPENSE = 'x-1';
	const EMPLOYEE = 'e-1';

	const setup = () => {
		const expenseService = {
			assertNotClaimOwned: jest.fn().mockResolvedValue(undefined),
			delete: jest.fn().mockResolvedValue({ affected: 1, raw: [] }),
			countStatistic: jest.fn().mockReturnValue(125)
		};
		const employeeService = { create: jest.fn() };
		const employeeStatisticsService = {
			getStatisticsByEmployeeId: jest.fn().mockResolvedValue({ expenseStatistics: [] })
		};
		const handler = new ExpenseDeleteHandler(
			expenseService as never,
			employeeService as never,
			employeeStatisticsService as never
		);
		const execute = () => handler.execute(new ExpenseDeleteCommand(EMPLOYEE, EXPENSE));
		return { execute, expenseService, employeeService };
	};

	it('refuses an expense a claim owns with 409 EXPENSE_CLAIM_OWNED, not as a 403, and deletes nothing', async () => {
		const { execute, expenseService, employeeService } = setup();
		expenseService.assertNotClaimOwned.mockRejectedValue(new ExpenseClaimOwnedException(EXPENSE));

		const refusal = await execute().catch((thrown) => thrown);

		expect(refusal.getStatus()).toBe(409);
		expect(refusal.code).toBe('EXPENSE_CLAIM_OWNED');
		expect(refusal.details).toEqual({ expenseId: EXPENSE });
		expect(expenseService.assertNotClaimOwned).toHaveBeenCalledWith(EXPENSE);
		expect(expenseService.delete).not.toHaveBeenCalled();
		expect(employeeService.create).not.toHaveBeenCalled();
	});

	it('deletes a direct expense and refreshes its employee’s average, as before', async () => {
		const { execute, expenseService, employeeService } = setup();

		await expect(execute()).resolves.toEqual({ affected: 1, raw: [] });

		expect(expenseService.delete).toHaveBeenCalledWith({ id: EXPENSE });
		expect(employeeService.create).toHaveBeenCalledWith({ id: EMPLOYEE, averageExpenses: 125 });
	});

	it('still answers a deletion that fails for a direct expense as a 403', async () => {
		const { execute, expenseService } = setup();
		expenseService.delete.mockRejectedValue(new NotFoundException());

		await expect(execute()).rejects.toMatchObject({ status: 403 });
	});

	it('answers a failed look-up of the owner as a 403 too, and deletes nothing', async () => {
		const { execute, expenseService } = setup();
		expenseService.assertNotClaimOwned.mockRejectedValue(new Error('invalid input syntax for type uuid'));

		await expect(execute()).rejects.toMatchObject({ status: 403 });
		expect(expenseService.delete).not.toHaveBeenCalled();
	});
});

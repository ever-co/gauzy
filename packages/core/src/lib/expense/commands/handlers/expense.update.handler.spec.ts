import '../../../core/entities/internal';

import { Logger } from '@nestjs/common';
import { ExpenseClaimOwnedException } from '../../expense-claim-owned.guard';
import { ExpenseUpdateCommand } from '../expense.update.command';
import { ExpenseUpdateHandler } from './expense.update.handler';

/**
 * `PUT /expense/:id` whitelists the body against UpdateExpenseDTO, which has no `employeeId`, so the saved
 * partial carries none. The employee's average must still be refreshed, from the stored expense.
 */
describe('ExpenseUpdateHandler', () => {
	const saved = { id: 'x-1', amount: 250 };

	const setup = (statistics: () => Promise<unknown>) => {
		const expenseService = {
			assertNotClaimOwned: jest.fn().mockResolvedValue(undefined),
			findOneByIdString: jest.fn().mockResolvedValue({ id: 'x-1', employeeId: 'e-1' }),
			create: jest.fn().mockResolvedValue(saved),
			countStatistic: jest.fn().mockReturnValue(125)
		};
		const employeeService = { create: jest.fn() };
		const employeeStatisticsService = { getStatisticsByEmployeeId: jest.fn(statistics) };
		const handler = new ExpenseUpdateHandler(
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			expenseService as any,
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			employeeService as any,
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			employeeStatisticsService as any
		);
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const execute = () => handler.execute(new ExpenseUpdateCommand('x-1', { amount: 250 } as any));
		return { execute, expenseService, employeeService, employeeStatisticsService };
	};

	afterEach(() => jest.restoreAllMocks());

	it("refreshes the stored expense's employee average without an employeeId in the request", async () => {
		const statistics = { expenseStatistics: [] };
		const { execute, employeeService, employeeStatisticsService } = setup(() => Promise.resolve(statistics));

		await expect(execute()).resolves.toBe(saved);

		expect(employeeStatisticsService.getStatisticsByEmployeeId).toHaveBeenCalledWith('e-1');
		expect(employeeService.create).toHaveBeenCalledWith({ id: 'e-1', averageExpenses: 125 });
	});

	it('reports the saved update as successful when the refresh fails', async () => {
		const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
		const { execute, employeeService } = setup(() => Promise.reject(new Error('Employee not found')));

		await expect(execute()).resolves.toBe(saved);

		expect(employeeService.create).not.toHaveBeenCalled();
		expect(warn).toHaveBeenCalledWith(expect.stringContaining('e-1'));
	});

	it('refuses an expense a claim owns with 409 EXPENSE_CLAIM_OWNED, not as a 400, and writes nothing', async () => {
		const { execute, expenseService, employeeService } = setup(() => Promise.resolve({ expenseStatistics: [] }));
		expenseService.assertNotClaimOwned.mockRejectedValue(new ExpenseClaimOwnedException('x-1'));

		const refusal = await execute().catch((thrown) => thrown);

		expect(refusal.getStatus()).toBe(409);
		expect(refusal.code).toBe('EXPENSE_CLAIM_OWNED');
		expect(refusal.details).toEqual({ expenseId: 'x-1' });
		expect(expenseService.assertNotClaimOwned).toHaveBeenCalledWith('x-1');
		expect(expenseService.create).not.toHaveBeenCalled();
		expect(employeeService.create).not.toHaveBeenCalled();
	});

	it('answers a failed look-up of the owner as a 400, like every other failure, and writes nothing', async () => {
		const { execute, expenseService } = setup(() => Promise.resolve({ expenseStatistics: [] }));
		expenseService.assertNotClaimOwned.mockRejectedValue(new Error('invalid input syntax for type uuid'));

		await expect(execute()).rejects.toMatchObject({ status: 400 });
		expect(expenseService.create).not.toHaveBeenCalled();
	});
});

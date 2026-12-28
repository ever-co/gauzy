import { RecurringExpenseDeletionEnum } from '@gauzy/contracts';

/**
 * Deleting one month in the middle of a recurring expense ends the expense the month before and creates a copy
 * that starts the month after. Months are 0-based (December = 11), and the copy's `startMonth` / `startYear` used
 * to be `month + 1` / `year` verbatim, so deleting a December produced `startMonth: 12` in the old year while its
 * `startDate` was already January of the next year.
 *
 * `../../core` is mocked out for the same reason as in `recurring-expense.edit.handler.spec.ts`.
 */
jest.mock('../../core', () => ({
	getLastDayOfMonth: (year: number, month: number) => new Date(year, month + 1, 0).getDate()
}));

import { RecurringExpenseDeleteHandler } from './recurring-expense.delete.handler';

class TestRecurringExpenseDeleteHandler extends RecurringExpenseDeleteHandler<any> {}

describe('RecurringExpenseDeleteHandler — delete one month only', () => {
	// Open-ended expense that started in January 2025
	const storedExpense = {
		id: 'expense-1',
		organizationId: 'org-1',
		categoryName: 'Rent',
		currency: 'EUR',
		value: 1200,
		parentRecurringExpenseId: 'parent-1',
		startDate: new Date(2025, 0, 1),
		endDate: null,
		endMonth: null,
		endYear: null
	};

	let crudService: { findOneByIdString: jest.Mock; update: jest.Mock; create: jest.Mock; delete: jest.Mock };
	let handler: TestRecurringExpenseDeleteHandler;

	beforeEach(() => {
		crudService = {
			findOneByIdString: jest.fn().mockResolvedValue(storedExpense),
			update: jest.fn().mockResolvedValue({}),
			create: jest.fn().mockResolvedValue({}),
			delete: jest.fn()
		};
		handler = new TestRecurringExpenseDeleteHandler(crudService as any);
	});

	const deleteMonth = (year: number, month: number) =>
		handler.executeCommand('expense-1', { deletionType: RecurringExpenseDeletionEnum.CURRENT, year, month });

	it('restarts the expense in January of the next year when a December is deleted', async () => {
		await deleteMonth(2025, 11);

		expect(crudService.create.mock.calls[0][0]).toMatchObject({
			startDay: 1,
			startMonth: 0,
			startYear: 2026,
			startDate: new Date(2026, 0, 1)
		});
	});

	it('restarts the expense the month after the deleted one within the same year', async () => {
		await deleteMonth(2025, 5);

		expect(crudService.create.mock.calls[0][0]).toMatchObject({
			startMonth: 6,
			startYear: 2025,
			startDate: new Date(2025, 6, 1),
			// The stored expense is open-ended, and so is the rest of it
			endDay: null,
			endDate: null
		});
	});

	// The first month was recognised only when the expense started on its first day: otherwise the original was kept
	// with an end date before its start date.
	it('replaces an expense that started mid-month when its first month is deleted', async () => {
		crudService.findOneByIdString.mockResolvedValue({ ...storedExpense, startDate: new Date(2025, 2, 15) });

		await deleteMonth(2025, 2);

		expect(crudService.delete).toHaveBeenCalledWith({ id: 'expense-1' });
		expect(crudService.update).not.toHaveBeenCalled();
		expect(crudService.create.mock.calls[0][0]).toMatchObject({ startDate: new Date(2025, 3, 1) });
	});

	it.each([
		['first', 0],
		['a later', 2]
	])('keeps the expense when the rest of it cannot be created: %s month', async (_, month) => {
		crudService.create.mockRejectedValue(new Error('the database is gone'));

		await expect(deleteMonth(2025, month)).rejects.toThrow('the database is gone');

		expect(crudService.delete).not.toHaveBeenCalled();
		expect(crudService.update).not.toHaveBeenCalled();
	});

	it('only deletes an expense that starts and ends within the deleted month', async () => {
		crudService.findOneByIdString.mockResolvedValue({
			...storedExpense,
			startDate: new Date(2025, 2, 1),
			endDate: new Date(2025, 2, 31)
		});

		await deleteMonth(2025, 2);

		expect(crudService.delete).toHaveBeenCalledWith({ id: 'expense-1' });
		expect(crudService.create).not.toHaveBeenCalled();
	});

	it('ends the original expense the month before the deleted one', async () => {
		await deleteMonth(2025, 11);

		expect(crudService.update).toHaveBeenCalledWith('expense-1', {
			endDay: 30,
			endMonth: 10,
			endYear: 2025,
			endDate: new Date(2025, 10, 30)
		});
	});
});

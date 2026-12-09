import { IExpense } from '@gauzy/contracts';
import { ExpenseMapService } from './expense.map.service';

const row = (overrides: Record<string, unknown>): IExpense =>
	({
		employeeId: 'employee-1',
		projectId: 'project-1',
		valueDate: '2026-11-07',
		duration: '0',
		...overrides
	}) as unknown as IExpense;

/** The percentages of the rows `mapByDate` answers for one day, one employee and one project. */
const percentagesOf = (expenses: IExpense[]): unknown[] => {
	// The runtime shape (a list of rows per project) is wider than the declared report type, so read it through a local type.
	type Day = { employees: { projects: { expanse: { duration_percentage?: unknown }[] }[] }[] };
	const [day] = new ExpenseMapService().mapByDate(expenses) as unknown as Day[];
	return day.employees[0].projects[0].expanse.map((expense) => expense.duration_percentage);
};

describe('ExpenseMapService duration percentage', () => {
	it('shares the day between its expenses', () => {
		const percentages = percentagesOf([row({ duration: '300' }), row({ duration: '100' })]);

		expect(percentages).toEqual([75, 25]);
	});

	it('keeps a zero-duration expense of a busy day at 0', () => {
		const percentages = percentagesOf([row({ duration: '200' }), row({ duration: '0' })]);

		expect(percentages).toEqual([100, 0]);
	});

	it('reports 0, not NaN, when the durations of the day add up to 0', () => {
		const percentages = percentagesOf([row({ duration: '0' }), row({ duration: '0' })]);

		expect(percentages).toEqual([0, 0]);
	});

	it('reports 0 for a duration that is not a number, and keeps the real share of the other rows', () => {
		const percentages = percentagesOf([row({ duration: '120' }), row({ duration: null })]);

		expect(percentages).toEqual([100, 0]);
	});
});

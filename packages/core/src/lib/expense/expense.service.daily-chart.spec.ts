/**
 * 🛑 This import must stay FIRST, before any import that pulls a core service or controller — see
 * `channel.controller.spec.ts` for the cycle it avoids.
 */
import '../core/entities/internal';

import { IGetExpenseInput, IUser, PermissionsEnum } from '@gauzy/contracts';
import { RequestContext } from '../core/context';
import { MultiORMEnum } from '../core/utils';
import { RecordingQueryBuilder } from '../time-tracking/testing/recording-query-builder';
import { ExpenseService } from './expense.service';

/**
 * `GET /expense/report/daily-chart` answers one total per day for the expenses report's chart. Each day's total was
 * written with `toFixed(1)`, so the cents of every day were rounded away: 12.34 read as "12.3" and 0.04 as "0.0",
 * a day with expenses charted as a day with none. A day's total is now written to the cent.
 */

const TENANT_ID = '11550000-0000-4000-8000-0000000000aa';
const ORGANIZATION_ID = '11550000-0000-4000-8000-0000000000bb';

const REQUEST: IGetExpenseInput = {
	organizationId: ORGANIZATION_ID,
	startDate: '2026-10-01' as any,
	endDate: '2026-10-03' as any
} as IGetExpenseInput;

/** The TypeORM query builder the chart read chains on, answering the rows it is given. */
class ExpenseQueryBuilder extends RecordingQueryBuilder {
	take(): this {
		return this;
	}
	skip(): this {
		return this;
	}
	leftJoin(): this {
		return this;
	}
	orderBy(): this {
		return this;
	}
}

/**
 * An expense on 2 October at midday of the machine's own time zone: the chart reads a row's day in the server zone, so
 * the day is 2 October wherever the spec runs. The requested range (1 to 3 October) covers 2 October in any zone.
 */
const expenseOn = (amount: string | number) => ({ amount, valueDate: new Date(2026, 9, 2, 12, 0, 0) });

async function chartOf(amounts: Array<string | number>) {
	jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(TENANT_ID);
	jest.spyOn(RequestContext, 'currentUser').mockReturnValue({ id: 'user-1', employeeId: null } as IUser);
	jest.spyOn(RequestContext, 'hasPermission').mockImplementation(
		(permission) => permission === PermissionsEnum.CHANGE_SELECTED_EMPLOYEE
	);

	const builder = new ExpenseQueryBuilder('expense');
	builder.rows = amounts.map(expenseOn);
	const typeOrmRepository = { createQueryBuilder: jest.fn(() => builder) };
	const service = new ExpenseService(typeOrmRepository as any, {} as any);
	Object.defineProperty(service, 'ormType', { value: MultiORMEnum.TypeORM });

	const chart = await service.getDailyReportChartData(REQUEST);
	return chart.find((day) => day.date === '2026-10-02');
}

describe('ExpenseService.getDailyReportChartData — a day’s total is written to the cent', () => {
	afterEach(() => jest.restoreAllMocks());

	it('keeps the cents of a day’s total', async () => {
		expect(await chartOf(['12.34'])).toEqual({ date: '2026-10-02', value: { expense: '12.34' } });
	});

	it('keeps a total below ten cents, which one decimal place wrote as zero', async () => {
		expect(await chartOf(['0.04'])).toEqual({ date: '2026-10-02', value: { expense: '0.04' } });
	});

	it('sums the expenses of the day before it writes the total', async () => {
		expect(await chartOf(['10.10', 20.2, '0.05'])).toEqual({ date: '2026-10-02', value: { expense: '30.35' } });
	});

	it('still writes a whole total as a number with a decimal part, which the chart reads as the same value', async () => {
		const day = await chartOf(['100']);
		expect(day?.value.expense).toBe('100.00');
		expect(Number(day?.value.expense)).toBe(100);
	});

	it('still answers 0 for a day with no expense', async () => {
		expect(await chartOf([])).toEqual({ date: '2026-10-02', value: { expense: 0 } });
	});
});

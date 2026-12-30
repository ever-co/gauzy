import { IEmployee, IReportDayData, ReportGroupFilterEnum } from '@gauzy/contracts';
import { timeActivityDays } from './time-activity-days';

const ADA = { id: 'e-1' } as IEmployee;
const BOB = { id: 'e-2' } as IEmployee;

const days = (logs: unknown[], groupBy: ReportGroupFilterEnum) =>
	timeActivityDays(logs as IReportDayData[], groupBy).map(({ date, employees }) => ({
		date,
		employees: employees.map(({ id }) => id)
	}));

describe('timeActivityDays', () => {
	it('lists each day once, oldest first, with its employees once in report order (date grouping)', () => {
		const logs = [
			{
				date: '2026-11-03',
				logs: [{ employeeLogs: [{ employee: BOB }] }]
			},
			{
				date: '2026-11-02',
				logs: [{ employeeLogs: [{ employee: BOB }, { employee: ADA }] }, { employeeLogs: [{ employee: BOB }] }]
			}
		];
		expect(days(logs, ReportGroupFilterEnum.date)).toEqual([
			{ date: '2026-11-02', employees: ['e-2', 'e-1'] },
			{ date: '2026-11-03', employees: ['e-2'] }
		]);
	});

	it('reads the employee grouping, where the employee is the group', () => {
		const logs = [
			{ employee: ADA, logs: [{ date: '2026-11-02' }] },
			{ employee: BOB, logs: [{ date: '2026-11-02' }, { date: '2026-11-01' }] }
		];
		expect(days(logs, ReportGroupFilterEnum.employee)).toEqual([
			{ date: '2026-11-01', employees: ['e-2'] },
			{ date: '2026-11-02', employees: ['e-1', 'e-2'] }
		]);
	});

	it('reads the project and client groupings', () => {
		const byProject = [{ logs: [{ date: '2026-11-02', employeeLogs: [{ employee: ADA }] }] }];
		expect(days(byProject, ReportGroupFilterEnum.project)).toEqual([{ date: '2026-11-02', employees: ['e-1'] }]);

		const byClient = [{ logs: [{ logs: [{ date: '2026-11-02', projectLogs: [{ employee: BOB }, { employee: null }] }] }] }];
		expect(days(byClient, ReportGroupFilterEnum.client)).toEqual([{ date: '2026-11-02', employees: ['e-2'] }]);
	});

	it('has nothing without a report', () => {
		expect(timeActivityDays(null, ReportGroupFilterEnum.date)).toEqual([]);
	});
});

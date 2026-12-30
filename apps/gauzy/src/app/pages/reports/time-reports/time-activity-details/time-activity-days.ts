import { IEmployee, IReportDayData, ReportGroupByFilter, ReportGroupFilterEnum } from '@gauzy/contracts';

/** A day of the Time & Activity report, and the employees with time on it, in the order the report lists them. */
export interface ITimeActivityDay {
	/** `YYYY-MM-DD`, in the zone the report was read in. */
	date: string;
	employees: IEmployee[];
}

/** A group of entries: the employee it is for, when the grouping does not say it already. */
interface IGroupLog {
	employee?: IEmployee | null;
}

/*
 * The daily report as `GET /timesheet/time-log/report/daily` answers it for each grouping (see
 * `daily-report-export.ts`, which reads the same shapes).
 */
interface IByDate {
	date: string;
	logs?: { employeeLogs?: IGroupLog[] | null }[] | null;
}

interface IByEmployee {
	employee?: IEmployee | null;
	logs?: { date: string }[] | null;
}

interface IByProject {
	logs?: { date: string; employeeLogs?: IGroupLog[] | null }[] | null;
}

interface IByClient {
	logs?: { logs?: { date: string; projectLogs?: IGroupLog[] | null }[] | null }[] | null;
}

/**
 * The days of the report, oldest first, each with its employees once, whatever the grouping it was read in: what the
 * details dialog's arrows step through.
 *
 * @param logs - The report as the grid holds it.
 * @param groupBy - The grouping it was read in.
 */
export function timeActivityDays(
	logs: ReadonlyArray<IReportDayData> | null | undefined,
	groupBy: ReportGroupByFilter | undefined
): ITimeActivityDay[] {
	const days = new Map<string, Map<string, IEmployee>>();
	const add = (date: string | undefined, employee: IEmployee | null | undefined) => {
		if (!date || !employee?.id) {
			return;
		}
		const employees = days.get(date) ?? new Map<string, IEmployee>();
		if (!employees.has(employee.id)) {
			employees.set(employee.id, employee);
		}
		days.set(date, employees);
	};

	const groups = (logs ?? []) as ReadonlyArray<unknown>;
	switch (groupBy) {
		case ReportGroupFilterEnum.employee:
			for (const byEmployee of groups as IByEmployee[]) {
				for (const day of byEmployee.logs ?? []) {
					add(day.date, byEmployee.employee);
				}
			}
			break;
		case ReportGroupFilterEnum.project:
			for (const byProject of groups as IByProject[]) {
				for (const day of byProject.logs ?? []) {
					for (const group of day.employeeLogs ?? []) {
						add(day.date, group.employee);
					}
				}
			}
			break;
		case ReportGroupFilterEnum.client:
			for (const byClient of groups as IByClient[]) {
				for (const byProject of byClient.logs ?? []) {
					for (const day of byProject.logs ?? []) {
						for (const group of day.projectLogs ?? []) {
							add(day.date, group.employee);
						}
					}
				}
			}
			break;
		case ReportGroupFilterEnum.date:
		default:
			for (const byDate of groups as IByDate[]) {
				for (const byProject of byDate.logs ?? []) {
					for (const group of byProject.employeeLogs ?? []) {
						add(byDate.date, group.employee);
					}
				}
			}
	}

	return [...days.entries()]
		.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
		.map(([date, employees]) => ({ date, employees: [...employees.values()] }));
}

import {
	IEmployee,
	IExpense,
	IExpenseReportData,
	IOrganizationProject,
	ReportGroupByFilter,
	ReportGroupFilterEnum
} from '@gauzy/contracts';
import { reportAmount, reportEmployeeName, reportGridDay } from '../export/report-export-cells';
import { IReportExportColumn, IReportExportTable } from '../export/report-export.model';

/** What an exported Expenses report file is named, before its date range. */
export const EXPENSES_REPORT_EXPORT_NAME = 'expenses';

/**
 * One expense of the Expenses report, flattened out of whichever grouping the report is in: the same row the
 * grid shows under its group.
 */
export interface IExpensesReportExportRow {
	/** The day the grid shows the expense under, `YYYY-MM-DD`. */
	readonly date: string;
	readonly employee: string;
	readonly project: string;
	readonly category: string;
	readonly description: string;
	readonly currency: string;
	/** The plain amount, in `currency`; `null` when the expense has none. */
	readonly amount: number | null;
}

/*
 * The report as `GET /expense/report` answers it for each grouping. The `IExpenseReportGroupBy*` contracts type
 * `expanse` as one expense while the API answers the list of them, so the shapes the grid reads are stated here.
 */
interface IExpensesByProject {
	project?: IOrganizationProject | null;
	expanse?: IExpense[] | null;
}

interface IExpensesByEmployee {
	employee?: IEmployee | null;
	expanse?: IExpense[] | null;
}

interface IExpensesReportByDate {
	date: string;
	employees?: { employee?: IEmployee | null; projects?: IExpensesByProject[] | null }[] | null;
}

interface IExpensesReportByEmployee {
	employee?: IEmployee | null;
	dates?: { date: string; projects?: IExpensesByProject[] | null }[] | null;
}

interface IExpensesReportByProject {
	project?: IOrganizationProject | null;
	dates?: { date: string; employees?: IExpensesByEmployee[] | null }[] | null;
}

/**
 * Flattens the Expenses report, in any of its three groupings, into one row per expense, in the order the grid
 * shows them.
 *
 * @param data - The report as the grid holds it.
 * @param groupBy - The grouping the report was read in.
 * @returns One row per expense.
 */
export function flattenExpensesReport(
	data: ReadonlyArray<IExpenseReportData> | null | undefined,
	groupBy: ReportGroupByFilter
): IExpensesReportExportRow[] {
	const groups = (data ?? []) as ReadonlyArray<unknown>;
	switch (groupBy) {
		case ReportGroupFilterEnum.employee:
			return (groups as IExpensesReportByEmployee[]).flatMap((byEmployee) =>
				(byEmployee.dates ?? []).flatMap((day) =>
					(day.projects ?? []).flatMap((byProject) =>
						toRows(day.date, byEmployee.employee, byProject.project, byProject.expanse)
					)
				)
			);
		case ReportGroupFilterEnum.project:
			return (groups as IExpensesReportByProject[]).flatMap((byProject) =>
				(byProject.dates ?? []).flatMap((day) =>
					(day.employees ?? []).flatMap((byEmployee) =>
						toRows(day.date, byEmployee.employee, byProject.project, byEmployee.expanse)
					)
				)
			);
		case ReportGroupFilterEnum.date:
		default:
			return (groups as IExpensesReportByDate[]).flatMap((day) =>
				(day.employees ?? []).flatMap((byEmployee) =>
					(byEmployee.projects ?? []).flatMap((byProject) =>
						toRows(day.date, byEmployee.employee, byProject.project, byProject.expanse)
					)
				)
			);
	}
}

/**
 * The rows of one group: one per expense.
 *
 * @param date - The day of the group.
 * @param employee - The employee of the group.
 * @param project - The project of the group.
 * @param expenses - The expenses of the group.
 */
function toRows(
	date: string,
	employee: IEmployee | null | undefined,
	project: IOrganizationProject | null | undefined,
	expenses: ReadonlyArray<IExpense> | null | undefined
): IExpensesReportExportRow[] {
	return (expenses ?? []).map((expense) => ({
		date: reportGridDay(date),
		employee: reportEmployeeName(employee),
		project: project?.name ?? '',
		category: expense.category?.name ?? '',
		description: expense.purpose ?? '',
		currency: expense.currency ?? '',
		amount: reportAmount(expense.amount)
	}));
}

/**
 * The Expenses report as an export table: one row per expense, in the grouping the grid shows, with the
 * grouping's column first.
 *
 * It only reshapes the rows the grid already fetched, so it exports exactly what the caller can see.
 *
 * @param data - The report as the grid holds it.
 * @param groupBy - The grouping the report was read in.
 * @param translate - Translates a key of the UI's dictionary, for the column titles.
 * @returns The table to hand to `ReportExportService`.
 */
export function buildExpensesReportExportTable(
	data: ReadonlyArray<IExpenseReportData> | null | undefined,
	groupBy: ReportGroupByFilter,
	translate: (key: string) => string
): IReportExportTable<IExpensesReportExportRow> {
	const leading: IReportExportColumn<IExpensesReportExportRow>[] = [
		{ key: 'date', header: translate('REPORT_PAGE.DATE'), value: (row) => row.date },
		{ key: 'employee', header: translate('REPORT_PAGE.EMPLOYEE'), value: (row) => row.employee },
		{ key: 'project', header: translate('REPORT_PAGE.PROJECT'), value: (row) => row.project }
	];
	const grouping = leading.find(({ key }) => key === groupBy) ?? leading[0];
	return {
		columns: [
			grouping,
			...leading.filter((column) => column !== grouping),
			{ key: 'category', header: translate('REPORT_PAGE.CATEGORY'), value: (row) => row.category },
			{ key: 'description', header: translate('REPORT_PAGE.DESCRIPTION'), value: (row) => row.description },
			// The grid writes the amount with its currency; a spreadsheet can only total a bare number
			{ key: 'currency', header: translate('REPORT_PAGE.CURRENCY'), value: (row) => row.currency },
			{ key: 'amount', header: translate('REPORT_PAGE.AMOUNT'), value: (row) => row.amount }
		],
		rows: flattenExpensesReport(data, groupBy)
	};
}

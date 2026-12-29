import {
	IOrganizationContact,
	IOrganizationProject,
	IPayment,
	IPaymentReportData,
	ReportGroupByFilter,
	ReportGroupFilterEnum
} from '@gauzy/contracts';
import { reportAmount, reportGridDay } from '../export/report-export-cells';
import { IReportExportColumn, IReportExportTable } from '../export/report-export.model';

/** What an exported Payments report file is named, before its date range. */
export const PAYMENT_REPORT_EXPORT_NAME = 'payments';

/**
 * One payment of the Payments report, flattened out of whichever grouping the report is in: the same row the
 * grid shows under its group.
 */
export interface IPaymentReportExportRow {
	/** The day the grid shows the payment under, `YYYY-MM-DD`. */
	readonly date: string;
	readonly contact: string;
	readonly project: string;
	readonly currency: string;
	readonly note: string;
	/** The plain amount, in `currency`; `null` when the payment has none. */
	readonly amount: number | null;
}

/*
 * The report as `GET /payments/report` answers it for each grouping. The `IPaymentReportGroupBy*` contracts lag
 * behind that answer (they nest employees where the API answers `clients`, and type `payments` as one payment),
 * so the shapes the grid reads are stated here.
 */
interface IPaymentsByProject {
	project?: IOrganizationProject | null;
	payments?: IPayment[] | null;
}

interface IPaymentReportByDate {
	date: string;
	clients?: { projects?: IPaymentsByProject[] | null }[] | null;
}

interface IPaymentReportByClient {
	client?: IOrganizationContact | null;
	dates?: { date: string; projects?: IPaymentsByProject[] | null }[] | null;
}

interface IPaymentReportByProject {
	project?: IOrganizationProject | null;
	dates?: { date: string; clients?: { payments?: IPayment[] | null }[] | null }[] | null;
}

/**
 * Flattens the Payments report, in any of its three groupings, into one row per payment, in the order the grid
 * shows them.
 *
 * @param data - The report as the grid holds it.
 * @param groupBy - The grouping the report was read in.
 * @returns One row per payment.
 */
export function flattenPaymentReport(
	data: ReadonlyArray<IPaymentReportData> | null | undefined,
	groupBy: ReportGroupByFilter
): IPaymentReportExportRow[] {
	const groups = (data ?? []) as ReadonlyArray<unknown>;
	switch (groupBy) {
		case ReportGroupFilterEnum.client:
			return (groups as IPaymentReportByClient[]).flatMap((byClient) =>
				(byClient.dates ?? []).flatMap((day) =>
					(day.projects ?? []).flatMap((byProject) =>
						toRows(day.date, byProject.project, byProject.payments, byClient.client)
					)
				)
			);
		case ReportGroupFilterEnum.project:
			return (groups as IPaymentReportByProject[]).flatMap((byProject) =>
				(byProject.dates ?? []).flatMap((day) =>
					(day.clients ?? []).flatMap((byClient) => toRows(day.date, byProject.project, byClient.payments))
				)
			);
		case ReportGroupFilterEnum.date:
		default:
			return (groups as IPaymentReportByDate[]).flatMap((day) =>
				(day.clients ?? []).flatMap((byClient) =>
					(byClient.projects ?? []).flatMap((byProject) =>
						toRows(day.date, byProject.project, byProject.payments)
					)
				)
			);
	}
}

/**
 * The rows of one group: one per payment.
 *
 * @param date - The day of the group.
 * @param project - The project of the group.
 * @param payments - The payments of the group.
 * @param client - The contact of the whole group (client grouping); otherwise each payment names its own.
 */
function toRows(
	date: string,
	project: IOrganizationProject | null | undefined,
	payments: ReadonlyArray<IPayment> | null | undefined,
	client?: IOrganizationContact | null
): IPaymentReportExportRow[] {
	return (payments ?? []).map((payment) => ({
		date: reportGridDay(date),
		contact: (client ?? payment.organizationContact)?.name ?? '',
		project: project?.name ?? '',
		currency: payment.currency ?? '',
		note: payment.note ?? '',
		amount: reportAmount(payment.amount)
	}));
}

/**
 * The Payments report as an export table: one row per payment, in the grouping the grid shows, with the
 * grouping's column first.
 *
 * It only reshapes the rows the grid already fetched, so it exports exactly what the caller can see.
 *
 * @param data - The report as the grid holds it.
 * @param groupBy - The grouping the report was read in.
 * @param translate - Translates a key of the UI's dictionary, for the column titles.
 * @returns The table to hand to `ReportExportService`.
 */
export function buildPaymentReportExportTable(
	data: ReadonlyArray<IPaymentReportData> | null | undefined,
	groupBy: ReportGroupByFilter,
	translate: (key: string) => string
): IReportExportTable<IPaymentReportExportRow> {
	const leading: IReportExportColumn<IPaymentReportExportRow>[] = [
		{ key: 'date', header: translate('REPORT_PAGE.DATE'), value: (row) => row.date },
		// Titled "Contact" as in the grid, also where the report is grouped by client
		{ key: 'client', header: translate('REPORT_PAGE.CONTACT'), value: (row) => row.contact },
		{ key: 'project', header: translate('REPORT_PAGE.PROJECT'), value: (row) => row.project }
	];
	const grouping = leading.find(({ key }) => key === groupBy) ?? leading[0];
	return {
		columns: [
			grouping,
			...leading.filter((column) => column !== grouping),
			{ key: 'currency', header: translate('REPORT_PAGE.CURRENCY'), value: (row) => row.currency },
			{ key: 'note', header: translate('REPORT_PAGE.NOTE'), value: (row) => row.note },
			// The grid writes the amount with its currency; a spreadsheet can only total a bare number
			{ key: 'amount', header: translate('REPORT_PAGE.AMOUNT'), value: (row) => row.amount }
		],
		rows: flattenPaymentReport(data, groupBy)
	};
}

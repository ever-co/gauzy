import {
	AfterViewInit,
	ChangeDetectorRef,
	Component,
	EventEmitter,
	inject,
	Input,
	OnInit,
	Output,
	signal,
	ChangeDetectionStrategy
} from '@angular/core';
import { filter, tap } from 'rxjs/operators';
import { BehaviorSubject } from 'rxjs';
import { UntilDestroy, untilDestroyed } from '@ngneat/until-destroy';
import { TranslateService } from '@ngx-translate/core';
import {
	IExpenseReportData,
	IGetTimeLogReportInput,
	ITimeLogFilters,
	ReportGroupByFilter,
	ReportGroupFilterEnum
} from '@gauzy/contracts';
import { distinctUntilChange, isEmpty, LatestRequest } from '@gauzy/ui-core/common';
import { DateRangePickerBuilderService, ExpensesService, Store } from '@gauzy/ui-core/core';
import { BaseSelectorFilterComponent, TimeZoneService } from '../../timesheet/gauzy-filters';
import { buildReportExportFileName, ReportExportFormatEnum, ReportExportService } from '../export';
import { buildExpensesReportExportTable, EXPENSES_REPORT_EXPORT_NAME } from './expenses-report-export';

/** The expenses the grid shows, once the latest request has answered them, with that request. */
export interface IExpensesReportGridEvent {
	/** The request the expenses answer. */
	request: IGetTimeLogReportInput;
	/** The report as the grid holds it, in the grouping `request.groupBy` names. */
	data: IExpenseReportData[];
}

@UntilDestroy({ checkProperties: true })
@Component({
	selector: 'ga-expenses-report-grid',
	templateUrl: './expenses-report-grid.component.html',
	styleUrls: ['./expenses-report-grid.component.scss'],
	changeDetection: ChangeDetectionStrategy.Eager,
	standalone: false
})
export class ExpensesReportGridComponent extends BaseSelectorFilterComponent implements OnInit, AfterViewInit {
	dailyData: IExpenseReportData[] = [];
	loading: boolean = false;
	groupBy: ReportGroupByFilter = ReportGroupFilterEnum.date;

	/**
	 * The latest request has answered: the expenses the grid now shows. An older request that answers late, or a
	 * request that fails, emits nothing.
	 */
	@Output() reportLoaded = new EventEmitter<IExpensesReportGridEvent>();

	private readonly reportExportService = inject(ReportExportService);

	/**
	 * Keeps the report requests in order: every filter or grouping change starts one, and they can overlap. Only
	 * the latest may show its rows and end the loading state; an older answer that lands later is dropped.
	 */
	private readonly reportRequests = new LatestRequest();

	/**
	 * The request the rows on screen answer; `null` while the latest request is pending or failed.
	 *
	 * A signal, because new filters reach the grid while the page is being rendered: the request they start makes the
	 * page render again whatever it already read from `canExport`.
	 */
	private readonly loadedRequest = signal<IGetTimeLogReportInput | null>(null);

	private _filters: ITimeLogFilters;
	get filters(): ITimeLogFilters {
		return this._filters;
	}
	@Input() set filters(value: ITimeLogFilters) {
		this._filters = value || {};
		this.subject$.next(true);
	}

	payloads$: BehaviorSubject<ITimeLogFilters> = new BehaviorSubject(null);

	constructor(
		public readonly translateService: TranslateService,
		private readonly cd: ChangeDetectorRef,
		private readonly expensesService: ExpensesService,
		protected readonly store: Store,
		protected readonly dateRangePickerBuilderService: DateRangePickerBuilderService,
		protected readonly timeZoneService: TimeZoneService
	) {
		super(store, translateService, dateRangePickerBuilderService, timeZoneService);
	}

	ngOnInit() {
		this.subject$
			.pipe(
				filter(() => !!this.organization),
				tap(() => this.prepareRequest()),
				untilDestroyed(this)
			)
			.subscribe();
		this.payloads$
			.pipe(
				distinctUntilChange(),
				filter((payloads: ITimeLogFilters) => !!payloads),
				tap(() => this.getExpensesReport()),
				untilDestroyed(this)
			)
			.subscribe();
	}

	ngAfterViewInit() {
		this.cd.detectChanges();
	}

	/**
	 * Get header selectors request
	 * Get gauzy timesheet filters request
	 *
	 * @returns
	 */
	prepareRequest() {
		if (isEmpty(this.request) || isEmpty(this.filters)) {
			return;
		}
		const request: IGetTimeLogReportInput = {
			...this.getFilterRequest(this.request),
			groupBy: this.groupBy,
			...(this.filters?.categoryId ? { categoryId: this.filters?.categoryId } : {})
		};
		this.payloads$.next(request);
	}

	/**
	 * Change by group filter
	 */
	groupByChange() {
		this.subject$.next(true);
	}

	/**
	 * Asynchronously fetches the daily expense report.
	 *
	 * @returns {Promise<void>}
	 */
	async getExpensesReport(): Promise<void> {
		if (!this.organization || isEmpty(this.request)) {
			return;
		}

		// The request to send (the latest payload), and its place in the sequence of requests
		const payloads = this.payloads$.getValue() as IGetTimeLogReportInput;
		const ticket = this.reportRequests.start();

		// Clear previous data (it no longer answers the current filters) and set loading state to true
		this.dailyData = [];
		this.loadedRequest.set(null);
		this.loading = true;

		try {
			// Fetch the daily expenses report from the service
			const data = await this.expensesService.getDailyExpensesReport(payloads);

			// A newer request started meanwhile: its answer, not this one, belongs on screen
			if (!this.reportRequests.isLatest(ticket)) {
				return;
			}

			this.dailyData = data;
			this.loadedRequest.set(payloads);
			this.reportLoaded.emit({ request: payloads, data });
		} catch (error) {
			// Only the latest request's failure is the report's; a superseded one no longer matters
			if (this.reportRequests.isLatest(ticket)) {
				console.error('Error while retrieving expense reports:', error);
				// Optionally: this.notificationService.showError('Failed to load daily expense report.');
			}
		} finally {
			// Only the latest request ends the loading state: while a newer one is pending, the grid is still loading
			if (this.reportRequests.isLatest(ticket)) {
				this.loading = false;
			}
		}
	}

	/**
	 * Whether there is anything to export: the latest report request has answered with expenses, so the rows on
	 * screen belong to the current filters, in the grouping the grid shows.
	 */
	get canExport(): boolean {
		const loadedRequest = this.loadedRequest();
		return !this.loading && this.dailyData?.length > 0 && loadedRequest?.groupBy === this.groupBy;
	}

	/**
	 * Downloads the expenses the grid shows — for the current filters, in its current grouping — as a file named
	 * after the report and the selected date range.
	 *
	 * It only serializes what the grid already fetched, so it exports exactly what the caller can see; it does
	 * nothing while that is not the answer to the current filters and grouping (see `canExport`).
	 *
	 * @param format - The format to export to: CSV, or one a plugin registered through `REPORT_EXPORTERS`.
	 */
	exportReport(format: string = ReportExportFormatEnum.CSV): void {
		if (!this.canExport) {
			return;
		}
		// Read the rows in the grouping they were requested in: their shape depends on it
		const table = buildExpensesReportExportTable(this.dailyData, this.loadedRequest().groupBy, (key) =>
			this.getTranslation(key)
		);
		this.reportExportService.export(table, {
			fileName: buildReportExportFileName(
				EXPENSES_REPORT_EXPORT_NAME,
				this.request?.startDate,
				this.request?.endDate
			),
			format
		});
	}
}

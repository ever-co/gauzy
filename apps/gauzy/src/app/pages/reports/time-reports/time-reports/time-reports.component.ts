import { AfterViewInit, ChangeDetectorRef, Component, OnDestroy, OnInit, ViewChild, ChangeDetectionStrategy } from '@angular/core';
import { NbDialogService } from '@nebular/theme';
import { BehaviorSubject, Observable } from 'rxjs';
import { filter, tap } from 'rxjs/operators';
import { UntilDestroy, untilDestroyed } from '@ngneat/until-destroy';
import { TranslateService } from '@ngx-translate/core';
import { omit, pick } from 'underscore';
import { DateRangePickerBuilderService, Store, TimesheetFilterService, TimesheetService } from '@gauzy/ui-core/core';
import {
	IGetTimeLogReportInput,
	ITimeLogFilters,
	ReportGroupByFilter,
	ReportGroupFilterEnum
} from '@gauzy/contracts';
import { distinctUntilChange, isEmpty, LatestRequest } from '@gauzy/ui-core/common';
import {
	BaseSelectorFilterComponent,
	DailyGridComponent,
	DailyStatisticsComponent,
	GauzyFiltersComponent,
	IDailyGridEntryEvent,
	IDailyGridReportEvent,
	ReportExportFormatEnum,
	TimeZoneService
} from '@gauzy/ui-core/shared';
import { TimeActivityDetailsComponent } from '../time-activity-details/time-activity-details.component';
import { timeActivityDays } from '../time-activity-details/time-activity-days';
import {
	ITimeActivityChartDay,
	ITimeActivityDaySeconds,
	secondsByDay
} from '../time-activity-chart/time-activity-chart.component';

/**
 * What a report request reads, whatever grouping it is shown in: two requests of one scope answer the same time logs.
 *
 * @param request - The request, as the chart or the grid sent it.
 */
function reportScope(request: ITimeLogFilters | IGetTimeLogReportInput | null | undefined): string {
	const scope = omit(request ?? {}, 'groupBy') as Record<string, unknown>;
	return JSON.stringify(
		Object.keys(scope)
			.sort()
			.map((key) => [key, scope[key]])
	);
}

@UntilDestroy({ checkProperties: true })
@Component({
    selector: 'ga-time-reports',
    templateUrl: './time-reports.component.html',
    styleUrls: ['./time-reports.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false
})
export class TimeReportsComponent extends BaseSelectorFilterComponent implements OnInit, AfterViewInit, OnDestroy {
	public filters: ITimeLogFilters;
	public loading: boolean = false;
	/** The hours logged each day of the range, by type, for the chart. */
	public chartDays: ITimeActivityChartDay[] = [];
	/**
	 * Each day's time in exact seconds, added up from the grid's rows when they answer the range the chart shows: what
	 * the chart's figures add up (its own values are rounded to 0.1 hour). `null` until both are in for one range.
	 */
	public chartSeconds: ITimeActivityDaySeconds | null = null;
	/** The scope of the request the chart's days answer. */
	private chartScope: string | null = null;
	/** The grid's latest rows, added up by day, with the scope of the request they answer. */
	private gridSeconds: { scope: string; seconds: ITimeActivityDaySeconds } | null = null;
	/** Keeps the chart's reads in order: only the latest started applies its answer. */
	private readonly chartRequests = new LatestRequest();
	public groupBy: ReportGroupByFilter = ReportGroupFilterEnum.date;
	public datePickerConfig$: Observable<any> = this.dateRangePickerBuilderService.datePickerConfig$;
	public payloads$: BehaviorSubject<ITimeLogFilters> = new BehaviorSubject(null);

	@ViewChild(GauzyFiltersComponent) gauzyFiltersComponent: GauzyFiltersComponent;
	@ViewChild(DailyGridComponent) dailyGrid: DailyGridComponent;
	@ViewChild(DailyStatisticsComponent) dailyStatistics: DailyStatisticsComponent;

	constructor(
		private readonly timesheetService: TimesheetService,
		private readonly cdr: ChangeDetectorRef,
		public readonly translateService: TranslateService,
		private readonly timesheetFilterService: TimesheetFilterService,
		private readonly dialogService: NbDialogService,
		protected readonly store: Store,
		protected readonly dateRangePickerBuilderService: DateRangePickerBuilderService,
		protected readonly timeZoneService: TimeZoneService
	) {
		super(store, translateService, dateRangePickerBuilderService, timeZoneService);
	}

	/**
	 * Whether the report has rows to export: the grid's latest request, for the current filters and grouping, has
	 * answered with time entries (an older request that answers late never enables it).
	 */
	get canExport(): boolean {
		return !!this.dailyGrid?.canExport;
	}

	/**
	 * Downloads the time entries the grid shows — for the current filters, in its current grouping — as a
	 * CSV file named after the selected date range.
	 */
	exportToCsv(): void {
		this.dailyGrid?.exportReport(ReportExportFormatEnum.CSV);
	}

	ngOnInit() {
		this.cdr.detectChanges();
	}

	ngAfterViewInit() {
		this.subject$
			.pipe(
				// Filter to ensure that the organization property is truthy
				filter(() => !!this.organization),
				// Perform some action when the observable emits a value
				tap(() => this.prepareRequest()),
				// Unsubscribe when the component is destroyed
				untilDestroyed(this)
			)
			.subscribe();
		this.payloads$
			.pipe(
				// Ensure distinct emissions to avoid redundant updates
				distinctUntilChange(),
				// Filter out falsy values for payloads
				filter((payloads: ITimeLogFilters) => !!payloads),
				// Execute the updateChart method when the observable emits a value
				tap(() => this.updateChart()),
				// Unsubscribe when the component is destroyed
				untilDestroyed(this)
			)
			.subscribe();
	}

	/**
	 * Gauzy timesheet default filters
	 *
	 * @param filters
	 */
	filtersChange(filters: ITimeLogFilters) {
		if (this.gauzyFiltersComponent.saveFilters) {
			this.timesheetFilterService.filter = filters;
		}
		this.filters = Object.assign({}, filters);
		this.subject$.next(true);
	}

	/**
	 * Get header selectors request
	 * Get gauzy timesheet filters request
	 *
	 * @returns
	 */
	prepareRequest() {
		// Check if request or filters are not provided, return early if true
		if (isEmpty(this.request) || isEmpty(this.filters)) {
			return;
		}
		// Pick specific properties ('source', 'activityLevel', 'logType') from this.filters
		const appliedFilter = pick(this.filters, 'source', 'activityLevel', 'logType');

		// Create a request object of type IGetTimeLogReportInput
		const request: IGetTimeLogReportInput = {
			...appliedFilter,
			...this.getFilterRequest(this.request),
			// Set the 'groupBy' property from the current instance's 'groupBy' property
			groupBy: this.groupBy
		};

		// Emit the request object to the observable
		this.payloads$.next(request);
	}

	/**
	 * Reads the hours logged each day of the range, by the way they were logged, for the chart. While it reads, the
	 * chart keeps its last figures, dimmed. Reads can overlap: only the latest started applies its answer, so an older
	 * one that answers last never replaces the newer days, nor takes their exact figures away.
	 */
	async updateChart() {
		// Check if organization or request is not available
		if (!this.organization || isEmpty(this.request)) {
			return;
		}

		this.loading = true;
		const ticket = this.chartRequests.start();
		try {
			const payloads = this.payloads$.getValue();
			const days = ((await this.timesheetService.getDailyReportChart(payloads)) ||
				[]) as unknown as ITimeActivityChartDay[];
			if (!this.chartRequests.isLatest(ticket)) {
				return;
			}
			this.chartDays = days;
			this.chartScope = reportScope(payloads);
			this.pairChartSeconds();
		} catch (error) {
			if (this.chartRequests.isLatest(ticket)) {
				console.log('Error while retrieving time & activity charts data', error);
			}
		} finally {
			if (this.chartRequests.isLatest(ticket)) {
				this.loading = false;
			}
		}
	}

	/**
	 * Opens the details of a row: the employee's day the entry belongs to, read with the request the rows on screen
	 * answer, with that entry marked.
	 *
	 * @param event - The row, with the report it was read from.
	 */
	openDetails(event: IDailyGridEntryEvent): void {
		if (!event?.employee || !event.request) {
			return;
		}

		const dialog = this.dialogService.open(TimeActivityDetailsComponent, {
			context: {
				employee: event.employee,
				date: event.date,
				entry: event.entry,
				project: event.project,
				request: event.request,
				rangeStart: event.rangeStart,
				rangeEnd: event.rangeEnd,
				timeFormat: this.filters?.timeFormat,
				days: timeActivityDays(event.logs, event.request.groupBy)
			},
			autoFocus: true
		});
		dialog.onClose
			.pipe(
				// An entry was changed from the dialog: the report's figures are out of date. Esc and the backdrop close
				// it with no result, so the dialog's own flag is read too.
				filter((changed: boolean) => !!changed || !!dialog.componentRef?.instance?.entryChanged),
				tap(() => this.reload()),
				untilDestroyed(this)
			)
			.subscribe();
	}

	/**
	 * The grid's rows are in: each day's exact seconds, for the chart's figures when the rows answer the chart's range.
	 *
	 * @param event - The rows, with the request they answer.
	 */
	onReportLoaded({ request, logs }: IDailyGridReportEvent): void {
		this.gridSeconds = { scope: reportScope(request), seconds: secondsByDay(logs, request?.groupBy) };
		this.pairChartSeconds();
	}

	/** Hands the chart the grid's seconds only while they answer the range its days answer. */
	private pairChartSeconds(): void {
		const grid = this.gridSeconds;
		this.chartSeconds = grid && grid.scope === this.chartScope ? grid.seconds : null;
	}

	/** Reads the whole report again: the figures, the chart and the rows. */
	private reload(): void {
		// The rows on screen no longer hold the changed entry's time: no figure is added up from them meanwhile
		this.gridSeconds = null;
		this.pairChartSeconds();
		void this.dailyStatistics?.getCounts();
		void this.updateChart();
		void this.dailyGrid?.getLogs();
	}

	ngOnDestroy(): void {}
}

import { AfterViewInit, ChangeDetectorRef, Component, OnInit, ViewChild, ChangeDetectionStrategy } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { NbDialogService } from '@nebular/theme';
import * as moment from 'moment';
import { UntilDestroy, untilDestroyed } from '@ngneat/until-destroy';
import { filter, tap } from 'rxjs/operators';
import { Observable, BehaviorSubject } from 'rxjs';
import { TranslateService } from '@ngx-translate/core';
import { distinctUntilChange, isEmpty } from '@gauzy/ui-core/common';
import { DateRangePickerBuilderService, Store, TimesheetFilterService, TimesheetService } from '@gauzy/ui-core/core';
import { IGetTimeLimitReportInput, ITimeLogFilters } from '@gauzy/contracts';
import { BaseSelectorFilterComponent, GauzyFiltersComponent, TimeZoneService } from '@gauzy/ui-core/shared';
import {
	ITimeLimitPeriod,
	ITimeLimitRow,
	TimeLimitDetailsComponent
} from '../time-limit-details/time-limit-details.component';

/** A column the employees of a section can be ordered by. */
export type TimeLimitSortKey = 'employee' | 'limit' | 'spent' | 'used' | 'remaining';

/** A report line with the figures the table shows worked out once. */
export interface ITimeLimitLine {
	row: ITimeLimitRow;
	/** Share of the limit spent, in percent. */
	used: number;
	/** Seconds left before the limit; negative once it is passed. */
	remaining: number;
	/** Seconds past the limit; 0 while under it. */
	overtime: number;
	/** Colour of the usage bar: under 80%, from 80% up to the limit, and past it. */
	status: 'success' | 'warning' | 'danger';
}

/** A period of the report as the page shows it: its range, its totals and its lines in the chosen order. */
export interface ITimeLimitSection {
	date: string;
	/** The period's last day, for a period longer than a day. */
	endDate: string | null;
	/** Every line of the period, before the over-limit filter. */
	total: number;
	spent: number;
	limit: number;
	overCount: number;
	lines: ITimeLimitLine[];
}

@UntilDestroy({ checkProperties: true })
@Component({
	selector: 'ga-time-limit-report',
	templateUrl: './time-limit-report.component.html',
	styleUrls: ['./time-limit-report.component.scss'],
	changeDetection: ChangeDetectionStrategy.Eager,
	standalone: false
})
export class TimeLimitReportComponent extends BaseSelectorFilterComponent implements OnInit, AfterViewInit {
	filters: ITimeLogFilters;
	loading: boolean = false;
	dailyData: any;
	title: string;
	duration: 'day' | 'week' | 'month';

	@ViewChild(GauzyFiltersComponent) gauzyFiltersComponent: GauzyFiltersComponent;
	datePickerConfig$: Observable<any> = this.dateRangePickerBuilderService.datePickerConfig$;
	payloads$: BehaviorSubject<ITimeLogFilters> = new BehaviorSubject(null);

	/**
	 * The report as last read: its rows with the request, range and time format that produced them. A line's details
	 * open from it, so they never pair the rows on screen with newer filters whose read failed or is still running.
	 */
	private shown: {
		request: IGetTimeLimitReportInput;
		rangeStart: string | null;
		rangeEnd: string | null;
		timeFormat: ITimeLogFilters['timeFormat'];
		periods: ITimeLimitPeriod[];
	} | null = null;
	/** The latest read started: an older one that answers later is dropped. */
	private reportTicket = 0;
	/** The date sections the user has closed. Kept by date, so a section stays closed when the report is read again. */
	private readonly collapsedDays = new Set<string>();

	/** The periods as shown: totals worked out, lines sorted and filtered. */
	sections: ITimeLimitSection[] = [];
	/** The column the lines are ordered by; none keeps the order the report came in. */
	sortKey: TimeLimitSortKey | null = null;
	sortDirection: 'asc' | 'desc' = 'asc';
	/** Show only the employees who went past their limit. */
	overLimitOnly = false;

	constructor(
		private readonly cd: ChangeDetectorRef,
		private readonly activatedRoute: ActivatedRoute,
		private readonly timesheetService: TimesheetService,
		private readonly dialogService: NbDialogService,
		public readonly translateService: TranslateService,
		protected readonly store: Store,
		private readonly timesheetFilterService: TimesheetFilterService,
		protected readonly dateRangePickerBuilderService: DateRangePickerBuilderService,
		protected readonly timeZoneService: TimeZoneService
	) {
		super(store, translateService, dateRangePickerBuilderService, timeZoneService);
	}

	ngOnInit(): void {
		this.activatedRoute.data
			.pipe(
				tap((data) => {
					this.duration = data.duration || 'day';
					this.title = data.title;
				}),
				untilDestroyed(this)
			)
			.subscribe();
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
				tap(() => this.getTimeLimitReport()),
				untilDestroyed(this)
			)
			.subscribe();
	}

	ngAfterViewInit() {
		this.cd.detectChanges();
	}

	/**
	 * Get header selectors request and Gauzy timesheet filters request.
	 */
	prepareRequest(): void {
		if (isEmpty(this.request) || isEmpty(this.filters)) {
			return;
		}

		// Create a request object of type IGetTimeLimitReportInput
		const request: IGetTimeLimitReportInput = {
			...this.getFilterRequest(this.request),
			duration: this.duration
		};

		// Notify subscribers about the filter change
		this.payloads$.next(request);
	}

	/**
	 * Updates Gauzy timesheet default filters, saves the filters if configured to do so,
	 * and notifies subscribers about the change.
	 *
	 * @param filters - An object representing time log filters (ITimeLogFilters).
	 */
	filtersChange(filters: ITimeLogFilters): void {
		// Save filters to the timesheetFilterService if configured to do so
		if (this.gauzyFiltersComponent.saveFilters) {
			this.timesheetFilterService.filter = filters;
		}

		// Create a shallow copy of the filters and update the class property
		this.filters = { ...filters };

		// Notify subscribers about the filter change
		this.subject$.next(true);
	}

	/**
	 * Retrieves time limit reports, updates the 'dailyData' property, and handles loading state.
	 *
	 * @returns
	 */
	async getTimeLimitReport(): Promise<void> {
		// Check if organization or request is not provided, resolve the Promise without further action
		if (!this.organization || isEmpty(this.request)) {
			return;
		}

		// What this read is for, as it stands now: the rows it brings are kept with it
		const ticket = ++this.reportTicket;
		const request = this.payloads$.getValue() as IGetTimeLimitReportInput;
		const rangeStart = this.request?.startDate ? moment(this.request.startDate).format('YYYY-MM-DD') : null;
		const rangeEnd = this.request?.endDate ? moment(this.request.endDate).format('YYYY-MM-DD') : null;
		const timeFormat = this.filters?.timeFormat;

		// Set the loading flag to true
		this.loading = true;

		try {
			// Fetch the time limit report data from the timesheetService
			const periods = await this.timesheetService.getTimeLimit(request);
			// A newer read was started meanwhile: its rows, not these, are the report's
			if (ticket !== this.reportTicket) {
				return;
			}
			this.dailyData = periods;
			this.buildSections();
			this.shown = {
				request,
				rangeStart,
				rangeEnd,
				timeFormat,
				periods: (periods || []) as unknown as ITimeLimitPeriod[]
			};
		} catch (error) {
			if (ticket === this.reportTicket) {
				// The rows on screen stay, with the request that produced them
				console.error(`Error while retrieving ${this.title} time limit report`, error);
			}
		} finally {
			if (ticket === this.reportTicket) {
				this.loading = false;
			}
		}
	}

	/**
	 * Whether a date section is closed.
	 *
	 * @param date - The first day of the period the section covers.
	 */
	isCollapsed(date: string): boolean {
		return this.collapsedDays.has(date);
	}

	/**
	 * Opens a closed date section, or closes an open one.
	 *
	 * @param date - The first day of the period the section covers.
	 */
	toggleDay(date: string): void {
		if (this.collapsedDays.has(date)) {
			this.collapsedDays.delete(date);
		} else {
			this.collapsedDays.add(date);
		}
	}

	/** Whether at least one section is open, which makes the shared toggle close them all. */
	get anyExpanded(): boolean {
		return this.sections.some((section) => !this.collapsedDays.has(section.date));
	}

	/** Closes every section when one is open, otherwise opens them all. */
	toggleAll(): void {
		if (this.anyExpanded) {
			this.sections.forEach((section) => this.collapsedDays.add(section.date));
		} else {
			this.collapsedDays.clear();
		}
	}

	/**
	 * Orders the lines by a column: ascending first, the other way on the next click.
	 *
	 * @param key - The column clicked.
	 */
	sortBy(key: TimeLimitSortKey): void {
		if (this.sortKey === key) {
			this.sortDirection = this.sortDirection === 'asc' ? 'desc' : 'asc';
		} else {
			this.sortKey = key;
			this.sortDirection = 'asc';
		}
		this.buildSections();
	}

	/**
	 * Shows only the employees past their limit, or everyone again.
	 *
	 * @param checked - The switch's new state.
	 */
	setOverLimitOnly(checked: boolean): void {
		this.overLimitOnly = checked;
		this.buildSections();
	}

	/** Works out each period's range, totals and lines from the report last read. */
	private buildSections(): void {
		const periods = (this.dailyData || []) as ITimeLimitPeriod[];

		this.sections = periods.map((period) => {
			const lines = (period.employees || []).map((row) => this.toLine(row));
			const shown = this.overLimitOnly ? lines.filter((line) => line.overtime > 0) : lines;

			return {
				date: period.date,
				endDate: this.periodEnd(period.date),
				total: lines.length,
				// "Spent of limit" compares like with like: time spent by people who have a limit, against those limits.
				spent: lines.reduce(
					(sum, line) => sum + ((Number(line.row.limit) || 0) > 0 ? Number(line.row.duration) || 0 : 0),
					0
				),
				limit: lines.reduce((sum, line) => sum + (Number(line.row.limit) || 0), 0),
				overCount: lines.filter((line) => line.overtime > 0).length,
				lines: this.sortLines(shown)
			};
		});
	}

	/** One report line with its usage, time left, overtime and bar colour. */
	private toLine(row: ITimeLimitRow): ITimeLimitLine {
		const duration = Number(row.duration) || 0;
		const limit = Number(row.limit) || 0;
		const used = Number(row.durationPercentage) || 0;
		// With no limit set there is nothing to be over
		const overtime = limit > 0 ? Math.max(duration - limit, 0) : 0;
		const status = overtime > 0 || used > 100 ? 'danger' : used >= 80 ? 'warning' : 'success';

		// Without a limit there is no time left to count down, and it must not sort as if it were over
		const remaining = limit > 0 ? limit - duration : 0;

		return { row, used, remaining, overtime, status };
	}

	/** The lines in the chosen order; the report's own order when no column is chosen. */
	private sortLines(lines: ITimeLimitLine[]): ITimeLimitLine[] {
		const key = this.sortKey;
		if (!key) {
			return lines;
		}

		const value = (line: ITimeLimitLine): number => {
			switch (key) {
				case 'limit':
					return Number(line.row.limit) || 0;
				case 'spent':
					return Number(line.row.duration) || 0;
				case 'used':
					return line.used;
				default:
					return line.remaining;
			}
		};
		const direction = this.sortDirection === 'asc' ? 1 : -1;

		return [...lines].sort((a, b) => {
			const order =
				key === 'employee'
					? (a.row.employee?.user?.name || '').localeCompare(b.row.employee?.user?.name || '')
					: value(a) - value(b);
			return order * direction;
		});
	}

	/** The last day of a period that starts on `date`: none for a day, six days on for a week. */
	private periodEnd(date: string): string | null {
		if (this.duration === 'day' || !date) {
			return null;
		}
		const start = moment(date, 'YYYY-MM-DD');
		const end = this.duration === 'month' ? start.clone().endOf('month') : start.clone().add(6, 'days');
		return end.format('YYYY-MM-DD');
	}

	/**
	 * Opens the details of one report line: the employee's limit for the period, and where the time went.
	 *
	 * @param date - The first day of the period the line covers.
	 * @param row - The report line.
	 */
	openDetails(date: string, row: ITimeLimitRow): void {
		// The rows on screen and the request that produced them
		const shown = this.shown;
		if (!row || !shown) {
			return;
		}

		const dialog = this.dialogService.open(TimeLimitDetailsComponent, {
			context: {
				row,
				date,
				duration: this.duration,
				request: shown.request,
				rangeStart: shown.rangeStart,
				rangeEnd: shown.rangeEnd,
				timeFormat: shown.timeFormat,
				periods: shown.periods
			},
			autoFocus: true
		});
		dialog.onClose
			.pipe(
				// An entry was changed from the dialog: the report's figures are out of date. Esc and the backdrop close
				// it with no result, so the dialog's own flag is read too.
				filter((changed: boolean) => !!changed || !!dialog.componentRef?.instance?.entryChanged),
				tap(() => this.getTimeLimitReport()),
				untilDestroyed(this)
			)
			.subscribe();
	}
}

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

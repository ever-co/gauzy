import { AfterViewInit, ChangeDetectorRef, Component, OnInit, ViewChild, ChangeDetectionStrategy } from '@angular/core';
import { NbDialogService } from '@nebular/theme';
import { UntilDestroy, untilDestroyed } from '@ngneat/until-destroy';
import * as moment from 'moment';
import { filter, tap } from 'rxjs/operators';
import { Observable, BehaviorSubject } from 'rxjs';
import { TranslateService } from '@ngx-translate/core';
import {
	IGetTimeLogReportInput,
	IProjectBudgetLimitReport,
	ITimeLogFilters,
	OrganizationProjectBudgetTypeEnum,
	ReportGroupByFilter,
	ReportGroupFilterEnum
} from '@gauzy/contracts';
import { distinctUntilChange, isEmpty } from '@gauzy/ui-core/common';
import { DateRangePickerBuilderService, Store, TimesheetFilterService, TimesheetService } from '@gauzy/ui-core/core';
import { BaseSelectorFilterComponent, GauzyFiltersComponent, TimeZoneService } from '@gauzy/ui-core/shared';
import { ProjectBudgetDetailsComponent } from '../project-budget-details/project-budget-details.component';

@UntilDestroy({ checkProperties: true })
@Component({
	selector: 'ga-project-budgets-report',
	templateUrl: './project-budgets-report.component.html',
	styleUrls: ['./project-budgets-report.component.scss'],
	changeDetection: ChangeDetectionStrategy.Eager,
	standalone: false
})
export class ProjectBudgetsReportComponent extends BaseSelectorFilterComponent implements OnInit, AfterViewInit {
	public loading: boolean = false;
	public groupBy: ReportGroupByFilter = ReportGroupFilterEnum.date;
	public OrganizationProjectBudgetTypeEnum = OrganizationProjectBudgetTypeEnum;
	public projects: IProjectBudgetLimitReport[] = [];
	public filters: ITimeLogFilters;

	@ViewChild(GauzyFiltersComponent) gauzyFiltersComponent: GauzyFiltersComponent;
	datePickerConfig$: Observable<any> = this.dateRangePickerBuilderService.datePickerConfig$;
	payloads$: BehaviorSubject<ITimeLogFilters> = new BehaviorSubject(null);

	/**
	 * The report as last read: its rows with the request, range and time format that produced them. A project's
	 * details open from it, so they never pair the rows on screen with newer filters whose read failed or is running.
	 */
	private shown: {
		request: IGetTimeLogReportInput;
		rangeStart: string | null;
		rangeEnd: string | null;
		timeFormat: ITimeLogFilters['timeFormat'];
		rows: IProjectBudgetLimitReport[];
	} | null = null;
	/** The latest read started: an older one that answers later is dropped. */
	private reportTicket = 0;

	constructor(
		private readonly cd: ChangeDetectorRef,
		private readonly timesheetService: TimesheetService,
		private readonly dialogService: NbDialogService,
		private readonly timesheetFilterService: TimesheetFilterService,
		public readonly translateService: TranslateService,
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
				tap(() => this.getProjectBudgetReport()),
				untilDestroyed(this)
			)
			.subscribe();
	}

	ngAfterViewInit() {
		this.cd.detectChanges();
	}

	/**
	 * Prepares the request by applying filters and updating the payloads observable.
	 */
	prepareRequest(): void {
		// Check if either this.request or this.filters is empty, resolve without further action
		if (isEmpty(this.request) || isEmpty(this.filters)) {
			return;
		}

		// Create the request object of type IGetTimeLogReportInput
		const request: IGetTimeLogReportInput = {
			...this.getFilterRequest(this.request),
			groupBy: this.groupBy
		};

		// Update the payloads observable with the new request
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
	 * Asynchronously retrieves project budget reports, updates the 'projects' property, and handles the loading state.
	 *
	 * @returns {Promise<void>}
	 */
	async getProjectBudgetReport(): Promise<void> {
		// Check if organization or request is not provided, resolve the Promise without further action
		if (!this.organization || isEmpty(this.request)) {
			return;
		}

		// What this read is for, as it stands now: the rows it brings are kept with it
		const ticket = ++this.reportTicket;
		const payloads = this.payloads$.getValue() as IGetTimeLogReportInput;
		const rangeStart = this.request?.startDate ? moment(this.request.startDate).format('YYYY-MM-DD') : null;
		const rangeEnd = this.request?.endDate ? moment(this.request.endDate).format('YYYY-MM-DD') : null;
		const timeFormat = this.filters?.timeFormat;

		// Clear previous project data and set the loading flag to true
		this.projects = [];
		this.shown = null;
		this.loading = true;

		try {
			// Fetch the project budget reports from the timesheetService
			const projects = await this.timesheetService.getProjectBudgetLimit(payloads);
			// A newer read was started meanwhile: its rows, not these, are the report's
			if (ticket !== this.reportTicket) {
				return;
			}
			this.projects = projects || [];
			this.shown = { request: payloads, rangeStart, rangeEnd, timeFormat, rows: this.projects };
		} catch (error) {
			if (ticket === this.reportTicket) {
				console.error('Error while retrieving project budget chart:', error);
			}
		} finally {
			if (ticket === this.reportTicket) {
				this.loading = false;
			}
		}
	}

	/**
	 * Opens the details of one project: its budget against what was spent in the range, and where that went.
	 *
	 * @param row - The report line.
	 */
	openDetails(row: IProjectBudgetLimitReport): void {
		// The rows on screen and the request that produced them
		const shown = this.shown;
		if (!row?.project || !shown) {
			return;
		}

		const dialog = this.dialogService.open(ProjectBudgetDetailsComponent, {
			context: {
				row,
				rows: shown.rows,
				request: shown.request,
				rangeStart: shown.rangeStart,
				rangeEnd: shown.rangeEnd,
				timeFormat: shown.timeFormat
			},
			autoFocus: true
		});
		dialog.onClose
			.pipe(
				// An entry was changed from the dialog: the report's figures are out of date. Esc and the backdrop close
				// it with no result, so the dialog's own flag is read too.
				filter((changed: boolean) => !!changed || !!dialog.componentRef?.instance?.entryChanged),
				tap(() => this.getProjectBudgetReport()),
				untilDestroyed(this)
			)
			.subscribe();
	}
}

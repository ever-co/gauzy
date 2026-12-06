import { AfterViewInit, ChangeDetectorRef, Component, OnInit, ViewChild, ChangeDetectionStrategy } from '@angular/core';
import { NbDialogService } from '@nebular/theme';
import { UntilDestroy, untilDestroyed } from '@ngneat/until-destroy';
import * as moment from 'moment';
import { filter, tap } from 'rxjs/operators';
import { Observable, BehaviorSubject } from 'rxjs';
import { TranslateService } from '@ngx-translate/core';
import {
	IEmployee,
	IGetTimeLogInput,
	IGetTimeLogReportInput,
	IProjectBudgetLimitReport,
	ITimeLog,
	ITimeLogFilters,
	OrganizationProjectBudgetTypeEnum,
	ReportGroupByFilter,
	ReportGroupFilterEnum,
	TimeLogType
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
	/** Who logged time on each project in the range, most time first, by project id. */
	public membersByProject = new Map<string, IEmployee[]>();
	/** The members' read for the rows on screen has answered, or failed: an empty cell then means nobody. */
	public membersLoaded = false;
	private readonly noMembers: IEmployee[] = [];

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
		this.membersByProject = new Map();
		this.membersLoaded = false;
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
			void this.loadMembers(ticket, payloads, this.projects);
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
	 * The people who logged time on a row's project in the range.
	 *
	 * @param row - The report line.
	 */
	membersOf(row: IProjectBudgetLimitReport): IEmployee[] {
		return this.membersByProject.get(row?.project?.id) || this.noMembers;
	}

	/**
	 * Reads who logged time on the report's projects, for its Employees/Teams column: one read for every row, with
	 * the filters the report itself applies (its team filter is not one of them) and breaks left out, as it does.
	 *
	 * @param ticket - The report read these rows came from; a newer one drops this answer.
	 * @param request - The request that produced the rows.
	 * @param rows - The report lines.
	 */
	private async loadMembers(
		ticket: number,
		request: IGetTimeLogReportInput,
		rows: IProjectBudgetLimitReport[]
	): Promise<void> {
		const projectIds = rows.map((row) => row.project?.id).filter(Boolean);
		if (!projectIds.length) {
			this.membersLoaded = true;
			return;
		}

		const { organizationId, tenantId, startDate, endDate, timeZone, employeeIds } = request;
		const logsRequest: IGetTimeLogInput = {
			organizationId,
			tenantId,
			startDate,
			endDate,
			timeZone,
			...(employeeIds?.length ? { employeeIds } : {}),
			projectIds
		};

		try {
			const logs = await this.timesheetService.getTimeLogs(logsRequest, ['employee.user']);
			if (ticket !== this.reportTicket) {
				return;
			}
			this.membersByProject = this.groupMembers(logs || []);
		} catch (error) {
			if (ticket === this.reportTicket) {
				// The column stays empty; the figures beside it are unaffected
				console.error('Error while retrieving the project budget members:', error);
			}
		} finally {
			if (ticket === this.reportTicket) {
				this.membersLoaded = true;
			}
		}
	}

	/**
	 * Each project's members, the one who logged the most time first.
	 *
	 * @param logs - The time logs of the report's projects in the range.
	 */
	private groupMembers(logs: ITimeLog[]): Map<string, IEmployee[]> {
		const totals = new Map<string, Map<string, { employee: IEmployee; duration: number }>>();
		for (const log of logs) {
			if (log.logType === TimeLogType.BREAK || !log.projectId || !log.employee?.id) {
				continue;
			}
			const members = totals.get(log.projectId) || new Map();
			totals.set(log.projectId, members);
			const member = members.get(log.employee.id) || { employee: log.employee, duration: 0 };
			member.duration += log.duration || 0;
			members.set(log.employee.id, member);
		}

		const byProject = new Map<string, IEmployee[]>();
		totals.forEach((members, projectId) => {
			byProject.set(
				projectId,
				[...members.values()].sort((a, b) => b.duration - a.duration).map((member) => member.employee)
			);
		});
		return byProject;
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

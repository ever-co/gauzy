import { AfterViewInit, ChangeDetectorRef, Component, OnInit, ViewChild, ChangeDetectionStrategy } from '@angular/core';
import { NbDialogService } from '@nebular/theme';
import { UntilDestroy, untilDestroyed } from '@ngneat/until-destroy';
import * as moment from 'moment';
import { filter, tap } from 'rxjs/operators';
import { Observable, BehaviorSubject } from 'rxjs';
import { TranslateService } from '@ngx-translate/core';
import {
	IEmployee,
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

/** How much of its budget a project has used: past it, from 80% of it, under that, or no budget set. */
export type BudgetUsageFilter = 'over' | 'near' | 'within' | 'none';

/**
 * The most projects one read of the members names. The API's query parser (qs, `arrayLimit` 20) reads a longer indexed
 * list (`projectIds[0]` to `projectIds[20]`) as an object, which the request validation refuses: "projectIds must be an
 * array" (400). A report of 21 projects or more therefore reads its members in several requests.
 */
export const MEMBERS_READ_PROJECTS = 20;

/** What each member logged on each project: by project id, then by employee id. */
type MemberTotals = Map<string, Map<string, { employee: IEmployee; duration: number }>>;

/** The filters above the table, each with the value it holds. */
export interface IBudgetFilterValues {
	search: string;
	budgetTypeFilter: OrganizationProjectBudgetTypeEnum | null;
	usageFilter: BudgetUsageFilter | null;
	memberFilter: string | null;
}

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
	/** The rows the filters above the table let through, in the report's order. */
	public visibleProjects: IProjectBudgetLimitReport[] = [];
	public filters: ITimeLogFilters;
	/** Who logged time on each project in the range, most time first, by project id. */
	public membersByProject = new Map<string, IEmployee[]>();
	/** The members' read for the rows on screen has answered, or failed: an empty cell then means nobody. */
	public membersLoaded = false;
	/**
	 * The members' read failed. Not the same as nobody: the column and the Member filter then offer to read them again
	 * rather than show every project as having no one.
	 */
	public membersFailed = false;
	private readonly noMembers: IEmployee[] = [];
	/** Everyone who logged time on a project in the report, by name: the Member filter's choices. */
	public memberOptions: IEmployee[] = [];

	// The filters above the table. The report's read takes none of them, so they sort through the rows it brought.
	public search = '';
	public budgetTypeFilter: OrganizationProjectBudgetTypeEnum | null = null;
	public usageFilter: BudgetUsageFilter | null = null;
	public memberFilter: string | null = null;
	/** The share of its budget from which a project counts as near the limit. */
	public readonly nearLimit = 80;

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
		this.memberOptions = [];
		this.membersLoaded = false;
		this.membersFailed = false;
		this.visibleProjects = [];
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
			this.applyFilters();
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

	/** Whether any filter above the table is set. */
	get hasFilters(): boolean {
		return !!this.search.trim() || !!this.budgetTypeFilter || !!this.usageFilter || !!this.memberFilter;
	}

	/**
	 * Sets one of the filters above the table and shows the rows it lets through.
	 *
	 * @param name - The filter.
	 * @param value - Its new value; empty for all.
	 */
	setFilter<K extends keyof IBudgetFilterValues>(name: K, value: IBudgetFilterValues[K]): void {
		const values: IBudgetFilterValues = {
			search: this.search,
			budgetTypeFilter: this.budgetTypeFilter,
			usageFilter: this.usageFilter,
			memberFilter: this.memberFilter
		};
		values[name] = value;
		// An emptied control means all: no text, or no value
		this.search = values.search || '';
		this.budgetTypeFilter = values.budgetTypeFilter || null;
		this.usageFilter = values.usageFilter || null;
		this.memberFilter = values.memberFilter || null;
		this.applyFilters();
	}

	/** Clears every filter above the table. */
	clearFilters(): void {
		this.search = '';
		this.budgetTypeFilter = null;
		this.usageFilter = null;
		this.memberFilter = null;
		this.applyFilters();
	}

	/**
	 * How much of its budget a row's project has used.
	 *
	 * @param row - The report line.
	 */
	usageOf(row: IProjectBudgetLimitReport): BudgetUsageFilter {
		const budget = Number(row?.budget) || 0;
		if (budget <= 0) {
			return 'none';
		}
		if ((Number(row?.spent) || 0) > budget) {
			return 'over';
		}
		return (Number(row?.spentPercentage) || 0) >= this.nearLimit ? 'near' : 'within';
	}

	/**
	 * A member's name, as the Member filter lists it.
	 *
	 * @param employee - The member.
	 */
	memberName(employee: IEmployee): string {
		const user = employee?.user;
		return [user?.firstName, user?.lastName].filter(Boolean).join(' ') || employee?.fullName || user?.email || '';
	}

	/** Shows the rows every filter above the table lets through. */
	private applyFilters(): void {
		const search = this.search.trim().toLocaleLowerCase();
		this.visibleProjects = this.projects.filter((row) => {
			if (search && !(row.project?.name || '').toLocaleLowerCase().includes(search)) {
				return false;
			}
			if (this.budgetTypeFilter && row.budgetType !== this.budgetTypeFilter) {
				return false;
			}
			if (this.usageFilter && this.usageOf(row) !== this.usageFilter) {
				return false;
			}
			if (this.memberFilter && !this.membersOf(row).some((member) => member.id === this.memberFilter)) {
				return false;
			}
			return true;
		});
	}

	/**
	 * Everyone in the projects' member lists once, by name.
	 *
	 * @param byProject - Each project's members.
	 */
	private listMembers(byProject: Map<string, IEmployee[]>): IEmployee[] {
		const members = new Map<string, IEmployee>();
		byProject.forEach((list) => list.forEach((member) => members.set(member.id, member)));
		return [...members.values()].sort((a, b) => this.memberName(a).localeCompare(this.memberName(b)));
	}

	/** Reads the members of the rows on screen again, after that read failed. */
	retryMembers(): void {
		const shown = this.shown;
		if (!shown || !this.membersFailed) {
			return;
		}
		void this.loadMembers(this.reportTicket, shown.request, shown.rows);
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
	 * Reads who logged time on the report's projects, for its Employees/Teams column, with the filters the report
	 * itself applies (its team filter is not one of them) and breaks left out, as it does. The logs that hold no time
	 * slot are asked for too (`includeSlotless`): the budget counts them, so whoever logged only such time is in the
	 * column and in the Member filter.
	 *
	 * The rows are read `MEMBERS_READ_PROJECTS` projects at a time, one request after the other: a longer list of ids is
	 * refused by the API (see the constant), and each answer is bounded by its projects. Each answer is folded into the
	 * members' totals and let go, so the page never holds every time log of the report. Nothing is shown until every
	 * request has answered: half a column would read as projects nobody worked on.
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
		this.membersFailed = false;
		if (!projectIds.length) {
			this.membersLoaded = true;
			return;
		}
		this.membersLoaded = false;

		const { organizationId, tenantId, startDate, endDate, timeZone, employeeIds } = request;
		const logsRequest: IGetTimeLogReportInput = {
			organizationId,
			tenantId,
			startDate,
			endDate,
			timeZone,
			...(employeeIds?.length ? { employeeIds } : {}),
			includeSlotless: true
		};

		try {
			const totals: MemberTotals = new Map();
			for (let from = 0; from < projectIds.length; from += MEMBERS_READ_PROJECTS) {
				const logs = await this.timesheetService.getTimeLogs(
					{ ...logsRequest, projectIds: projectIds.slice(from, from + MEMBERS_READ_PROJECTS) },
					// Only what the column shows: the member and their name
					['employee.user']
				);
				if (ticket !== this.reportTicket) {
					return;
				}
				this.addMemberTotals(totals, logs || []);
			}
			this.membersByProject = this.rankMembers(totals);
			this.memberOptions = this.listMembers(this.membersByProject);
			this.applyFilters();
		} catch (error) {
			if (ticket === this.reportTicket) {
				// Said as a failure with a retry, not as projects nobody worked on; the figures beside it are unaffected
				console.error('Error while retrieving the project budget members:', error);
				this.membersByProject = new Map();
				this.memberOptions = [];
				this.membersFailed = true;
				this.applyFilters();
			}
		} finally {
			if (ticket === this.reportTicket) {
				this.membersLoaded = true;
			}
		}
	}

	/**
	 * Adds the time of some of the report's logs to what each member logged on each project.
	 *
	 * @param totals - The members' totals so far.
	 * @param logs - Time logs of the report's projects in the range.
	 */
	private addMemberTotals(totals: MemberTotals, logs: ITimeLog[]): void {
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
	}

	/**
	 * Each project's members, the one who logged the most time first.
	 *
	 * @param totals - What each member logged on each project.
	 */
	private rankMembers(totals: MemberTotals): Map<string, IEmployee[]> {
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
				// Previous / next step through the rows the filters show, in their order
				rows: this.visibleProjects.length ? this.visibleProjects : shown.rows,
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

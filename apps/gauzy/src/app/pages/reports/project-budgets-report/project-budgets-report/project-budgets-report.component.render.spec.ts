import { ComponentFixture, TestBed } from '@angular/core/testing';
import {
	IEmployee,
	IGetTimeLogReportInput,
	IOrganization,
	IProjectBudgetLimitReport,
	ITimeLog,
	ITimeLogFilters,
	OrganizationProjectBudgetTypeEnum,
	TimeLogType
} from '@gauzy/contracts';
import { DateRangePickerBuilderService, DEFAULT_DATE_PICKER_CONFIG, TimesheetService } from '@gauzy/ui-core/core';
import { ProjectBudgetsReportModule } from '../project-budgets-report.module';
import { ProjectBudgetsReportComponent } from './project-budgets-report.component';

/** Lets the page's reads (promises) answer. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const ADA = { id: 'employee-1', user: { id: 'user-1', firstName: 'Ada', lastName: 'Lovelace' } } as IEmployee;
const GRACE = { id: 'employee-2', user: { id: 'user-2', firstName: 'Grace', lastName: 'Hopper' } } as IEmployee;

const row = (index: number): IProjectBudgetLimitReport =>
	({
		project: { id: `project-${index}`, name: `Project ${index}` },
		budgetType: OrganizationProjectBudgetTypeEnum.HOURS,
		budget: 10,
		spent: 1,
		spentPercentage: 10,
		remainingBudget: 9
	}) as IProjectBudgetLimitReport;
const ROWS = [row(0), row(1)];

/** An hour a member logged on a project. */
const log = (index: number, employee: IEmployee): ITimeLog =>
	({ projectId: `project-${index}`, employee, duration: 3600, logType: TimeLogType.TRACKED }) as ITimeLog;
/** Ada worked on the first project, Grace on the second. */
const LOGS = [log(0, ADA), log(1, GRACE)];

const PAYLOAD = {
	organizationId: 'org-1',
	tenantId: 'tenant-1',
	startDate: '2026-11-01 00:00:00',
	endDate: '2026-11-07 23:59:59',
	timeZone: 'Etc/UTC'
} as IGetTimeLogReportInput;

const MEMBERS_LOADING = 'REPORT_PAGE.PROJECT_BUDGET.FILTERS.MEMBERS_LOADING';
const MEMBERS_FAILED = 'REPORT_PAGE.PROJECT_BUDGET.FILTERS.MEMBERS_FAILED';
const NO_MATCH = 'REPORT_PAGE.PROJECT_BUDGET.FILTERS.NO_MATCH';

/**
 * What the report shows under its filters once the budget read has answered, when a member is chosen in the Member
 * filter. The filter sorts through the rows by who logged time on each project, which is read after the rows (in
 * several requests for a long report): until that answers no row can be shown.
 */
describe('ProjectBudgetsReportComponent (rendered): a member is chosen and the members are being read', () => {
	let component: ProjectBudgetsReportComponent;
	let fixture: ComponentFixture<ProjectBudgetsReportComponent>;
	/** The members' reads that have not answered yet. */
	let membersReads: Array<{ resolve: (logs: ITimeLog[]) => void; reject: (error: unknown) => void }>;

	beforeEach(async () => {
		await TestBed.configureTestingModule({
			// Not standalone: import the NgModule that declares it, for the template's real scope.
			imports: [ProjectBudgetsReportModule],
			teardown: { destroyAfterEach: false }
		}).compileComponents();
	});
	beforeEach(() => {
		// In the app the page's route data sets this before the page renders; the template reads
		// `(datePickerConfig$ | async).isSaveDatePicker`, which is null until something does.
		TestBed.inject(DateRangePickerBuilderService).setDatePickerConfig(DEFAULT_DATE_PICKER_CONFIG);
		const timesheet = TestBed.inject(TimesheetService);
		jest.spyOn(timesheet, 'getProjectBudgetLimit').mockResolvedValue(ROWS as never);
		membersReads = [];
		jest.spyOn(timesheet, 'getTimeLogs').mockImplementation(
			() => new Promise<ITimeLog[]>((resolve, reject) => membersReads.push({ resolve, reject })) as never
		);
		fixture = TestBed.createComponent(ProjectBudgetsReportComponent);
		component = fixture.componentInstance;
		fixture.detectChanges();
	});
	afterEach(() => {
		jest.restoreAllMocks();
		TestBed.resetTestingModule();
	});

	/** Lets the reads under way answer, then draws what they brought. */
	const drawn = async (): Promise<HTMLElement> => {
		await settle();
		fixture.detectChanges();
		return fixture.nativeElement;
	};
	/** Reads the report as the page does when the header selectors or the date range change. */
	const readReport = async (payload: IGetTimeLogReportInput = PAYLOAD) => {
		component.organization = { id: 'org-1', tenantId: 'tenant-1' } as IOrganization;
		component.request = { startDate: '2026-11-01', endDate: '2026-11-07' } as unknown as ITimeLogFilters;
		component.payloads$.next(payload);
		return await drawn();
	};
	/** Answers every members' read under way. */
	const membersAnswer = (logs: ITimeLog[]) => membersReads.splice(0).forEach((read) => read.resolve(logs));
	const membersFail = () => membersReads.splice(0).forEach((read) => read.reject(new Error('down')));

	/** The projects of the rows on screen, by the name their details button reads out. */
	const projectsShown = (element: HTMLElement) =>
		Array.from(element.querySelectorAll('.project-row .view-button')).map((button) =>
			button.getAttribute('aria-label').split(': ').pop()
		);
	/** The message shown in place of the rows, if any. */
	const messageOf = (element: HTMLElement) => element.querySelector('.no-match')?.textContent.trim() ?? null;

	it('shows the rows without waiting for the members when no member is chosen', async () => {
		const element = await readReport();

		expect(membersReads).toHaveLength(1);
		expect(projectsShown(element)).toEqual(['Project 0', 'Project 1']);
		expect(messageOf(element)).toBeNull();
	});

	it('says the members are loading after the date range changed, where the report was blank', async () => {
		// Ada is chosen once the members are read: her project is the only row
		await readReport();
		membersAnswer(LOGS);
		await drawn();
		component.setFilter('memberFilter', ADA.id);
		expect(projectsShown(await drawn())).toEqual(['Project 0']);

		// The date range changes: the budget read answers, the page's spinner stops, the members are read anew
		const element = await readReport({
			...PAYLOAD,
			startDate: '2026-11-08 00:00:00',
			endDate: '2026-11-14 23:59:59'
		});
		expect(component.loading).toBe(false);
		expect(membersReads).toHaveLength(1);

		expect(projectsShown(element)).toEqual([]);
		const loading: HTMLElement = element.querySelector('.members-loading');
		expect(loading).not.toBeNull();
		expect(loading.getAttribute('role')).toBe('status');
		expect(loading.textContent).toContain(MEMBERS_LOADING);
		// Not "No projects match these filters": nobody knows yet
		expect(messageOf(element)).not.toContain(NO_MATCH);

		// The members answer: the message gives way to Ada's project
		membersAnswer(LOGS);
		const answered = await drawn();
		expect(answered.querySelector('.members-loading')).toBeNull();
		expect(projectsShown(answered)).toEqual(['Project 0']);
	});

	it('says nobody matches only once the members are read', async () => {
		component.setFilter('memberFilter', ADA.id);
		const element = await readReport();
		expect(messageOf(element)).toContain(MEMBERS_LOADING);

		// In this range Grace alone logged time
		membersAnswer([log(0, GRACE), log(1, GRACE)]);
		const answered = await drawn();
		expect(answered.querySelector('.members-loading')).toBeNull();
		expect(messageOf(answered)).toContain(NO_MATCH);
		expect(projectsShown(answered)).toEqual([]);
	});

	it('offers to read the members again when the read failed, and says they are loading while it does', async () => {
		const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
		component.setFilter('memberFilter', ADA.id);
		await readReport();
		membersFail();
		const failed = await drawn();
		expect(failed.querySelector('.members-loading')).toBeNull();
		expect(messageOf(failed)).toContain(MEMBERS_FAILED);

		const retry: HTMLButtonElement = failed.querySelector('.no-match button');
		retry.click();
		const retrying = await drawn();
		expect(membersReads).toHaveLength(1);
		expect(messageOf(retrying)).toContain(MEMBERS_LOADING);
		expect(messageOf(retrying)).not.toContain(MEMBERS_FAILED);

		membersAnswer(LOGS);
		expect(projectsShown(await drawn())).toEqual(['Project 0']);
		error.mockRestore();
	});
});

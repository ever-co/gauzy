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
import { TimesheetService } from '@gauzy/ui-core/core';
import { MEMBERS_READ_PROJECTS, ProjectBudgetsReportComponent } from './project-budgets-report.component';
describe('ProjectBudgetsReportComponent', () => {
	let component: ProjectBudgetsReportComponent;
	let fixture: ComponentFixture<ProjectBudgetsReportComponent>;
	beforeEach(async () => {
		await TestBed.configureTestingModule({
			declarations: [ProjectBudgetsReportComponent],
			teardown: { destroyAfterEach: false }
		}).compileComponents();
	});
	beforeEach(() => {
		fixture = TestBed.createComponent(ProjectBudgetsReportComponent);
		component = fixture.componentInstance;
		fixture.detectChanges();
	});
	it('should create', () => {
		expect(component).toBeTruthy();
	});
});

/** Lets the awaited requests inside the component settle. */
const settle = () => new Promise((resolve) => setTimeout(resolve));

/**
 * The report's Employees/Teams column and its Member filter: who logged time on each project of the report in its
 * range, read from the entry list after the rows are shown.
 */
describe('ProjectBudgetsReportComponent: the members of each project', () => {
	let component: ProjectBudgetsReportComponent;
	let getProjectBudgetLimit: jest.Mock;
	let getTimeLogs: jest.Mock;

	const ADA = { id: 'employee-1', user: { firstName: 'Ada', lastName: 'Lovelace' } } as IEmployee;
	const GRACE = { id: 'employee-2', user: { firstName: 'Grace', lastName: 'Hopper' } } as IEmployee;

	const projectId = (index: number) => `project-${index}`;
	const rows = (count: number): IProjectBudgetLimitReport[] =>
		Array.from({ length: count }, (_, index) => ({
			project: { id: projectId(index), name: `Project ${index}` },
			budgetType: OrganizationProjectBudgetTypeEnum.HOURS,
			budget: 10,
			spent: 1,
			spentPercentage: 10,
			remainingBudget: 9
		})) as IProjectBudgetLimitReport[];
	const log = (project: string, employee: IEmployee, duration: number, logType = TimeLogType.TRACKED): ITimeLog =>
		({ projectId: project, employee, duration, logType }) as ITimeLog;

	/** The project ids each members' read named, in the order the reads were made. */
	const projectIdsRead = (): string[][] => getTimeLogs.mock.calls.map(([request]) => request.projectIds);
	/** The members of a project, by first name, in the column's order. */
	const membersOf = (index: number) =>
		component
			.membersOf({ project: { id: projectId(index) } } as IProjectBudgetLimitReport)
			.map((member) => member.user.firstName);

	/** Reads the report as the page does once the header selectors and the filters bar have spoken. */
	const read = async (count: number) => {
		getProjectBudgetLimit.mockResolvedValue(rows(count));
		await component.getProjectBudgetReport();
		await settle();
	};

	beforeEach(async () => {
		getProjectBudgetLimit = jest.fn().mockResolvedValue([]);
		// Each read answers an hour by Ada on every project it names
		getTimeLogs = jest.fn(async (request: IGetTimeLogReportInput) =>
			(request.projectIds as string[]).map((id) => log(id, ADA, 3600))
		);
		await TestBed.configureTestingModule({
			declarations: [ProjectBudgetsReportComponent],
			providers: [{ provide: TimesheetService, useValue: { getProjectBudgetLimit, getTimeLogs } }],
			teardown: { destroyAfterEach: false }
		}).compileComponents();

		component = TestBed.createComponent(ProjectBudgetsReportComponent).componentInstance;
		component.organization = { id: 'org-1', tenantId: 'tenant-1' } as IOrganization;
		component.filters = { timeZone: 'Etc/UTC' };
		component.request = {
			organizationId: 'org-1',
			tenantId: 'tenant-1',
			startDate: '2026-11-01',
			endDate: '2026-11-07',
			employeeIds: [],
			projectIds: []
		} as ITimeLogFilters;
		component.payloads$.next({
			organizationId: 'org-1',
			tenantId: 'tenant-1',
			startDate: '2026-11-01 00:00:00',
			endDate: '2026-11-07 23:59:59',
			timeZone: 'Etc/UTC'
		} as ITimeLogFilters);
	});

	afterEach(() => TestBed.resetTestingModule());

	it('asks for the member and their name only, of the logs without a time slot too, in the report’s range', async () => {
		await read(3);

		expect(getTimeLogs).toHaveBeenCalledTimes(1);
		const [request, relations] = getTimeLogs.mock.calls[0];
		expect(request).toEqual({
			organizationId: 'org-1',
			tenantId: 'tenant-1',
			startDate: '2026-11-01 00:00:00',
			endDate: '2026-11-07 23:59:59',
			timeZone: 'Etc/UTC',
			projectIds: [projectId(0), projectId(1), projectId(2)],
			includeSlotless: true
		});
		expect(relations).toEqual(['employee.user']);
	});

	it('names every project of a report of exactly as many projects as one read may name in one read', async () => {
		await read(MEMBERS_READ_PROJECTS);

		expect(projectIdsRead().map((ids) => ids.length)).toEqual([20]);
		expect(component.membersFailed).toBe(false);
	});

	// The API's query parser reads a list of 21 indexed ids or more as an object, and the request is refused (400):
	// before the reads were split, every row of such a report showed a retry and the Member filter was disabled.
	it.each([
		[21, [20, 1]],
		[40, [20, 20]],
		[45, [20, 20, 5]]
	])('reads the members of a report of %i projects in requests of at most 20 projects', async (count, sizes) => {
		await read(count);

		const read_ = projectIdsRead();
		expect(read_.map((ids) => ids.length)).toEqual(sizes);
		expect(Math.max(...read_.map((ids) => ids.length))).toBeLessThanOrEqual(MEMBERS_READ_PROJECTS);
		// Every project once, none left out and none read twice
		expect(read_.flat()).toEqual(Array.from({ length: count }, (_, index) => projectId(index)));
		// Each request keeps the report's range and asks for the same logs
		for (const [request, relations] of getTimeLogs.mock.calls) {
			expect(request).toEqual(
				expect.objectContaining({ startDate: '2026-11-01 00:00:00', includeSlotless: true })
			);
			expect(relations).toEqual(['employee.user']);
		}

		expect(component.membersFailed).toBe(false);
		expect(component.membersLoaded).toBe(true);
		expect(component.membersByProject.size).toBe(count);
		expect(membersOf(0)).toEqual(['Ada']);
		expect(membersOf(count - 1)).toEqual(['Ada']);
	});

	it('reads one request after the other, and shows nothing until the last has answered', async () => {
		const answers: Array<(logs: ITimeLog[]) => void> = [];
		getTimeLogs.mockImplementation(() => new Promise<ITimeLog[]>((resolve) => answers.push(resolve)));
		getProjectBudgetLimit.mockResolvedValue(rows(21));
		await component.getProjectBudgetReport();
		await settle();

		expect(getTimeLogs).toHaveBeenCalledTimes(1);
		answers[0]([log(projectId(0), ADA, 3600)]);
		await settle();
		expect(getTimeLogs).toHaveBeenCalledTimes(2);
		// Half a column would read as projects nobody worked on
		expect(component.membersLoaded).toBe(false);
		expect(component.membersByProject.size).toBe(0);

		answers[1]([log(projectId(20), GRACE, 1800)]);
		await settle();
		expect(component.membersLoaded).toBe(true);
		expect(membersOf(0)).toEqual(['Ada']);
		expect(membersOf(20)).toEqual(['Grace']);
	});

	it('puts the members of every request in one Member filter, by name, and ranks each project’s by their time', async () => {
		getTimeLogs.mockImplementation(async (request: IGetTimeLogReportInput) => {
			const ids = request.projectIds as string[];
			return ids.includes(projectId(0))
				? [
						log(projectId(0), ADA, 600),
						log(projectId(0), GRACE, 3600),
						log(projectId(0), ADA, 900),
						// A break is never worked time
						log(projectId(0), ADA, 7200, TimeLogType.BREAK)
					]
				: [log(projectId(20), GRACE, 60)];
		});
		await read(21);

		expect(membersOf(0)).toEqual(['Grace', 'Ada']); // 3 600 s against 1 500 s
		expect(membersOf(20)).toEqual(['Grace']);
		expect(component.memberOptions.map((member) => member.user.firstName)).toEqual(['Ada', 'Grace']);

		component.setFilter('memberFilter', ADA.id);
		expect(component.visibleProjects.map((row) => row.project.id)).toEqual([projectId(0)]);
	});

	it('says the members failed, with nothing half-read, when one of the requests fails; Retry reads them all again', async () => {
		const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
		getTimeLogs.mockResolvedValueOnce([log(projectId(0), ADA, 3600)]).mockRejectedValueOnce(new Error('down'));
		await read(21);

		expect(component.membersFailed).toBe(true);
		expect(component.membersLoaded).toBe(true);
		expect(component.membersByProject.size).toBe(0);
		expect(component.memberOptions).toEqual([]);

		getTimeLogs.mockClear();
		component.retryMembers();
		await settle();
		expect(projectIdsRead().map((ids) => ids.length)).toEqual([20, 1]);
		expect(component.membersFailed).toBe(false);
		expect(membersOf(20)).toEqual(['Ada']);
		error.mockRestore();
	});

	it('drops the members of a report that a newer read replaced while they were being read', async () => {
		const answers: Array<(logs: ITimeLog[]) => void> = [];
		getTimeLogs.mockImplementationOnce(() => new Promise<ITimeLog[]>((resolve) => answers.push(resolve)));
		getProjectBudgetLimit.mockResolvedValue(rows(21));
		await component.getProjectBudgetReport();
		await settle();
		expect(getTimeLogs).toHaveBeenCalledTimes(1);

		// The filters changed: a report of one project, whose members answer at once
		await read(1);
		expect(membersOf(0)).toEqual(['Ada']);
		const readsSoFar = getTimeLogs.mock.calls.length;

		// The older report's first request answers late: its second is never made, and nothing of it is shown
		answers[0]([log(projectId(0), GRACE, 3600)]);
		await settle();
		expect(getTimeLogs).toHaveBeenCalledTimes(readsSoFar);
		expect(membersOf(0)).toEqual(['Ada']);
		expect(component.membersByProject.size).toBe(1);
	});
});

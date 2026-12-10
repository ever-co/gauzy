import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NbDialogRef, NbDialogService } from '@nebular/theme';
import { of, throwError } from 'rxjs';
import {
	IEmployee,
	IGetTimeLogReportInput,
	IProjectBudgetLimitReport,
	ITimeLog,
	OrganizationProjectBudgetTypeEnum,
	TimeLogType
} from '@gauzy/contracts';
import { EmployeesService, TimesheetService } from '@gauzy/ui-core/core';
import { ProjectBudgetsReportModule } from '../project-budgets-report.module';
import { ProjectBudgetDetailsComponent } from './project-budget-details.component';

/** Lets the dialog's reads (promises) answer. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const GRACE = { id: 'employee-2', user: { id: 'user-2', firstName: 'Grace', lastName: 'Hopper' } } as IEmployee;

/** An hour on a task, by a member whose rate the list does not bring and whose log stores none. */
const ENTRY = {
	id: 'log-1',
	startedAt: '2026-11-03T09:00:00.000Z',
	stoppedAt: '2026-11-03T10:00:00.000Z',
	duration: 3600,
	logType: TimeLogType.TRACKED,
	task: { id: 'task-1', title: 'Write the report' },
	employee: GRACE,
	employeeId: GRACE.id,
	timeSlots: []
} as unknown as ITimeLog;

describe('ProjectBudgetDetailsComponent (rendered)', () => {
	let fixture: ComponentFixture<ProjectBudgetDetailsComponent>;
	let employees: { getAll: jest.Mock };

	/** Renders the dialog on one project line, with the entry as its only time log. */
	const render = async (row: IProjectBudgetLimitReport) => {
		employees = { getAll: jest.fn(() => of({ items: [{ id: GRACE.id, billRateValue: 30 }], total: 1 })) };
		await TestBed.configureTestingModule({
			// Not standalone: the NgModule that declares it, for the template's real scope.
			imports: [ProjectBudgetsReportModule],
			providers: [{ provide: NbDialogRef, useValue: { close: jest.fn() } }],
			teardown: { destroyAfterEach: false }
		})
			// The dialog provides the members' service itself
			.overrideComponent(ProjectBudgetDetailsComponent, {
				set: { providers: [{ provide: EmployeesService, useValue: employees }] }
			})
			.compileComponents();
		const timesheet = TestBed.inject(TimesheetService);
		jest.spyOn(timesheet, 'getTimeLogs').mockResolvedValue([ENTRY] as never);
		jest.spyOn(timesheet, 'getProjectBudgetLimit').mockResolvedValue([] as never);

		fixture = TestBed.createComponent(ProjectBudgetDetailsComponent);
		const component = fixture.componentInstance;
		component.row = row;
		component.rows = [row];
		component.rangeStart = '2026-11-03';
		component.rangeEnd = '2026-11-03';
		component.request = {
			organizationId: 'org-1',
			tenantId: 'tenant-1',
			timeZone: 'UTC',
			startDate: '2026-11-03 00:00:00',
			endDate: '2026-11-03 23:59:59'
		} as IGetTimeLogReportInput;
		return component;
	};

	/** Lets the reads answer, then draws what they brought. */
	const drawn = async () => {
		fixture.detectChanges();
		await settle();
		fixture.detectChanges();
		return fixture.nativeElement as HTMLElement;
	};

	const hoursLine = {
		project: { id: 'project-1', name: 'Client Portal' },
		budgetType: OrganizationProjectBudgetTypeEnum.HOURS,
		budget: 10,
		spent: 1,
		spentPercentage: 10,
		remainingBudget: 9
	} as IProjectBudgetLimitReport;
	const costLine = {
		...hoursLine,
		budgetType: OrganizationProjectBudgetTypeEnum.COST,
		budget: 1000,
		spent: 30,
		spentPercentage: 3,
		remainingBudget: 970
	} as IProjectBudgetLimitReport;

	afterEach(() => {
		jest.restoreAllMocks();
		TestBed.resetTestingModule();
	});

	it('gives each entry a real button of its own, which the keyboard and a screen reader reach and which opens it', async () => {
		await render(hoursLine);
		const open = jest
			.spyOn(TestBed.inject(NbDialogService), 'open')
			.mockReturnValue({ onClose: of(undefined) } as never);
		const element = await drawn();

		const row: HTMLElement = element.querySelector('.entry-row');
		const button: HTMLButtonElement = row.querySelector('button.entry-open');
		// A native button: in the tab order, activated by Enter and Space, announced as a button with its own name
		expect(button.type).toBe('button');
		expect(button.disabled).toBe(false);
		expect(button.tabIndex).toBe(0);
		expect(button.getAttribute('aria-hidden')).toBeNull();
		expect(button.getAttribute('aria-label')).toContain('Write the report');
		expect(button.getAttribute('aria-label')).toContain('Grace Hopper');
		// The row itself takes no role or tab stop of its own, and the task link is not nested in the button
		expect(row.getAttribute('role')).toBeNull();
		expect(row.getAttribute('tabindex')).toBeNull();
		expect(row.querySelector('a.entity-link')).not.toBeNull();
		expect(button.contains(row.querySelector('a.entity-link'))).toBe(false);

		// Enter or Space on a button is a click, which comes up to the row
		button.click();
		expect(open).toHaveBeenCalledTimes(1);
		expect(open.mock.calls[0][1]).toEqual(expect.objectContaining({ context: { timeLog: ENTRY } }));
	});

	it('draws the costs of a cost budget once the member’s rate is read', async () => {
		await render(costLine);
		const element = await drawn();

		expect(element.querySelector('.costs-note')).toBeNull();
		expect(element.querySelector('.listed-note')).toBeNull();
		const member: HTMLElement = element.querySelector('.bars .bar-value');
		expect(member.textContent).toContain('30.00');
	});

	it('draws time in place of costs, and says why with a Retry, when the member’s rate could not be read', async () => {
		const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
		const component = await render(costLine);
		employees.getAll.mockReturnValue(throwError(() => ({ status: 403 })));
		const element = await drawn();

		const note: HTMLElement = element.querySelector('.costs-note');
		expect(note).not.toBeNull();
		expect(note.getAttribute('role')).toBe('status');
		const retry: HTMLButtonElement = note.querySelector('button');
		expect(retry).not.toBeNull();

		// The breakdown states the hour as time: no amount of money anywhere in it
		const breakdown: HTMLElement = element.querySelector('.breakdown');
		const member: HTMLElement = breakdown.querySelector('.bars .bar-value');
		expect(member.textContent).toContain('01:00:00');
		expect(breakdown.textContent).not.toMatch(/\$|USD|\d\.\d{2}\b/);
		expect(breakdown.querySelector('.panel-caption')?.textContent ?? '').not.toContain('COST_NOTE');
		// The headline is the report's own figure and stays
		expect(element.querySelector('.summary-value--hero').textContent).toContain('30.00');

		// Retry reads the rates again and the costs come back
		employees.getAll.mockReturnValue(of({ items: [{ id: GRACE.id, billRateValue: 30 }], total: 1 }));
		retry.click();
		const again = await drawn();
		expect(component.costsUnavailable).toBe(false);
		expect(again.querySelector('.costs-note')).toBeNull();
		expect(again.querySelector('.bars .bar-value').textContent).toContain('30.00');
		error.mockRestore();
	});

	it('says in one line when the entries add up to less than the report’s Spent', async () => {
		await render({ ...hoursLine, spent: 5, spentPercentage: 50, remainingBudget: 5 });
		const element = await drawn();

		const note: HTMLElement = element.querySelector('.listed-note');
		expect(note).not.toBeNull();
		expect(note.getAttribute('role')).toBe('status');
	});

	it('says it for a cost budget too, once the costs are known', async () => {
		// The entry costs 30; the report counts 200
		await render({ ...costLine, spent: 200, spentPercentage: 20, remainingBudget: 800 });
		const element = await drawn();

		expect(element.querySelector('.costs-note')).toBeNull();
		expect(element.querySelector('.listed-note')).not.toBeNull();
	});
});

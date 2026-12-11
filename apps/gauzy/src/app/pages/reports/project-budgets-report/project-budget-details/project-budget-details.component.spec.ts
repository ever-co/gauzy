import { ChangeDetectorRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { NbDialogRef, NbDialogService } from '@nebular/theme';
import { TranslateService } from '@ngx-translate/core';
import { of, Subject, throwError } from 'rxjs';
import {
	IEmployee,
	IGetTimeLogReportInput,
	IOrganization,
	IProjectBudgetLimitReport,
	ITimeLog,
	OrganizationProjectBudgetTypeEnum,
	TimeLogType
} from '@gauzy/contracts';
import { EmployeesService, Store, TimesheetService } from '@gauzy/ui-core/core';
import {
	ITimeLimitPrintDocument,
	printTimeLimitDetails
} from '../../time-limit-report/time-limit-details/time-limit-details-print';
import { ProjectBudgetDetailsComponent } from './project-budget-details.component';

// The PDF is a print dialog on a hidden frame: the specs read the document it would print instead
jest.mock('../../time-limit-report/time-limit-details/time-limit-details-print', () => ({
	printTimeLimitDetails: jest.fn()
}));

const PORTAL = { id: 'project-1', name: 'Client Portal' };
const OTHER = { id: 'project-2', name: 'Other' };
const ADA = { id: 'employee-1', user: { name: 'Ada' } } as IEmployee;
const GRACE = { id: 'employee-2', user: { name: 'Grace' } } as IEmployee;

const { COST, HOURS } = OrganizationProjectBudgetTypeEnum;

/** A report line: the budget, and what the report counts as spent of it. */
const line = (
	budgetType: OrganizationProjectBudgetTypeEnum,
	spent: number,
	project = PORTAL
): IProjectBudgetLimitReport =>
	({
		project,
		budgetType,
		budget: 1000,
		spent,
		spentPercentage: spent / 10,
		remainingBudget: 1000 - spent
	}) as IProjectBudgetLimitReport;

/** One hour by a member, as the entry list answers it through TypeORM: the member comes without their rate. */
const log = (id: string, employee: IEmployee, rates: Partial<ITimeLog> = {}): ITimeLog =>
	({
		id,
		startedAt: `2026-11-03T${id === 'first' ? '09' : '11'}:00:00.000Z`,
		stoppedAt: `2026-11-03T${id === 'first' ? '10' : '12'}:00:00.000Z`,
		duration: 3600,
		logType: TimeLogType.TRACKED,
		employee,
		employeeId: employee.id,
		timeSlots: [{ overall: 300, duration: 600 }],
		...rates
	}) as unknown as ITimeLog;

/** A log that stores the rate that prices it. */
const stored = (billRateValue: number): Partial<ITimeLog> => ({ ratesStored: true, billRateValue });

/** Lets the dialog's reads (promises) answer. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('ProjectBudgetDetailsComponent', () => {
	interface IBuildOptions {
		rows?: IProjectBudgetLimitReport[];
		logs?: ITimeLog[];
		organization?: Partial<IOrganization>;
	}

	const build = ({ rows = [line(COST, 80)], logs = [], organization = {} }: IBuildOptions = {}) => {
		const dialogRef = { close: jest.fn() };
		const entryDialogs: Subject<unknown>[] = [];
		const entryClosed = (result: unknown) => entryDialogs[entryDialogs.length - 1].next(result);
		const dialogService = {
			open: jest.fn(() => {
				entryDialogs.push(new Subject<unknown>());
				return { onClose: entryDialogs[entryDialogs.length - 1].asObservable() };
			})
		};
		const timesheet = {
			getTimeLogs: jest.fn(async (): Promise<ITimeLog[]> => logs),
			getProjectBudgetLimit: jest.fn(async (): Promise<IProjectBudgetLimitReport[]> => [])
		};
		// The members' read: everyone active in the organization, with their own billing rate
		const employees = {
			getAll: jest.fn(() => of({ items: [] as Partial<IEmployee>[], total: 0 }))
		};
		TestBed.configureTestingModule({
			providers: [
				{ provide: NbDialogRef, useValue: dialogRef },
				{ provide: NbDialogService, useValue: dialogService },
				{ provide: TimesheetService, useValue: timesheet },
				{ provide: EmployeesService, useValue: employees },
				{
					provide: TranslateService,
					useValue: { instant: (key: string) => key, getCurrentLang: () => 'en' }
				},
				{
					provide: Store,
					useValue: { selectedOrganization: { id: 'org-1', name: 'Org', currency: 'USD', ...organization } }
				},
				{ provide: ChangeDetectorRef, useValue: { markForCheck: jest.fn() } }
			]
		});
		const component = TestBed.runInInjectionContext(() => new ProjectBudgetDetailsComponent());
		component.row = rows[0];
		component.rows = rows;
		component.rangeStart = '2026-11-01';
		component.rangeEnd = '2026-11-07';
		component.request = {
			organizationId: 'org-1',
			tenantId: 'tenant-1',
			timeZone: 'UTC',
			startDate: '2026-11-01 00:00:00',
			endDate: '2026-11-07 23:59:59'
		} as IGetTimeLogReportInput;
		return { component, dialogRef, entryClosed, timesheet, employees };
	};

	/** The document the last PDF would print. */
	const printed = (): ITimeLimitPrintDocument => {
		const calls = (printTimeLimitDetails as jest.Mock).mock.calls;
		return calls[calls.length - 1][0];
	};
	const columnsOf = (pdf: ITimeLimitPrintDocument) =>
		pdf.tables.flatMap((table) => table.columns.map((column) => column.label));

	const COST_COLUMN = 'REPORT_PAGE.PROJECT_BUDGET.DETAILS.COST';
	const COSTS_UNAVAILABLE = 'REPORT_PAGE.PROJECT_BUDGET.DETAILS.COSTS_UNAVAILABLE';
	const LISTED_LESS_THAN_SPENT = 'REPORT_PAGE.PROJECT_BUDGET.DETAILS.LISTED_LESS_THAN_SPENT';

	afterEach(() => {
		TestBed.resetTestingModule();
		jest.clearAllMocks();
	});

	describe('the entries it reads', () => {
		it('asks the list for the logs without a time slot too, which the budget counts', async () => {
			const { component, timesheet } = build({ rows: [line(HOURS, 2)] });
			component.ngOnInit();
			await settle();

			expect(timesheet.getTimeLogs).toHaveBeenCalledWith(
				expect.objectContaining({ projectIds: [PORTAL.id], includeSlotless: true }),
				expect.arrayContaining(['employee.user', 'timeSlots'])
			);
		});

		it('lists an imported entry without slots among the entries, its member and the totals, with no activity', async () => {
			const imported = log('second', GRACE, { timeSlots: [], logType: TimeLogType.MANUAL });
			const { component } = build({ rows: [line(HOURS, 2)], logs: [log('first', ADA), imported] });
			component.ngOnInit();
			await settle();

			expect(component.entries.map((entry) => entry.id)).toEqual(['first', 'second']);
			expect(component.entryCount).toBe(2);
			expect(component.totalDuration).toBe(7200);
			expect(component.members.map((member) => member.id).sort()).toEqual([ADA.id, GRACE.id]);
			expect(component.activityOf(imported)).toBeNull();
			expect(component.activity).toBe(50); // Ada's slot alone: an entry without slots weighs nothing in it
			expect(component.listsLessThanSpent).toBe(false);
		});
	});

	describe('the costs of a cost budget', () => {
		it('prices an entry that stores no rate at its member’s own, read from the members once', async () => {
			const { component, employees } = build({
				rows: [line(COST, 80), line(COST, 0, OTHER)],
				logs: [log('first', ADA, stored(50)), log('second', GRACE)]
			});
			employees.getAll.mockReturnValue(
				of({
					items: [
						{ id: GRACE.id, billRateValue: 30 },
						{ id: ADA.id, billRateValue: 75 }
					],
					total: 2
				})
			);
			component.ngOnInit();
			await settle();

			expect(component.costsUnavailable).toBe(false);
			expect(component.showsCost).toBe(true);
			expect(component.totalCost).toBe(80); // Ada at the 50 her entry stores, Grace at her own 30
			expect(component.members.map((member) => [member.id, member.cost])).toEqual([
				[ADA.id, 50],
				[GRACE.id, 30]
			]);
			expect(component.listsLessThanSpent).toBe(false);

			component.stepProject(1);
			await settle();
			expect(employees.getAll).toHaveBeenCalledTimes(1);
		});

		it('reads no members when every entry stores its rate', async () => {
			const { component, employees } = build({
				logs: [log('first', ADA, stored(50)), log('second', GRACE, stored(30))]
			});
			component.ngOnInit();
			await settle();

			expect(employees.getAll).not.toHaveBeenCalled();
			expect(component.costsUnavailable).toBe(false);
			expect(component.totalCost).toBe(80);
		});

		it('prices a member who has no rate of their own at the organization’s default rate, as the report does', async () => {
			const { component, employees } = build({
				rows: [line(COST, 70)],
				logs: [log('first', ADA, stored(50)), log('second', GRACE)],
				organization: { defaultBillRateValue: 20 }
			});
			// A member nobody set a rate for is stored with 0
			employees.getAll.mockReturnValue(of({ items: [{ id: GRACE.id, billRateValue: 0 }], total: 1 }));
			component.ngOnInit();
			await settle();

			expect(component.costsUnavailable).toBe(false);
			expect(component.totalCost).toBe(70);
		});

		describe('when the members’ rates could not be read', () => {
			const refused = () => throwError(() => ({ status: 403 }));
			let error: jest.SpyInstance;

			beforeEach(() => {
				error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
			});
			afterEach(() => error.mockRestore());

			it('shows no cost at all, never one at the default rate or at zero: the breakdown measures time', async () => {
				const { component, employees } = build({
					logs: [log('first', ADA, stored(50)), log('second', GRACE)],
					// The rate a silent fallback would have priced Grace's hour at
					organization: { defaultBillRateValue: 20 }
				});
				employees.getAll.mockReturnValue(refused());
				component.ngOnInit();
				await settle();

				expect(component.costsUnavailable).toBe(true);
				expect(component.showsCost).toBe(false);
				expect(component.totalCost).toBe(0);
				expect(component.members.map((member) => member.cost)).toEqual([0, 0]);
				expect(component.tasks.map((task) => task.cost)).toEqual([0]);
				expect(component.periods.every((period) => period.cost === 0)).toBe(true);
				// The bars and the shares measure the time each member logged: an hour each
				expect(component.measureTotal).toBe(7200);
				expect(component.members.map((member) => member.share)).toEqual([50, 50]);
				expect(component.measureOf(component.members[0])).toBe(3600);
				// The time, the entries and the activity are right without the rates: the breakdown did not fail
				expect(component.failed).toBe(false);
				expect(component.loading).toBe(false);
				expect(component.entryCount).toBe(2);
				expect(component.totalDuration).toBe(7200);
				// Nothing to compare the report's spent amount with
				expect(component.listsLessThanSpent).toBe(false);
			});

			it('prints a PDF without costs that says they are missing, the headline figures as the report states them', async () => {
				const { component, employees } = build({ logs: [log('first', ADA, stored(50)), log('second', GRACE)] });
				employees.getAll.mockReturnValue(refused());
				component.ngOnInit();
				await settle();

				expect(component.exportReady).toBe(true);
				component.downloadPdf();

				const pdf = printed();
				expect(columnsOf(pdf)).not.toContain(COST_COLUMN);
				expect(pdf.notes).toContain(COSTS_UNAVAILABLE);
				expect(pdf.tables[0].caption).toBeNull(); // no "at the rate stored on each entry" over a table without costs
				expect(pdf.tables[0].rows[0]).toHaveLength(3); // member, duration, share
				expect(pdf.figures.map((figure) => figure.label)).toContain('REPORT_PAGE.SPENT');
			});

			it('leaves the rates unread, so the next load reads them again and prices the entries', async () => {
				const { component, employees } = build({
					rows: [line(COST, 80), line(COST, 80, OTHER)],
					logs: [log('first', ADA, stored(50)), log('second', GRACE)]
				});
				employees.getAll
					.mockReturnValueOnce(refused())
					.mockReturnValue(of({ items: [{ id: GRACE.id, billRateValue: 30 }], total: 1 }));
				component.ngOnInit();
				await settle();
				expect(component.costsUnavailable).toBe(true);
				expect(employees.getAll).toHaveBeenCalledTimes(1);

				// Any next load: here, stepping to the next project
				component.stepProject(1);
				await settle();

				expect(employees.getAll).toHaveBeenCalledTimes(2);
				expect(component.costsUnavailable).toBe(false);
				expect(component.totalCost).toBe(80);
			});

			it('reads them again from the note’s Retry', async () => {
				const { component, employees, timesheet } = build({
					logs: [log('first', ADA, stored(50)), log('second', GRACE)]
				});
				employees.getAll
					.mockReturnValueOnce(refused())
					.mockReturnValue(of({ items: [{ id: GRACE.id, billRateValue: 30 }], total: 1 }));
				component.ngOnInit();
				await settle();
				expect(component.costsUnavailable).toBe(true);

				component.retryCosts();
				expect(component.costsUnavailable).toBe(false); // nothing is claimed while it loads
				expect(component.loading).toBe(true);
				await settle();

				expect(timesheet.getTimeLogs).toHaveBeenCalledTimes(2);
				expect(employees.getAll).toHaveBeenCalledTimes(2);
				expect(component.costsUnavailable).toBe(false);
				expect(component.totalCost).toBe(80);
			});

			it('keeps failing honestly while the read keeps failing', async () => {
				const { component, employees } = build({ logs: [log('second', GRACE)] });
				employees.getAll.mockReturnValue(refused());
				component.ngOnInit();
				await settle();
				component.retryCosts();
				await settle();

				expect(employees.getAll).toHaveBeenCalledTimes(2);
				expect(component.costsUnavailable).toBe(true);
				expect(component.totalCost).toBe(0);
			});
		});

		it('shows no cost when the members’ read left out a member whose rate prices an entry', async () => {
			// The members' read lists the active ones: Grace, no longer active, is not in it, and her rate is unknown
			const { component, employees } = build({
				logs: [log('first', ADA), log('second', GRACE)],
				organization: { defaultBillRateValue: 20 }
			});
			employees.getAll.mockReturnValue(of({ items: [{ id: ADA.id, billRateValue: 50 }], total: 1 }));
			component.ngOnInit();
			await settle();

			expect(component.costsUnavailable).toBe(true);
			expect(component.totalCost).toBe(0);
		});

		it('prices every entry when the list brings each member’s rate itself, with no members’ read', async () => {
			// As the list answers through MikroORM: the member whole, their rate included
			const { component, employees } = build({
				logs: [log('first', { ...ADA, billRateValue: 50 }), log('second', { ...GRACE, billRateValue: 30 })]
			});
			component.ngOnInit();
			await settle();

			expect(employees.getAll).not.toHaveBeenCalled();
			expect(component.costsUnavailable).toBe(false);
			expect(component.totalCost).toBe(80);
		});
	});

	describe('an hours budget', () => {
		it('reads no rates and lacks no cost, whatever the entries store', async () => {
			const { component, employees } = build({
				rows: [line(HOURS, 2)],
				logs: [log('first', ADA), log('second', GRACE)]
			});
			employees.getAll.mockReturnValue(throwError(() => ({ status: 403 })));
			component.ngOnInit();
			await settle();

			expect(employees.getAll).not.toHaveBeenCalled();
			expect(component.costsUnavailable).toBe(false);
			expect(component.showsCost).toBe(false);
			expect(component.measureTotal).toBe(7200);
		});
	});

	describe('when the entries add up to less than the report’s Spent', () => {
		it('says so for an hours budget, on screen and in the PDF', async () => {
			// The report counts five hours; the entries the caller may list for the range hold two
			const { component } = build({ rows: [line(HOURS, 5)], logs: [log('first', ADA), log('second', GRACE)] });
			component.ngOnInit();
			expect(component.listsLessThanSpent).toBe(false); // not while the entries are being read
			await settle();

			expect(component.listedAmount).toBe(2);
			expect(component.listsLessThanSpent).toBe(true);

			component.downloadPdf();
			expect(printed().notes).toContain(LISTED_LESS_THAN_SPENT);
		});

		it('says so for a cost budget whose costs are known', async () => {
			const { component } = build({ rows: [line(COST, 200)], logs: [log('first', ADA, stored(50))] });
			component.ngOnInit();
			await settle();

			expect(component.listedAmount).toBe(50);
			expect(component.listsLessThanSpent).toBe(true);
		});

		it('says nothing when they add up to it, give or take the report’s rounding', async () => {
			// 3 700 s is 1.0277… hours, which the report states as 1.03
			const { component } = build({ rows: [line(HOURS, 1.03)], logs: [log('first', ADA, { duration: 3700 })] });
			component.ngOnInit();
			await settle();

			expect(component.listsLessThanSpent).toBe(false);
			component.downloadPdf();
			expect(printed().notes).not.toContain(LISTED_LESS_THAN_SPENT);
		});

		it('says nothing when the entries hold more than the line read earlier, as a running timer does', async () => {
			const { component } = build({ rows: [line(HOURS, 1)], logs: [log('first', ADA), log('second', GRACE)] });
			component.ngOnInit();
			await settle();

			expect(component.listsLessThanSpent).toBe(false);
		});

		it('says nothing when the entries could not be read', async () => {
			const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
			const { component, timesheet } = build({ rows: [line(HOURS, 5)] });
			timesheet.getTimeLogs.mockRejectedValue(new Error('down'));
			component.ngOnInit();
			await settle();

			expect(component.failed).toBe(true);
			expect(component.listsLessThanSpent).toBe(false);
			error.mockRestore();
		});
	});
});

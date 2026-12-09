import { TestBed } from '@angular/core/testing';
import { NbDialogRef } from '@nebular/theme';
import { IEmployee, IGetTimeLimitReportInput, ITimeLog, TimeLogType } from '@gauzy/contracts';
import { TimesheetService } from '@gauzy/ui-core/core';
import { TimeLimitReportModule } from '../time-limit-report.module';
import { TimeLimitDetailsComponent } from './time-limit-details.component';

/** Lets the dialog's reads (promises) answer. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('TimeLimitDetailsComponent (rendered)', () => {
	afterEach(() => TestBed.resetTestingModule());

	it('gives each entry a button of its own, named by its time and task, beside its task link', async () => {
		await TestBed.configureTestingModule({
			// Not standalone: the NgModule that declares it, for the template's real scope.
			imports: [TimeLimitReportModule],
			providers: [{ provide: NbDialogRef, useValue: { close: jest.fn() } }],
			teardown: { destroyAfterEach: false }
		}).compileComponents();
		const entry = {
			id: 'log-1',
			startedAt: '2026-11-03T09:00:00.000Z',
			stoppedAt: '2026-11-03T10:00:00.000Z',
			duration: 3600,
			logType: TimeLogType.TRACKED,
			task: { id: 'task-1', title: 'Write the report' },
			timeSlots: []
		} as unknown as ITimeLog;
		const timesheet = TestBed.inject(TimesheetService);
		jest.spyOn(timesheet, 'getTimeLogs').mockResolvedValue([entry] as never);
		jest.spyOn(timesheet, 'getTimeLimit').mockResolvedValue([] as never);

		const fixture = TestBed.createComponent(TimeLimitDetailsComponent);
		const component = fixture.componentInstance;
		component.row = {
			employee: { id: 'employee-1' } as IEmployee,
			duration: 3600,
			durationPercentage: 0,
			limit: 8
		};
		component.date = '2026-11-03';
		component.duration = 'day';
		component.rangeStart = '2026-11-03';
		component.rangeEnd = '2026-11-03';
		component.request = {
			timeZone: 'UTC',
			startDate: '2026-11-03 00:00:00',
			endDate: '2026-11-03 23:59:59'
		} as IGetTimeLimitReportInput;
		fixture.detectChanges();
		await settle();
		fixture.detectChanges();

		const row: HTMLElement = fixture.nativeElement.querySelector('.entry-row');
		const button: HTMLButtonElement = row.querySelector('button.entry-open');
		expect(row.getAttribute('role')).toBeNull();
		expect(button.getAttribute('aria-label')).toContain('Write the report');
		expect(row.querySelector('a.entity-link')).not.toBeNull();
		expect(button.contains(row.querySelector('a.entity-link'))).toBe(false);
	});
});

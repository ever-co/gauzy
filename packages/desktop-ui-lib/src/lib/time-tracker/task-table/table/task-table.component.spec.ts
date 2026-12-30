import { ComponentFixture, TestBed } from '@angular/core/testing';
import { TaskTableComponent } from './task-table.component';
import { ITask, IUser } from '@gauzy/contracts';
import { Store } from '../../../services';
import { TaskSelectorQuery } from '../../../shared/features/task-selector/+state/task-selector.query';
import { TaskSelectorStore } from '../../../shared/features/task-selector/+state/task-selector.store';
import { TaskTableQuery } from '../+state/task-table.query';
describe('TaskTableComponent', () => {
	let component: TaskTableComponent;
	let fixture: ComponentFixture<TaskTableComponent>;
	beforeEach(async () => {
		await TestBed.configureTestingModule({
			imports: [TaskTableComponent]
		}).compileComponents();
		// The task table only builds its data source for a signed-in employee in an organization, which the
		// time tracker always has; a bare store has none, and `loading$` was read from a missing source.
		const store = TestBed.inject(Store);
		store.tenantId = 'tenant-1';
		store.organizationId = 'organization-1';
		store.user = { id: 'user-1', employee: { id: 'employee-1' } } as IUser;
		fixture = TestBed.createComponent(TaskTableComponent);
		component = fixture.componentInstance;
		fixture.detectChanges();
	});
	it('should create', () => {
		expect(component).toBeTruthy();
	});
	it("keeps a selected row for the table's actions and leaves the timer's task as it was", () => {
		const timerTask = { id: 'task-timer', title: 'Timer task' } as ITask;
		const row = { id: 'task-row', title: 'Not in the timer list' } as ITask;
		TestBed.inject(TaskSelectorStore).update({ selected: timerTask });
		const timer = TestBed.inject(TaskSelectorQuery);
		const table = TestBed.inject(TaskTableQuery);

		component.handleRowSelection({ isSelected: true, data: row });
		expect(table.selected).toBe(row);
		expect(timer.selected).toBe(timerTask);

		component.handleRowSelection({ isSelected: false, data: row });
		expect(table.selected).toBeNull();
		expect(timer.selected).toBe(timerTask);
	});

	it("follows the timer's task: a row selected before is not kept when the timer's task changes", () => {
		const row = { id: 'task-row', title: 'Selected in the table' } as ITask;
		const table = TestBed.inject(TaskTableQuery);
		component.handleRowSelection({ isSelected: true, data: row });

		const timerTask = { id: 'task-other', title: 'Not in the table' } as ITask;
		TestBed.inject(TaskSelectorStore).update({ selected: timerTask });

		expect(table.selected).toBeNull();
	});

	it("marks the table for check when the timer's task changes, so the highlighted row follows", () => {
		const markForCheck = jest.spyOn(component['changeDetectorRef'], 'markForCheck');

		const timerTask = { id: 'task-other', title: 'Not in the table' } as ITask;
		TestBed.inject(TaskSelectorStore).update({ selected: timerTask });

		expect(markForCheck).toHaveBeenCalled();
	});
});

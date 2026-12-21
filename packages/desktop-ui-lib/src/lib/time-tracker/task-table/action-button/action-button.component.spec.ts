import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ITask } from '@gauzy/contracts';
import { firstValueFrom } from 'rxjs';
import { TaskTableStore } from '../+state/task-table.store';
import { ActionButtonComponent } from './action-button.component';
describe('ActionButtonComponent', () => {
	let component: ActionButtonComponent;
	let fixture: ComponentFixture<ActionButtonComponent>;
	beforeEach(async () => {
		await TestBed.configureTestingModule({
			imports: [ActionButtonComponent]
		}).compileComponents();
		fixture = TestBed.createComponent(ActionButtonComponent);
		component = fixture.componentInstance;
		fixture.detectChanges();
	});
	it('should create', () => {
		expect(component).toBeTruthy();
	});
	it('acts on the row selected in the table', async () => {
		const row = { id: 'task-row', title: 'Row' } as ITask;
		TestBed.inject(TaskTableStore).update({ selected: row });

		await expect(firstValueFrom(component.task$)).resolves.toBe(row);
	});
});

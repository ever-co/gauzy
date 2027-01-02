import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { SelectComponent } from '../../components/ui/select/select.component';
import { TaskSelectorService } from './+state/task-selector.service';
import { TaskSelectorComponent } from './task-selector.component';
describe('TaskSelectorComponent', () => {
	let component: TaskSelectorComponent;
	let fixture: ComponentFixture<TaskSelectorComponent>;
	beforeEach(async () => {
		await TestBed.configureTestingModule({
			imports: [TaskSelectorComponent]
		});
		fixture = TestBed.createComponent(TaskSelectorComponent);
		component = fixture.componentInstance;
		fixture.detectChanges();
	});
	it('should create', () => {
		expect(component).toBeTruthy();
	});

	it('reads its list again in the background when it opens and when the window gains focus', () => {
		const refresh = jest.spyOn(TestBed.inject(TaskSelectorService), 'refreshInBackground').mockImplementation();

		fixture.debugElement.query(By.directive(SelectComponent)).componentInstance.opened.emit();
		expect(refresh).toHaveBeenCalledTimes(1);

		window.dispatchEvent(new FocusEvent('focus'));
		expect(refresh).toHaveBeenCalledTimes(2);

		fixture.destroy();
		window.dispatchEvent(new FocusEvent('focus'));
		expect(refresh).toHaveBeenCalledTimes(2);
	});

	it('ends what a search or a dialog narrowed the list to when it goes away', () => {
		const end = jest.spyOn(TestBed.inject(TaskSelectorService), 'endNarrowing');
		fixture.destroy();

		expect(end).toHaveBeenCalledTimes(1);
	});
});

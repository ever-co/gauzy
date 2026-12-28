import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { SelectComponent } from '../../components/ui/select/select.component';
import { ProjectSelectorService } from './+state/project-selector.service';
import { ProjectSelectorComponent } from './project-selector.component';
describe('ProjectSelectorComponent', () => {
	let component: ProjectSelectorComponent;
	let fixture: ComponentFixture<ProjectSelectorComponent>;
	beforeEach(async () => {
		await TestBed.configureTestingModule({
			imports: [ProjectSelectorComponent]
		});
		fixture = TestBed.createComponent(ProjectSelectorComponent);
		component = fixture.componentInstance;
		fixture.detectChanges();
	});
	it('should create', () => {
		expect(component).toBeTruthy();
	});

	it('reads its list again in the background when it opens and when the window gains focus', () => {
		const refresh = jest.spyOn(TestBed.inject(ProjectSelectorService), 'refreshInBackground').mockImplementation();

		fixture.debugElement.query(By.directive(SelectComponent)).componentInstance.opened.emit();
		expect(refresh).toHaveBeenCalledTimes(1);

		window.dispatchEvent(new FocusEvent('focus'));
		expect(refresh).toHaveBeenCalledTimes(2);

		fixture.destroy();
		window.dispatchEvent(new FocusEvent('focus'));
		expect(refresh).toHaveBeenCalledTimes(2);
	});

	it('ends what a search or a dialog narrowed the list to when it goes away', () => {
		const end = jest.spyOn(TestBed.inject(ProjectSelectorService), 'endNarrowing');
		fixture.destroy();

		expect(end).toHaveBeenCalledTimes(1);
	});
});

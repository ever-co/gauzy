import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NoteComponent } from './note.component';
describe('NoteComponent', () => {
	let component: NoteComponent;
	let fixture: ComponentFixture<NoteComponent>;
	beforeEach(async () => {
		await TestBed.configureTestingModule({
			imports: [NoteComponent]
		}).compileComponents();
		fixture = TestBed.createComponent(NoteComponent);
		component = fixture.componentInstance;
		fixture.detectChanges();
	});
	it('should create', () => {
		expect(component).toBeTruthy();
	});

	it('should update store without throwing when change() is called before ControlValueAccessor callbacks are registered', () => {
		const electronSpy = jest.spyOn(component['electronService'], 'update').mockImplementation(() => {});
		const storeSpy = jest.spyOn(component.noteSelectorStore, 'update').mockImplementation(() => {});

		expect(() => component.change('draft note')).not.toThrow();
		expect(electronSpy).toHaveBeenCalledWith({ note: 'draft note' });
		expect(storeSpy).toHaveBeenCalledWith({ note: 'draft note' });
	});

	it('should invoke registered onChange and onTouched callbacks when change() is called', () => {
		const onChangeSpy = jest.fn();
		const onTouchedSpy = jest.fn();
		jest.spyOn(component['electronService'], 'update').mockImplementation(() => {});
		jest.spyOn(component.noteSelectorStore, 'update').mockImplementation(() => {});

		component.registerOnChange(onChangeSpy);
		component.registerOnTouched(onTouchedSpy);
		component.change('saved note');

		expect(onChangeSpy).toHaveBeenCalledWith('saved note');
		expect(onTouchedSpy).toHaveBeenCalledTimes(1);
	});
});

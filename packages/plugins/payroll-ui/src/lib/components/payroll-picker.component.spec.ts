import { fakeAsync, TestBed, tick } from '@angular/core/testing';
import { NbOverlayContainerAdapter } from '@nebular/theme';
import { PayrollPickerComponent } from './payroll-picker.component';

describe('PayrollPickerComponent', () => {
	const choices = [
		{ value: 'e1', label: 'Ada Keller' },
		{ value: 'e2', label: 'Bruno Costa' }
	];

	function render(value: string | null = null, given = choices) {
		// The app's layout is where Nebular opens the list; here the page itself stands in for it.
		TestBed.inject(NbOverlayContainerAdapter).setContainer(document.body);
		const fixture = TestBed.createComponent(PayrollPickerComponent);
		fixture.componentRef.setInput('choices', given);
		fixture.componentRef.setInput('value', value);
		const picked: (string | null)[] = [];
		fixture.componentInstance.valueChange.subscribe((id) => picked.push(id));
		fixture.detectChanges();
		const input = fixture.nativeElement.querySelector('input') as HTMLInputElement;
		const write = (text: string) => {
			input.value = text;
			input.dispatchEvent(new Event('input'));
			fixture.detectChanges();
		};
		const leave = () => {
			input.dispatchEvent(new Event('blur'));
			tick(200);
			fixture.detectChanges();
		};
		return { fixture, picker: fixture.componentInstance, input, picked, write, leave };
	}

	it('shows the chosen row, or what the page knows of it while the list is not there', () => {
		expect(render('e1').input.value).toBe('Ada Keller');
		const { fixture, input } = render('e9', []);
		fixture.componentRef.setInput('fallback', 'Name not available');
		fixture.detectChanges();
		expect(input.value).toBe('Name not available');
	});

	it('narrows the list while the user types, and tells what was picked', () => {
		const { picked, write } = render();
		write('bruno');
		const options = Array.from(document.querySelectorAll<HTMLElement>('nb-option'));
		expect(options.map((option) => option.textContent?.trim())).toEqual(['Bruno Costa']);
		options[0].click();
		expect(picked).toEqual(['e2']);
	});

	it('clears the choice when the field is emptied', fakeAsync(() => {
		const { picked, write, leave } = render('e1');
		write('');
		leave();
		expect(picked).toEqual([null]);
	}));

	it('puts the choice back when the text names no row', fakeAsync(() => {
		const { input, picked, write, leave } = render('e1');
		write('Ad');
		leave();
		expect(input.value).toBe('Ada Keller');
		expect(picked).toEqual([]);
	}));

	it('renders no more rows than fit a list at once', () => {
		const many = Array.from({ length: 500 }, (_, index) => ({ value: `e${index}`, label: `Employee ${index}` }));
		expect(render(null, many).picker.matches()).toHaveLength(30);
	});
});

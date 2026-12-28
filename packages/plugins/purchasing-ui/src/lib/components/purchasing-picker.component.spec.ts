import { fakeAsync, TestBed, tick } from '@angular/core/testing';
import { NbOverlayContainerAdapter } from '@nebular/theme';
import { PurchasingPickerComponent } from './purchasing-picker.component';

describe('PurchasingPickerComponent', () => {
	const choices = [
		{ value: 'v1', label: 'Acme Paper' },
		{ value: 'v2', label: 'Bolt Supplies' }
	];

	function render(value: string | null = null, given = choices) {
		// The app's layout is where Nebular opens the list; here the page itself stands in for it.
		TestBed.inject(NbOverlayContainerAdapter).setContainer(document.body);
		const fixture = TestBed.createComponent(PurchasingPickerComponent);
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
		const leave = (relatedTarget: Element | null = null) => {
			input.dispatchEvent(new FocusEvent('blur', { relatedTarget }));
			tick(200);
			fixture.detectChanges();
		};
		return { fixture, picker: fixture.componentInstance, input, picked, write, leave };
	}

	it('shows the chosen row, or what the page knows of it while the list is not there', () => {
		expect(render('v1').input.value).toBe('Acme Paper');
		const { fixture, input } = render('v9', []);
		fixture.componentRef.setInput('fallback', 'Old vendor');
		fixture.detectChanges();
		expect(input.value).toBe('Old vendor');
	});

	it('narrows the list while the user types, and tells what was picked', () => {
		const { picked, write } = render();
		write('bolt');
		const options = Array.from(document.querySelectorAll<HTMLElement>('nb-option'));
		expect(options.map((option) => option.textContent?.trim())).toEqual(['Bolt Supplies']);
		options[0].click();
		expect(picked).toEqual(['v2']);
	});

	it('clears the choice when the field is emptied', fakeAsync(() => {
		const { picked, write, leave } = render('v1');
		write('');
		leave();
		expect(picked).toEqual([null]);
	}));

	it('has cleared the choice before the click that left the field lands, which may be the one on Save', fakeAsync(() => {
		const { input, picked, write } = render('v1');
		write('');
		input.dispatchEvent(new FocusEvent('blur'));
		expect(picked).toEqual([null]);
		tick(200);
		expect(picked).toEqual([null]);
	}));

	it('does not clear the choice on the way to another one', fakeAsync(() => {
		const { input, picked, write } = render('v1');
		write('');
		const option = document.querySelectorAll<HTMLElement>('nb-option')[1];
		input.dispatchEvent(new FocusEvent('blur', { relatedTarget: option }));
		option.click();
		tick(200);
		expect(picked).toEqual(['v2']);
	}));

	it('keeps what is typed by a user who is back in the field at once', fakeAsync(() => {
		const { input, write } = render('v1');
		write('Bo');
		input.dispatchEvent(new FocusEvent('blur'));
		tick(100);
		input.dispatchEvent(new FocusEvent('focus'));
		write('Bol');
		tick(200);
		expect(input.value).toBe('Bol');
	}));

	it('puts the choice back when the text names no row', fakeAsync(() => {
		const { input, picked, write, leave } = render('v1');
		write('Acm');
		leave();
		expect(input.value).toBe('Acme Paper');
		expect(picked).toEqual([]);
	}));

	it('renders no more rows than fit a list at once', () => {
		const many = Array.from({ length: 500 }, (_, index) => ({ value: `v${index}`, label: `Vendor ${index}` }));
		expect(render(null, many).picker.matches()).toHaveLength(30);
	});
});

import { HttpTestingController } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NbDialogRef } from '@nebular/theme';
import { ISequence, SequenceResetPolicy } from '@gauzy/contracts';
import { SeriesAction, SeriesDialogComponent } from './series-dialog.component';

const series: ISequence = {
	id: 'order',
	key: 'ORDER',
	prefix: 'SO-',
	padding: 6,
	nextValue: 57,
	step: 1,
	resetPolicy: SequenceResetPolicy.NEVER,
	isActive: true
};

describe('SeriesDialogComponent', () => {
	let fixture: ComponentFixture<SeriesDialogComponent>;
	let dialog: SeriesDialogComponent;
	const close = jest.fn();

	const find = (test: string) =>
		(fixture.nativeElement as HTMLElement).querySelector<HTMLElement>(`[data-test="${test}"]`);

	function open(action: SeriesAction, stored: ISequence = series): void {
		TestBed.configureTestingModule({
			imports: [SeriesDialogComponent],
			providers: [{ provide: NbDialogRef, useValue: { close } }]
		});
		fixture = TestBed.createComponent(SeriesDialogComponent);
		dialog = fixture.componentInstance;
		Object.assign(dialog, { series: stored, action });
		fixture.detectChanges();
	}

	function type(selector: string, value: string): void {
		const input = (fixture.nativeElement as HTMLElement).querySelector<HTMLInputElement>(selector)!;
		input.value = value;
		input.dispatchEvent(new Event('input'));
		fixture.detectChanges();
	}

	/** The answer to the read a dialog makes as it opens, and again after a refusal. */
	function answerRead(stored: ISequence = series): void {
		TestBed.inject(HttpTestingController).expectOne({ method: 'GET', url: '/api/sequences/order' }).flush(stored);
		fixture.detectChanges();
	}

	beforeEach(() => close.mockClear());

	it('shows the counter as it stands when the dialog opens, not as an old list had it', () => {
		open('advance');
		answerRead({ ...series, nextValue: 90 });
		expect(find('number-now')?.textContent).toBe('SO-000090');
	});

	it('takes the settings another person saved since the list was read, and keeps what was typed before they came', () => {
		open('edit');
		const prefix = fixture.nativeElement.querySelector('#series-prefix') as HTMLInputElement;
		prefix.value = 'A-';
		prefix.dispatchEvent(new Event('input'));
		answerRead({ ...series, prefix: 'B-', padding: 4, step: 5 });

		expect(dialog.configuration.getRawValue()).toMatchObject({ prefix: 'A-', padding: 4, step: 5 });
		expect(dialog.afterwards()).toEqual({ next: 'A-0057', then: 'A-0062' });
		dialog.submit();
		const request = TestBed.inject(HttpTestingController).expectOne({ method: 'PUT', url: '/api/sequences/order' });
		expect(request.request.body).toEqual({ prefix: 'A-' });
	});

	it('has nothing to save when another person already made the same change', () => {
		open('edit');
		dialog.configuration.controls.prefix.setValue('A-');
		dialog.configuration.controls.prefix.markAsDirty();
		answerRead({ ...series, prefix: 'A-' });
		expect(dialog.canSubmit()).toBe(false);
	});

	it('saves nothing until the series has been read, so that nobody agrees to an old number', () => {
		open('restart', { ...series, resetPolicy: SequenceResetPolicy.YEARLY });
		dialog.submit();
		const http = TestBed.inject(HttpTestingController);
		http.expectNone('/api/sequences/order/reset');
		expect(find('submit')).toHaveProperty('disabled', true);

		answerRead();
		expect(find('submit')).toHaveProperty('disabled', false);
	});

	it('says so when the series could not be read, and saves nothing until it was', () => {
		open('advance');
		type('#series-counter', '95');
		TestBed.inject(HttpTestingController)
			.expectOne({ method: 'GET', url: '/api/sequences/order' })
			.flush(null, { status: 500, statusText: 'Failed' });
		fixture.detectChanges();
		expect(find('read-failed')).not.toBeNull();
		expect(find('submit')).toHaveProperty('disabled', true);

		find('read-again')!.click();
		answerRead({ ...series, nextValue: 90 });
		expect(find('read-failed')).toBeNull();
		expect(find('number-now')?.textContent).toBe('SO-000090');
		expect(find('number-afterwards')?.textContent).toBe('SO-000095');
		expect(find('submit')).toHaveProperty('disabled', false);
	});

	it('takes no step the counter cannot hold with the next document', () => {
		open('edit');
		answerRead();
		type('#series-step', String(2_147_483_647 - 57));
		expect(dialog.canSubmit()).toBe(true);
		type('#series-step', String(2_147_483_647 - 56));
		expect(find('numbers-afterwards')?.textContent?.trim()).toBe('–');
		expect(dialog.canSubmit()).toBe(false);
	});

	it('checks a typed step against the counter as it is read, not as the list had it', () => {
		open('edit');
		type('#series-step', String(2_147_483_647 - 57));
		answerRead({ ...series, nextValue: 58 });
		expect(dialog.canSubmit()).toBe(false);
	});

	it('still edits a series whose counter has reached its end', () => {
		const last = { ...series, nextValue: 2_147_483_647 };
		open('edit', last);
		answerRead(last);
		type('#series-prefix', 'A-');
		expect(dialog.canSubmit()).toBe(true);
	});

	it('takes no input while it saves, and takes it again after a refusal', () => {
		open('edit');
		answerRead();
		const prefix = fixture.nativeElement.querySelector('#series-prefix') as HTMLInputElement;
		prefix.value = 'A-';
		prefix.dispatchEvent(new Event('input'));
		dialog.submit();
		expect(prefix.disabled).toBe(true);

		TestBed.inject(HttpTestingController)
			.expectOne({ method: 'PUT', url: '/api/sequences/order' })
			.flush({ message: 'refused' }, { status: 400, statusText: 'Bad Request' });
		answerRead();
		expect(prefix.disabled).toBe(false);
		expect(prefix.value).toBe('A-');
		expect(dialog.afterwards()?.next).toBe('A-000057');
		expect(dialog.canSubmit()).toBe(true);
	});

	it('warns that a new restart setting takes the counter back to 1 at once', () => {
		open('edit', { ...series, lastResetAt: new Date('2001-01-01T00:00:00.000Z') });
		dialog.configuration.controls.resetPolicy.setValue(SequenceResetPolicy.DAILY);
		expect(dialog.now()).toBe('SO-000057');
		expect(dialog.afterwards()).toEqual({ next: 'SO-000001', then: 'SO-000002' });
	});

	it('shows how far the counter moves with a new step', () => {
		open('edit');
		dialog.configuration.controls.step.setValue(10);
		expect(dialog.afterwards()).toEqual({ next: 'SO-000057', then: 'SO-000067' });
	});

	it('names the list of restart settings for a screen reader: a `label` does not reach the button inside it', () => {
		open('edit');
		const element: HTMLElement = fixture.nativeElement;
		const list = element.querySelector('nb-select')!;
		const named = (attribute: string) =>
			element.querySelector(`#${list.getAttribute(attribute)}`)?.textContent?.trim();
		expect(list.getAttribute('role')).toBe('group');
		expect(named('aria-labelledby')).toBe('BUSINESS_DOCUMENTS.NUMBERING.COLUMNS.RESTARTS');
		expect(named('aria-describedby')).toBe('BUSINESS_DOCUMENTS.NUMBERING.RESTARTS_HINT');
	});

	it('says that a series switched off gives out no number', () => {
		open('edit');
		expect(find('off-afterwards')).toBeNull();
		dialog.configuration.controls.isActive.setValue(false);
		fixture.detectChanges();
		expect(find('off-afterwards')).not.toBeNull();
	});

	it.each([null, -1, 1.5, 65])('announces no number and saves nothing with %p digits', (digits) => {
		open('edit');
		answerRead();
		dialog.configuration.controls.padding.setValue(digits as number);
		expect(dialog.afterwards()).toBeNull();
		expect(dialog.canSubmit()).toBe(false);
	});

	it.each([null, 0, 2.5, 2_147_483_648])('does not move the counter to %p', (value) => {
		open('advance');
		answerRead();
		dialog.counter.setValue(value);
		expect(dialog.afterwards()).toBeNull();
		expect(dialog.canSubmit()).toBe(false);
	});

	it('leaves it to the API whether a value is ahead of the counter', () => {
		open('advance');
		answerRead();
		dialog.counter.setValue(3);
		expect(dialog.canSubmit()).toBe(true);
	});

	it('sends a request once, and says so when the API fails without a reason', () => {
		open('restart', { ...series, resetPolicy: SequenceResetPolicy.YEARLY });
		const http = TestBed.inject(HttpTestingController);
		answerRead();
		dialog.submit();
		dialog.submit();
		http.expectOne('/api/sequences/order/reset').flush(null, { status: 502, statusText: 'Bad Gateway' });
		answerRead();
		expect(find('refusal')?.textContent).toBe('BUSINESS_DOCUMENTS.NUMBERING.SAVE_FAILED');
		expect(dialog.canSubmit()).toBe(true);
		expect(close).not.toHaveBeenCalled();
	});
});

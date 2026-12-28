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

	/** The answer to the read a dialog makes as it opens, and again after a refusal. */
	function answerRead(stored: ISequence): void {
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
		expect(dialog.canSubmit()).toBe(true);
		answerRead({ ...series, prefix: 'A-' });
		expect(dialog.canSubmit()).toBe(false);
	});

	it('never lets an older read overwrite a newer one', () => {
		open('restart', { ...series, resetPolicy: SequenceResetPolicy.YEARLY });
		const http = TestBed.inject(HttpTestingController);
		const older = http.expectOne({ method: 'GET', url: '/api/sequences/order' });
		dialog.submit();
		http.expectOne('/api/sequences/order/reset').flush({ message: 'not due' }, { status: 400, statusText: 'No' });
		expect(older.cancelled).toBe(true);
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

	it('says that a series switched off gives out no number', () => {
		open('edit');
		expect(find('off-afterwards')).toBeNull();
		dialog.configuration.controls.isActive.setValue(false);
		fixture.detectChanges();
		expect(find('off-afterwards')).not.toBeNull();
	});

	it.each([null, -1, 1.5, 65])('announces no number and saves nothing with %p digits', (digits) => {
		open('edit');
		dialog.configuration.controls.padding.setValue(digits as number);
		expect(dialog.afterwards()).toBeNull();
		expect(dialog.canSubmit()).toBe(false);
	});

	it.each([null, 0, 2.5, 2_147_483_648])('does not move the counter to %p', (value) => {
		open('advance');
		dialog.counter.setValue(value);
		expect(dialog.afterwards()).toBeNull();
		expect(dialog.canSubmit()).toBe(false);
	});

	it('leaves it to the API whether a value is ahead of the counter', () => {
		open('advance');
		dialog.counter.setValue(3);
		expect(dialog.canSubmit()).toBe(true);
	});

	it('sends a request once, and says so when the API fails without a reason', () => {
		open('restart', { ...series, resetPolicy: SequenceResetPolicy.YEARLY });
		const http = TestBed.inject(HttpTestingController);
		dialog.submit();
		dialog.submit();
		http.expectOne('/api/sequences/order/reset').flush(null, { status: 502, statusText: 'Bad Gateway' });
		fixture.detectChanges();
		expect(find('refusal')?.textContent).toBe('BUSINESS_DOCUMENTS.NUMBERING.SAVE_FAILED');
		expect(dialog.canSubmit()).toBe(true);
		expect(close).not.toHaveBeenCalled();
	});
});

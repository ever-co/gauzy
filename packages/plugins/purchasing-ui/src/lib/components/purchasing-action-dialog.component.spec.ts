import { TestBed } from '@angular/core/testing';
import { NbDialogRef } from '@nebular/theme';
import { of, Subject, throwError } from 'rxjs';
import { refusal } from '../../testing/fixtures';
import { queries } from '../../testing/page';
import { PurchasingActionContext, PurchasingActionDialogComponent } from './purchasing-action-dialog.component';

jest.mock('@gauzy/ui-core/core', () => require('../../testing/ui-core-core.mock'));

describe('PurchasingActionDialogComponent', () => {
	function open(run: PurchasingActionContext['run'], context: Partial<PurchasingActionContext> = {}) {
		const ref = { close: jest.fn() };
		TestBed.configureTestingModule({
			imports: [PurchasingActionDialogComponent],
			providers: [{ provide: NbDialogRef, useValue: ref }]
		});
		const fixture = TestBed.createComponent(PurchasingActionDialogComponent);
		fixture.componentInstance.context = { text: 'TEXT', confirm: 'DO.IT', run, ...context };
		fixture.detectChanges();
		return { fixture, ref, ...queries(fixture) };
	}

	it('takes the step with the text the user gave, and closes', () => {
		const run = jest.fn(() => of({}));
		const { type, click, ref } = open(run, { field: { label: 'REASON' } });
		type('action-text', '  Wrong vendor ');
		click('action-confirm');
		expect(run).toHaveBeenCalledWith('Wrong vendor');
		expect(ref.close).toHaveBeenCalledWith('done');
	});

	it('starts in the field the user may fill in', () => {
		const { find } = open(() => of({}), { field: { label: 'REASON' } });
		TestBed.tick();
		expect(document.activeElement).toBe(find('action-text'));
	});

	it('asks for no text where the step takes none', () => {
		const run = jest.fn(() => of({}));
		const { find, click } = open(run);
		expect(find('action-text')).toBeNull();
		click('action-confirm');
		expect(run).toHaveBeenCalledWith(undefined);
	});

	it('stays open with the reason when the API refuses, and tells the page on leaving', () => {
		const run = jest.fn(() => throwError(() => refusal(409, 'PURCHASE_ORDER_VERSION_CONFLICT: it moved on')));
		const { fixture, type, click, text, find, ref } = open(run, { field: { label: 'REASON' } });
		type('action-text', 'Kept');
		click('action-confirm');
		expect(ref.close).not.toHaveBeenCalled();
		expect(text('error')).toBe('PURCHASING.ERRORS.PURCHASE_ORDER_VERSION_CONFLICT it moved on');
		expect(fixture.componentInstance.text()).toBe('Kept');
		expect((find('action-confirm') as HTMLButtonElement).disabled).toBe(false);

		click('action-dismiss');
		expect(ref.close).toHaveBeenCalledWith('refused');
	});

	it('takes the step once, and cannot be left while it is under way', () => {
		const answer = new Subject<unknown>();
		const run = jest.fn(() => answer);
		const { fixture, click, ref } = open(run);
		click('action-confirm');
		fixture.componentInstance.confirm();
		fixture.componentInstance.dismiss();
		expect(run).toHaveBeenCalledTimes(1);
		expect(ref.close).not.toHaveBeenCalled();
	});

	it('closes with nothing when it is dismissed', () => {
		const run = jest.fn(() => of({}));
		const { click, ref } = open(run);
		click('action-dismiss');
		expect(run).not.toHaveBeenCalled();
		expect(ref.close).toHaveBeenCalledWith(undefined);
	});
});

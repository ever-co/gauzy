import { TestBed } from '@angular/core/testing';
import { NbDialogRef } from '@nebular/theme';
import { of, Subject, throwError } from 'rxjs';
import { refusal } from '../../testing/fixtures';
import { queries } from '../../testing/page';
import { PayrollActionContext, PayrollActionDialogComponent } from './payroll-action-dialog.component';

jest.mock('@gauzy/ui-core/core', () => require('../../testing/ui-core-core.mock'));

describe('PayrollActionDialogComponent', () => {
	function open(run: PayrollActionContext['run']) {
		const ref = { close: jest.fn() };
		TestBed.configureTestingModule({
			imports: [PayrollActionDialogComponent],
			providers: [{ provide: NbDialogRef, useValue: ref }]
		});
		const fixture = TestBed.createComponent(PayrollActionDialogComponent);
		fixture.componentInstance.context = { text: 'TEXT', confirm: 'DO.IT', run };
		fixture.detectChanges();
		return { fixture, ref, ...queries(fixture) };
	}

	it('takes the step and closes', () => {
		const run = jest.fn(() => of({}));
		const { click, ref } = open(run);
		expect(run).not.toHaveBeenCalled();
		click('action-confirm');
		expect(run).toHaveBeenCalledTimes(1);
		expect(ref.close).toHaveBeenCalledWith('done');
	});

	it('stays open with the reason when the API refuses, and tells the page on leaving', () => {
		const { click, text, find, ref } = open(() =>
			throwError(() => refusal(400, 'Only an approved payroll run can be processed'))
		);
		click('action-confirm');
		expect(ref.close).not.toHaveBeenCalled();
		expect(text('error')).toBe('PAYROLL.ERRORS.ACTION Only an approved payroll run can be processed');
		expect((find('action-confirm') as HTMLButtonElement).disabled).toBe(false);
		click('action-dismiss');
		expect(ref.close).toHaveBeenCalledWith('refused');
	});

	it('takes the step once, and cannot be left while it is under way', () => {
		const run = jest.fn(() => new Subject<unknown>());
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

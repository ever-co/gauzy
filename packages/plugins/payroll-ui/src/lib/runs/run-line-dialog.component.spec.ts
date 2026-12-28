import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { NbDialogRef, NbOverlayContainerAdapter } from '@nebular/theme';
import { of, Subject, throwError } from 'rxjs';
import { PayrollItemCategoryEnum, PayrollItemTypeEnum } from '@gauzy/contracts';
import { payrollLine, refusal } from '../../testing/fixtures';
import { queries } from '../../testing/page';
import { RunLineDialogComponent, RunLineDialogContext } from './run-line-dialog.component';

jest.mock('@gauzy/ui-core/core', () => require('../../testing/ui-core-core.mock'));

describe('RunLineDialogComponent', () => {
	function open({ save = jest.fn(() => of({})), line }: { save?: jest.Mock } & Pick<RunLineDialogContext, 'line'>) {
		const ref = { close: jest.fn() };
		TestBed.configureTestingModule({
			imports: [RunLineDialogComponent],
			providers: [{ provide: NbDialogRef, useValue: ref }]
		});
		const fixture = TestBed.createComponent(RunLineDialogComponent);
		const dialog = fixture.componentInstance;
		dialog.context = { save, line, people: signal([{ value: 'employee-ada', label: 'Ada Keller' }]) };
		fixture.detectChanges();
		return { fixture, dialog, save, ref, ...queries(fixture) };
	}

	it('adds an earning with what was typed', () => {
		const { fixture, dialog, type, save, ref } = open({});
		dialog.set({ employeeId: 'employee-ada' });
		type('line-amount', '3200,50');
		type('line-description', ' December ');
		fixture.nativeElement.querySelector('form').dispatchEvent(new Event('submit'));
		expect(save).toHaveBeenCalledWith({
			employeeId: 'employee-ada',
			type: 'BASIC_SALARY',
			category: 'EARNING',
			amount: 3200.5,
			description: 'December',
			taxable: true
		});
		expect(ref.close).toHaveBeenCalledWith('done');
	});

	it('takes a kind of deduction for a deduction, until the user says otherwise', () => {
		const { fixture, dialog, find, type, save } = open({});
		dialog.chooseType(PayrollItemTypeEnum.TAX_DEDUCTION);
		fixture.detectChanges();
		expect(dialog.form().category).toBe(PayrollItemCategoryEnum.DEDUCTION);
		// Whether a deduction is taxable is no question.
		expect(find('line-taxable')).toBeNull();
		dialog.set({ employeeId: 'employee-ada', category: PayrollItemCategoryEnum.EARNING });
		type('line-amount', '10');
		dialog.submit(false);
		expect(save).toHaveBeenCalledWith(
			expect.objectContaining({ type: 'TAX_DEDUCTION', category: 'EARNING', taxable: true })
		);
	});

	it('fills in the amount from hours and a rate, which the user can still correct', () => {
		const { dialog, type, save } = open({});
		dialog.set({ employeeId: 'employee-ada' });
		type('line-quantity', '7.5');
		type('line-unitPrice', '21.35');
		expect(dialog.form().amount).toBe('160.13');
		type('line-amount', '160');
		dialog.submit(false);
		expect(save).toHaveBeenCalledWith(expect.objectContaining({ quantity: 7.5, unitPrice: 21.35, amount: 160 }));
	});

	it('says what is wrong once the user tries to save, and sends nothing', () => {
		const { fixture, dialog, type, text, find, save } = open({});
		type('line-quantity', '1.23456');
		type('line-amount', '-5');
		expect(find('amount-error')).toBeNull();
		dialog.submit(false);
		fixture.detectChanges();
		expect(text('employee-error')).toBe('PAYROLL.VALIDATION.REQUIRED');
		expect(text('quantity-error')).toBe('PAYROLL.VALIDATION.QUANTITY');
		expect(text('amount-error')).toBe('PAYROLL.VALIDATION.AMOUNT');
		type('line-amount', '');
		expect(text('amount-error')).toBe('PAYROLL.VALIDATION.REQUIRED');
		expect(save).not.toHaveBeenCalled();
	});

	it('goes on with the next line of the same person, and tells the page that lines were added', () => {
		const { dialog, type, click, find, save, ref } = open({});
		dialog.set({ employeeId: 'employee-ada' });
		type('line-amount', '3000');
		click('line-save-next');
		expect(save).toHaveBeenCalledTimes(1);
		expect(ref.close).not.toHaveBeenCalled();
		expect(find('line-saved')).not.toBeNull();
		expect(dialog.form()).toMatchObject({ employeeId: 'employee-ada', amount: '' });
		click('line-dismiss');
		expect(ref.close).toHaveBeenCalledWith('done');
	});

	it('never pays the person of the line before while the name of another one is typed', () => {
		const { fixture, dialog, type, click, text, save } = open({});
		// Where Nebular opens the list of the picker; in the app that is the layout.
		TestBed.inject(NbOverlayContainerAdapter).setContainer(document.body);
		dialog.set({ employeeId: 'employee-ada' });
		type('line-amount', '3000');
		click('line-save-next');
		const person = (fixture.nativeElement as HTMLElement).querySelector('#line-employee') as HTMLInputElement;
		person.value = 'Bruno';
		person.dispatchEvent(new Event('input'));
		type('line-amount', '2000');
		dialog.submit(false);
		fixture.detectChanges();
		expect(save).toHaveBeenCalledTimes(1);
		expect(text('employee-error')).toBe('PAYROLL.VALIDATION.REQUIRED');
	});

	it('changes a line, and can take its description away', () => {
		const line = payrollLine('salary', { quantity: 160, unitPrice: 20, amount: 3200, description: 'Hours' });
		const { dialog, type, find, text, save } = open({ line });
		expect(text('line-dialog')).toContain('PAYROLL.LINES.EDIT');
		expect(find('line-save-next')).toBeNull();
		expect(dialog.form()).toMatchObject({ quantity: '160', unitPrice: '20', amount: '3200' });
		type('line-description', '');
		dialog.submit(false);
		expect(save).toHaveBeenCalledWith({
			employeeId: 'employee-ada',
			type: 'BASIC_SALARY',
			category: 'EARNING',
			quantity: 160,
			unitPrice: 20,
			amount: 3200,
			description: '',
			taxable: true
		});
	});

	it('does not pass an emptied quantity or rate for saved: the API keeps the old one', () => {
		const line = payrollLine('salary', { quantity: 160, unitPrice: 0, amount: 3200 });
		const { dialog, type, text, save } = open({ line });
		type('line-quantity', '');
		type('line-unitPrice', ' ');
		dialog.submit(false);
		type('line-amount', '3100');
		expect(text('quantity-error')).toBe('PAYROLL.VALIDATION.REQUIRED');
		expect(text('unitPrice-error')).toBe('PAYROLL.VALIDATION.REQUIRED');
		expect(save).not.toHaveBeenCalled();
		type('line-quantity', '155');
		type('line-unitPrice', '20');
		dialog.submit(false);
		expect(save).toHaveBeenCalledWith(expect.objectContaining({ quantity: 155, unitPrice: 20, amount: 3100 }));
	});

	it('stays open with the reason when the API refuses', () => {
		const save = jest.fn(() => throwError(() => refusal(400, 'is an agent and cannot be paid')));
		const { fixture, dialog, type, click, text, ref } = open({ save });
		dialog.set({ employeeId: 'employee-ada' });
		type('line-amount', '1');
		dialog.submit(false);
		fixture.detectChanges();
		expect(text('error')).toBe('PAYROLL.ERRORS.ACTION is an agent and cannot be paid');
		expect(dialog.form().amount).toBe('1');
		click('line-dismiss');
		expect(ref.close).toHaveBeenCalledWith('refused');
	});

	it('takes no input while a line is being saved, and goes on in its first field', () => {
		const answer = new Subject<unknown>();
		const { fixture, dialog, type, click, find } = open({ save: jest.fn(() => answer) });
		document.body.appendChild(fixture.nativeElement);
		const fields = find('line-fields') as HTMLFieldSetElement;
		dialog.set({ employeeId: 'employee-ada' });
		type('line-amount', '1');
		click('line-save-next');
		expect(fields.disabled).toBe(true);
		for (const name of ['line-employee', 'line-type', 'line-category', 'line-amount', 'line-description']) {
			expect(fields.contains(find(name))).toBe(true);
		}
		const focus = jest.spyOn(fields.querySelector('input') as HTMLInputElement, 'focus');
		focus.mockImplementation(() => expect(fields.disabled).toBe(false));
		answer.next({});
		fixture.detectChanges();
		expect(fields.disabled).toBe(false);
		expect(focus).toHaveBeenCalledTimes(1);
		fixture.nativeElement.remove();
	});

	it('saves a line once, and cannot be left meanwhile', () => {
		const save = jest.fn(() => new Subject<unknown>());
		const { dialog, type, ref } = open({ save });
		dialog.set({ employeeId: 'employee-ada' });
		type('line-amount', '1');
		dialog.submit(false);
		dialog.submit(true);
		dialog.dismiss();
		expect(save).toHaveBeenCalledTimes(1);
		expect(ref.close).not.toHaveBeenCalled();
	});
});

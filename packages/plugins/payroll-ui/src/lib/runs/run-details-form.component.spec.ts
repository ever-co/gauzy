import { TestBed } from '@angular/core/testing';
import { PayrollFrequencyEnum } from '@gauzy/contracts';
import { payRun } from '../../testing/fixtures';
import { directoryOf, queries } from '../../testing/page';
import { PayrollDirectoryService } from '../services/payroll-directory.service';
import { RunDetailsFormComponent } from './run-details-form.component';

jest.mock('@gauzy/ui-core/core', () => require('../../testing/ui-core-core.mock'));

describe('RunDetailsFormComponent', () => {
	function render(inputs: Record<string, unknown> = {}) {
		TestBed.configureTestingModule({
			imports: [RunDetailsFormComponent],
			providers: [{ provide: PayrollDirectoryService, useValue: directoryOf() }]
		});
		const fixture = TestBed.createComponent(RunDetailsFormComponent);
		const set = (name: string, value: unknown) => {
			fixture.componentRef.setInput(name, value);
			fixture.detectChanges();
		};
		Object.entries(inputs).forEach(([name, value]) => fixture.componentRef.setInput(name, value));
		const saved = jest.fn();
		fixture.componentInstance.save.subscribe(saved);
		fixture.detectChanges();
		return { fixture, form: fixture.componentInstance, saved, set, ...queries(fixture) };
	}

	beforeEach(() => jest.useFakeTimers({ now: new Date(2027, 1, 10), doNotFake: ['queueMicrotask', 'setTimeout'] }));
	afterEach(() => jest.useRealTimers());

	it('starts a new run with this month, paid on its last day in the currency of the organization', () => {
		const { click, saved } = render({ currency: 'EUR' });
		click('details-save');
		expect(saved).toHaveBeenCalledWith({
			periodStart: '2027-02-01',
			periodEnd: '2027-02-28',
			payDate: '2027-02-28',
			frequency: PayrollFrequencyEnum.MONTHLY,
			currency: 'EUR',
			notes: ''
		});
	});

	it('follows the currency of the organization until the user chooses one', () => {
		const { form, set } = render();
		set('currency', 'EUR');
		set('currency', 'BGN');
		expect(form.form().currency).toBe('BGN');
		form.set({ currency: 'USD' });
		set('currency', 'EUR');
		expect(form.form().currency).toBe('USD');
	});

	it('edits the details a draft has', () => {
		const { type, click, saved } = render({ run: payRun({ notes: 'Year end' }), currency: 'USD' });
		type('payDate', '2027-01-04');
		type('notes', ' Paid late ');
		click('details-save');
		expect(saved).toHaveBeenCalledWith({
			periodStart: '2026-12-01',
			periodEnd: '2026-12-31',
			payDate: '2027-01-04',
			frequency: PayrollFrequencyEnum.MONTHLY,
			currency: 'EUR',
			notes: 'Paid late'
		});
	});

	it('keeps what was typed when the draft is read again, and shows what changed beside it', () => {
		const { form, type, set } = render({ run: payRun({ notes: 'Year end' }) });
		type('payDate', '2027-01-04');
		set('run', payRun({ notes: 'Year end, corrected', currency: 'USD' }));
		expect(form.form()).toMatchObject({ payDate: '2027-01-04', notes: 'Year end, corrected', currency: 'USD' });
		set('run', payRun({ payDate: '2026-12-29' as unknown as Date }));
		expect(form.form()).toMatchObject({ payDate: '2027-01-04', notes: '', currency: 'EUR' });
	});

	it('takes no input while the details are being saved', () => {
		const { find, set } = render({ run: payRun() });
		const fields = find('details-fields') as HTMLFieldSetElement;
		expect(fields.disabled).toBe(false);
		set('busy', true);
		expect(fields.disabled).toBe(true);
		for (const name of ['periodStart', 'frequency', 'currency', 'notes']) {
			expect(fields.contains(find(name))).toBe(true);
		}
	});

	it('says what is wrong once the user tries to save, and sends nothing', () => {
		const { type, click, text, find, saved } = render();
		type('periodEnd', '2027-01-31');
		type('payDate', '2027-01-15');
		expect(find('periodEnd-error')).toBeNull();
		click('details-save');
		expect(text('periodEnd-error')).toBe('PAYROLL.VALIDATION.END_BEFORE_START');
		expect(text('payDate-error')).toBe('PAYROLL.VALIDATION.PAY_BEFORE_START');
		expect(text('currency-error')).toBe('PAYROLL.VALIDATION.REQUIRED');
		type('periodStart', '');
		expect(text('periodStart-error')).toBe('PAYROLL.VALIDATION.REQUIRED');
		expect(saved).not.toHaveBeenCalled();
	});

	it('shows why the API refused, and saves nothing twice', () => {
		const { fixture, set, text, find, saved } = render({ currency: 'EUR', busy: true });
		expect((find('details-save') as HTMLButtonElement).disabled).toBe(true);
		fixture.componentInstance.submit();
		expect(saved).not.toHaveBeenCalled();
		set('error', { key: 'PAYROLL.ERRORS.ACTION', detail: 'no' });
		expect(text('error')).toBe('PAYROLL.ERRORS.ACTION no');
	});
});

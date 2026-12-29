import { of, Subject, throwError } from 'rxjs';
import {
	IPayrollSummary,
	PayrollItemCategoryEnum,
	PayrollItemTypeEnum,
	PayrollRunStatusEnum,
	PermissionsEnum
} from '@gauzy/contracts';
import { PayrollActionContext, PayrollActionDialogComponent } from '../components/payroll-action-dialog.component';
import { payrollLine, payRun, refusal } from '../../testing/fixtures';
import { directoryOf, PageSetup, renderPage } from '../../testing/page';
import { RunLineDialogComponent, RunLineDialogContext } from './run-line-dialog.component';
import { TypedRunComponent } from './typed-run.component';

jest.mock('@gauzy/ui-core/core', () => require('../../testing/ui-core-core.mock'));
jest.mock('@gauzy/ui-core/shared', () => require('../../testing/ui-core-shared.mock'));

const { ORG_PAYROLL_VIEW, ORG_PAYROLL_EDIT, ORG_PAYROLL_APPROVE } = PermissionsEnum;
const EDITOR = [ORG_PAYROLL_VIEW, ORG_PAYROLL_EDIT];
const APPROVER = [ORG_PAYROLL_VIEW, ORG_PAYROLL_APPROVE];
const STEPS = ['submit', 'approve', 'process', 'edit', 'cancel', 'add-line', 'edit-line', 'remove-line'];

function payOf(employeeId: string, grossPay: number, totalDeductions: number): IPayrollSummary {
	return {
		employeeId,
		grossPay,
		totalDeductions,
		netPay: grossPay - totalDeductions,
		currency: 'EUR'
	} as IPayrollSummary;
}

function apiOf(run = payRun(), summary = [payOf('employee-ada', 3000, 450.5)]) {
	return {
		run: jest.fn((): unknown => of(run)),
		summary: jest.fn((): unknown => of(summary)),
		createRun: jest.fn((): unknown => of(payRun({ id: 'run-9' }))),
		updateRun: jest.fn((): unknown => of(run)),
		stepRun: jest.fn(() => of(run)),
		addLine: jest.fn(() => of({})),
		updateLine: jest.fn(() => of({})),
		removeLine: jest.fn(() => of({}))
	};
}

/** Opens the page of the run. */
function openRun(api: ReturnType<typeof apiOf>, setup: Omit<PageSetup, 'api'> = {}) {
	const page = renderPage(TypedRunComponent, { permissions: EDITOR, params: { id: 'run-1' }, api, ...setup });
	const context = <Context>() =>
		(page.open.mock.lastCall?.[1] as unknown as { context: { context: Context } }).context.context;
	return { ...page, context };
}

describe('TypedRunComponent, a run', () => {
	it('shows the details, the lines as payslips have them, and the totals', () => {
		const { text, all } = openRun(apiOf(payRun({ notes: 'Year end' })));
		expect(text('pay-run')).toContain('PAYROLL.RUN.TITLE 2026-12-01 – 2026-12-31 PAYROLL.STATUS.DRAFT');
		expect(text('facts')).toBe(
			'PAYROLL.FIELDS.PAY_DATE 2026-12-30 PAYROLL.FIELDS.FREQUENCY PAYROLL.FREQUENCY.MONTHLY ' +
				'PAYROLL.FIELDS.CURRENCY EUR PAYROLL.FIELDS.NOTES Year end'
		);
		expect(all('lines')[0].querySelectorAll('tbody tr')[0].getAttribute('data-test')).toBe('line-salary');
		expect(text('line-salary')).toContain('Ada Keller PAYROLL.TYPE.BASIC_SALARY €3,000.00');
		expect(text('line-tax')).toContain('Ada Keller PAYROLL.TYPE.TAX_DEDUCTION -€450.50');
		expect(text('run-total')).toBe(
			'PAYROLL.FIELDS.GROSS €3,000.00 PAYROLL.FIELDS.DEDUCTIONS -€450.50 PAYROLL.FIELDS.NET €2,549.50'
		);
	});

	it('shows what each employee takes home, by name', () => {
		const summary = [payOf('gone', 10, 0), payOf('employee-bruno', 2000, 100), payOf('employee-ada', 3000, 450.5)];
		const { named, text } = openRun(apiOf(payRun(), summary));
		expect(named('summary-')).toEqual(['summary-employee-ada', 'summary-employee-bruno', 'summary-gone']);
		expect(text('summary-employee-bruno')).toBe('Bruno Costa €2,000.00 -€100.00 €1,900.00');
		expect(text('summary-gone')).toBe('PAYROLL.UNKNOWN_EMPLOYEE €10.00 €0.00 €10.00');
	});

	it('shows quantities and rates only where a line has them', () => {
		const lines = [
			payrollLine('hours', { quantity: 7.5, unitPrice: 21.35, amount: 160.13 }),
			payrollLine('salary')
		];
		const { text } = openRun(apiOf(payRun({ items: lines })));
		expect(text('lines')).toContain('PAYROLL.FIELDS.QUANTITY PAYROLL.FIELDS.UNIT_PRICE');
		expect(text('line-hours')).toContain('7.5 €21.35 €160.13');
	});

	it('leaves the columns of quantities out otherwise', () => {
		expect(openRun(apiOf()).text('lines')).not.toContain('PAYROLL.FIELDS.QUANTITY');
	});

	it('says of an earning that it is not taxable, not of a deduction', () => {
		const lines = [
			payrollLine('gift', { taxable: false }),
			payrollLine('tax', {
				taxable: false,
				type: PayrollItemTypeEnum.TAX_DEDUCTION,
				category: PayrollItemCategoryEnum.DEDUCTION
			})
		];
		const { text } = openRun(apiOf(payRun({ items: lines })));
		expect(text('line-gift')).toContain('PAYROLL.LINES.NOT_TAXABLE');
		expect(text('line-tax')).not.toContain('PAYROLL.LINES.NOT_TAXABLE');
	});

	it('shows the amounts also when the names cannot be read', () => {
		const directory = { ...directoryOf(), people: jest.fn((): unknown => throwError(() => refusal(403))) };
		const { find, text } = openRun(apiOf(), { directory: directory as PageSetup['directory'] });
		expect(find('names-missing')).not.toBeNull();
		expect(text('line-salary')).toContain('PAYROLL.UNKNOWN_EMPLOYEE');
		expect(text('line-salary')).toContain('€3,000.00');
	});

	it.each([
		[404, 'not-found'],
		[403, 'forbidden'],
		[500, 'load-error']
	])('says why it cannot be shown (%p)', (status, shown) => {
		const api = apiOf();
		api.run.mockReturnValue(throwError(() => refusal(status)));
		const { find } = openRun(api);
		expect(find(shown)).not.toBeNull();
		expect(find('facts')).toBeNull();
	});

	it('is read again for another organization, and never shows the one before', () => {
		const api = apiOf();
		const { fixture, store, find } = openRun(api);
		api.run.mockReturnValue(new Subject());
		store.selectedOrganization$.next({ id: 'org-2', tenantId: 'tenant-1' });
		fixture.detectChanges();
		expect(api.run).toHaveBeenLastCalledWith('org-2', 'run-1');
		expect(find('facts')).toBeNull();
		expect(find('loading')).not.toBeNull();
	});
});

describe('TypedRunComponent, the steps', () => {
	it.each([
		[PayrollRunStatusEnum.DRAFT, ['submit', 'edit', 'cancel', 'add-line', 'edit-line', 'remove-line'], []],
		[PayrollRunStatusEnum.PENDING_APPROVAL, ['cancel'], ['approve']],
		[PayrollRunStatusEnum.APPROVED, ['cancel'], ['process']],
		[PayrollRunStatusEnum.PROCESSING, ['cancel'], ['process']],
		[PayrollRunStatusEnum.PAID, [], []],
		[PayrollRunStatusEnum.CANCELLED, [], []]
	])('offers in %s only what the status and the permission allow', (status, forEditor, forApprover) => {
		const { store, fixture, find } = openRun(apiOf(payRun({ status })));
		const offered = (permissions: PermissionsEnum[]) => {
			store.state.permissions = permissions;
			store.userRolePermissions$.next([]);
			fixture.detectChanges();
			return STEPS.filter((step) => find(step));
		};
		expect(offered(EDITOR)).toEqual(STEPS.filter((step) => forEditor.includes(step)));
		expect(offered(APPROVER)).toEqual(forApprover);
		expect(offered([ORG_PAYROLL_VIEW])).toEqual([]);
	});

	it.each([
		['submit', PayrollRunStatusEnum.DRAFT],
		['approve', PayrollRunStatusEnum.PENDING_APPROVAL],
		['process', PayrollRunStatusEnum.APPROVED],
		['cancel', PayrollRunStatusEnum.APPROVED]
	])('asks before the step %s, takes it and shows the run as it is then', (step, status) => {
		const api = apiOf(payRun({ status }));
		const { click, open, context, closed, toastr } = openRun(api, { permissions: [...EDITOR, ...APPROVER] });
		click(step);
		expect(open.mock.lastCall?.[0]).toBe(PayrollActionDialogComponent);
		expect(api.stepRun).not.toHaveBeenCalled();
		const asked = context<PayrollActionContext>();
		expect(asked).toMatchObject({
			text: `PAYROLL.CONFIRM.${step.toUpperCase()}`,
			params: { net: '€2,549.50' },
			confirm: `PAYROLL.ACTIONS.${step.toUpperCase()}`
		});
		asked.run().subscribe();
		expect(api.stepRun).toHaveBeenCalledWith('org-1', 'run-1', step);
		closed.next('done');
		expect(toastr.success).toHaveBeenCalledWith(`PAYROLL.TOAST.${step.toUpperCase()}`);
		expect(api.run).toHaveBeenCalledTimes(2);
	});

	it('warns before a run without lines is submitted', () => {
		const { click, context, text } = openRun(apiOf(payRun({ items: [] }), []));
		expect(text('no-lines')).toBe('PAYROLL.LINES.EMPTY_DRAFT');
		click('submit');
		expect(context<PayrollActionContext>().text).toBe('PAYROLL.CONFIRM.SUBMIT_EMPTY');
	});

	it('shows the run as it is now after a refusal, and says nothing after a change of mind', () => {
		const api = apiOf();
		const { click, closed, toastr } = openRun(api);
		click('submit');
		closed.next(undefined);
		expect(api.run).toHaveBeenCalledTimes(1);
		closed.next('refused');
		expect(api.run).toHaveBeenCalledTimes(2);
		expect(toastr.success).not.toHaveBeenCalled();
	});

	it.each([
		[PayrollRunStatusEnum.PENDING_APPROVAL, 'PAYROLL.NOTICE.PENDING_APPROVAL'],
		[PayrollRunStatusEnum.APPROVED, 'PAYROLL.NOTICE.APPROVED'],
		[PayrollRunStatusEnum.PROCESSING, 'PAYROLL.NOTICE.PROCESSING'],
		[PayrollRunStatusEnum.CANCELLED, 'PAYROLL.NOTICE.CANCELLED'],
		[PayrollRunStatusEnum.PAID, '']
	])('says what a run in %s waits for', (status, notice) => {
		expect(openRun(apiOf(payRun({ status }))).text('notice')).toBe(notice);
	});
});

describe('TypedRunComponent, the lines', () => {
	it('adds a line for one of the people, and shows the run with it', () => {
		const api = apiOf();
		const { click, open, context, closed, toastr } = openRun(api);
		click('add-line');
		expect(open.mock.lastCall?.[0]).toBe(RunLineDialogComponent);
		const dialog = context<RunLineDialogContext>();
		expect(dialog.line).toBeUndefined();
		expect(dialog.people().map(({ label }) => label)).toEqual(['Ada Keller', 'Bruno Costa']);
		dialog.save({ amount: 5 }).subscribe();
		expect(api.addLine).toHaveBeenCalledWith('org-1', 'run-1', { amount: 5 });
		closed.next('done');
		expect(toastr.success).toHaveBeenCalledWith('PAYROLL.TOAST.LINE_SAVED');
		expect(api.run).toHaveBeenCalledTimes(2);
	});

	it('changes the line that was picked', () => {
		const api = apiOf();
		const { click, context } = openRun(api);
		click('edit-line', 1);
		const dialog = context<RunLineDialogContext>();
		expect(dialog.line?.id).toBe('tax');
		dialog.save({ amount: 5 }).subscribe();
		expect(api.updateLine).toHaveBeenCalledWith('org-1', 'run-1', 'tax', { amount: 5 });
	});

	it('names who was deleted on the lines that paid them, and offers them for no other line', () => {
		const people = [
			{ value: 'employee-ada', label: 'Ada Keller', isDeleted: false },
			{ value: 'employee-cleo', label: 'Cleo Marsh', isDeleted: true }
		];
		const lines = [
			payrollLine('salary', { employeeId: 'employee-ada' }),
			payrollLine('last', { employeeId: 'employee-cleo' })
		];
		const { all, click, context, text } = openRun(apiOf(payRun({ items: lines })), {
			directory: { ...directoryOf(), people: jest.fn(() => of(people)) }
		});
		expect(text('line-last')).toContain('Cleo Marsh');
		const offered = () =>
			context<RunLineDialogContext>()
				.people()
				.map(({ label }) => label);
		click('add-line');
		expect(offered()).toEqual(['Ada Keller']);
		const row = all('edit-line').findIndex((button) => !!button.closest('[data-test="line-last"]'));
		click('edit-line', row);
		expect(offered()).toEqual(['Ada Keller', 'Cleo Marsh']);
	});

	it('asks before a line is removed', () => {
		const api = apiOf();
		const { click, context, closed, toastr } = openRun(api);
		click('remove-line', 1);
		const asked = context<PayrollActionContext>();
		expect(asked).toMatchObject({
			text: 'PAYROLL.CONFIRM.REMOVE_LINE',
			params: { amount: '€450.50' },
			danger: true
		});
		asked.run().subscribe();
		expect(api.removeLine).toHaveBeenCalledWith('org-1', 'run-1', 'tax');
		closed.next('done');
		expect(toastr.success).toHaveBeenCalledWith('PAYROLL.TOAST.LINE_REMOVED');
	});
});

describe('TypedRunComponent, the details', () => {
	it('edits a draft in place', () => {
		const api = apiOf();
		const { click, type, find, toastr } = openRun(api);
		click('edit');
		expect(find('facts')).toBeNull();
		type('payDate', '2027-01-02');
		click('details-save');
		expect(api.updateRun).toHaveBeenCalledWith(
			'org-1',
			'run-1',
			expect.objectContaining({ periodStart: '2026-12-01', payDate: '2027-01-02' })
		);
		expect(toastr.success).toHaveBeenCalledWith('PAYROLL.TOAST.SAVED');
		expect(find('facts')).not.toBeNull();
		expect(api.run).toHaveBeenCalledTimes(2);
	});

	it('keeps what was typed while a line is added, and cannot be submitted without it', () => {
		const api = apiOf();
		const { fixture, click, type, find, closed } = openRun(api);
		click('edit');
		type('payDate', '2027-01-02');
		expect(find('submit')).toBeNull();
		click('add-line');
		api.run.mockReturnValue(of(payRun({ totalNet: 3000 })));
		closed.next('done');
		fixture.detectChanges();
		expect(api.run).toHaveBeenCalledTimes(2);
		expect((find('payDate') as HTMLInputElement).value).toBe('2027-01-02');
		click('details-dismiss');
		expect(find('submit')).not.toBeNull();
	});

	it('keeps what was typed when the run cannot be read again, and says so', () => {
		const api = apiOf();
		const { fixture, click, type, find, closed } = openRun(api);
		click('edit');
		type('payDate', '2027-01-02');
		click('add-line');
		api.run.mockReturnValue(throwError(() => refusal(500)));
		closed.next('done');
		fixture.detectChanges();
		expect(find('load-error')).not.toBeNull();
		api.run.mockReturnValue(of(payRun()));
		click('retry');
		expect(find('load-error')).toBeNull();
		expect((find('payDate') as HTMLInputElement).value).toBe('2027-01-02');
	});

	it('leaves the draft as it was when the user goes back', () => {
		const api = apiOf();
		const { click, find, navigateByUrl } = openRun(api);
		click('edit');
		click('details-dismiss');
		expect(find('facts')).not.toBeNull();
		expect(api.updateRun).not.toHaveBeenCalled();
		expect(navigateByUrl).not.toHaveBeenCalled();
	});

	it('keeps the form open with the reason when the API refuses', () => {
		const api = apiOf();
		api.updateRun.mockReturnValue(throwError(() => refusal(400, 'can no longer be edited')));
		const { click, text, find } = openRun(api);
		click('edit');
		click('details-save');
		expect(text('error')).toBe('PAYROLL.ERRORS.ACTION can no longer be edited');
		expect((find('details-save') as HTMLButtonElement).disabled).toBe(false);
	});

	it('creates a run and opens it', () => {
		const api = apiOf();
		const { find, click, navigate, toastr, directory } = renderPage(TypedRunComponent, {
			permissions: EDITOR,
			api
		});
		expect(find('pay-run')).toBeNull();
		expect(api.run).not.toHaveBeenCalled();
		expect(directory.people).not.toHaveBeenCalled();
		click('details-save');
		expect(api.createRun).toHaveBeenCalledWith('org-1', expect.objectContaining({ currency: 'EUR' }));
		expect(toastr.success).toHaveBeenCalledWith('PAYROLL.TOAST.CREATED');
		expect(navigate).toHaveBeenCalledWith(['/pages/payroll/runs', 'run-9'], { replaceUrl: true });
	});

	it.each([
		['was created', (answer: Subject<unknown>) => answer.next(payRun({ id: 'run-9' }))],
		['was refused', (answer: Subject<unknown>) => answer.error(refusal(400, 'no'))]
	])('leaves the page of another organization alone when the run %s after the switch', (_name, finish) => {
		const api = apiOf();
		const answer = new Subject<unknown>();
		api.createRun.mockReturnValue(answer);
		const { fixture, store, click, find, navigate } = renderPage(TypedRunComponent, { permissions: EDITOR, api });
		click('details-save');
		store.selectedOrganization$.next({ id: 'org-2', tenantId: 'tenant-1' });
		finish(answer);
		fixture.detectChanges();
		expect(navigate).not.toHaveBeenCalled();
		expect(find('error')).toBeNull();
		expect((find('details-save') as HTMLButtonElement).disabled).toBe(false);
	});

	it('goes back to the list from a run that was not created', () => {
		const { click, navigateByUrl } = renderPage(TypedRunComponent, { permissions: EDITOR, api: apiOf() });
		click('details-dismiss');
		expect(navigateByUrl).toHaveBeenCalledWith('/pages/payroll/runs');
	});
});

import { PayrollItemCategoryEnum, PayrollItemTypeEnum, PayrollRunStatusEnum, PermissionsEnum } from '@gauzy/contracts';
import { payrollLine, refusal } from '../testing/fixtures';
import { inZone, WEST } from '../testing/zone';
import {
	amountOf,
	categoryOf,
	dayField,
	inNameOrder,
	linesInOrder,
	monthOf,
	parseAmount,
	payrollError,
	QUANTITY_DIGITS,
	runActions,
	signedAmount,
	viewOfLoadError
} from './payroll-ui.helpers';

const { ORG_PAYROLL_VIEW, ORG_PAYROLL_EDIT, ORG_PAYROLL_APPROVE } = PermissionsEnum;

describe('parseAmount', () => {
	it.each([
		['1234.50', 1234.5],
		['1234,5', 1234.5],
		[' 12 ', 12],
		['.5', 0.5],
		['0', 0],
		['1.2300', 1.23],
		['1234,567000', null],
		['999999999999', 999999999999]
	])('reads %p as %p', (text, value) => {
		expect(parseAmount(text)).toBe(value);
	});

	it.each(['', ' ', '.', '-5', '1e3', '1.234', '1,234', '1,234.50', '1.234,50', 'abc', '1000000000000', null])(
		'does not guess what %p means',
		(text) => {
			expect(parseAmount(text)).toBeNull();
		}
	);

	it('keeps the four digits of a quantity', () => {
		expect(parseAmount('7.1234', QUANTITY_DIGITS)).toBe(7.1234);
		expect(parseAmount('7.12345', QUANTITY_DIGITS)).toBeNull();
	});

	it('does not take a quantity of which a number would lose the last digit', () => {
		expect(parseAmount('999999999998.0051', QUANTITY_DIGITS)).toBe(999999999998.0051);
		for (const text of ['999999999998.0053', '999999999998.0058']) {
			expect(parseAmount(text, QUANTITY_DIGITS)).toBeNull();
		}
		expect(parseAmount('500000000000.0053', QUANTITY_DIGITS)).toBe(500000000000.0053);
	});
});

describe('amountOf', () => {
	it.each([
		[160, 25, 4000],
		[7.5, 21.35, 160.13],
		// 1.005 is a little less than that in binary: counted in floats this would be 1.00.
		[1, 1.01, 1.01],
		[1.005, 1, 1.01],
		[0.3333, 100, 33.33],
		[999999999998.0051, 0.97, 969999999998.06],
		[0, 25, 0]
	])('takes %p times %p as %p', (quantity, unitPrice, amount) => {
		expect(amountOf(quantity, unitPrice)).toBe(amount);
	});
});

describe('days', () => {
	it('names the day of the API in a date field, also west of UTC', () => {
		inZone(WEST, () => {
			expect(dayField('2026-12-01')).toBe('2026-12-01');
			expect(dayField('2026-12-01T00:00:00.000Z')).toBe('2026-12-01');
		});
		expect(dayField(undefined)).toBe('');
	});

	it.each([
		[new Date(2026, 11, 28), { first: '2026-12-01', last: '2026-12-31' }],
		[new Date(2028, 1, 1), { first: '2028-02-01', last: '2028-02-29' }]
	])('finds the month of %p', (today, month) => {
		expect(monthOf(today)).toEqual(month);
	});
});

describe('runActions', () => {
	const open = (status: PayrollRunStatusEnum, ...held: PermissionsEnum[]) =>
		Object.entries(runActions(status, (permission) => held.includes(permission)))
			.filter(([, allowed]) => allowed)
			.map(([action]) => action);

	it.each([
		[PayrollRunStatusEnum.DRAFT, ['edit', 'submit', 'cancel'], []],
		[PayrollRunStatusEnum.PENDING_APPROVAL, ['cancel'], ['approve']],
		[PayrollRunStatusEnum.APPROVED, ['cancel'], ['process']],
		[PayrollRunStatusEnum.PROCESSING, ['cancel'], ['process']],
		[PayrollRunStatusEnum.PAID, [], []],
		[PayrollRunStatusEnum.CANCELLED, [], []]
	])('opens in %s the steps of each permission', (status, forEditor, forApprover) => {
		expect(open(status, ORG_PAYROLL_VIEW)).toEqual([]);
		expect(open(status, ORG_PAYROLL_VIEW, ORG_PAYROLL_EDIT)).toEqual(forEditor);
		expect(open(status, ORG_PAYROLL_VIEW, ORG_PAYROLL_APPROVE)).toEqual(forApprover);
	});
});

describe('lines', () => {
	const deduction = { category: PayrollItemCategoryEnum.DEDUCTION, type: PayrollItemTypeEnum.TAX_DEDUCTION };

	it('knows for every kind of line whether it adds to pay', () => {
		const earnings = Object.values(PayrollItemTypeEnum).filter(
			(type) => categoryOf(type) === PayrollItemCategoryEnum.EARNING
		);
		expect(earnings).toEqual(['BASIC_SALARY', 'ALLOWANCE', 'BONUS', 'COMMISSION', 'OVERTIME', 'OTHER_ADDITION']);
	});

	it('counts a deduction below zero, and nothing as minus zero', () => {
		expect(signedAmount(payrollLine('a', { amount: 5 }))).toBe(5);
		expect(signedAmount(payrollLine('a', { ...deduction, amount: 5 }))).toBe(-5);
		expect(Object.is(signedAmount(payrollLine('a', { ...deduction, amount: 0 })), 0)).toBe(true);
	});

	it('orders them as payslips: by person, earnings first, then as they were written', () => {
		const names = new Map([
			['b', 'Bruno'],
			['a', 'Ada'],
			['a2', 'Ada']
		]);
		const lines = [
			payrollLine('unknown', { employeeId: 'gone' }),
			payrollLine('bruno', { employeeId: 'b' }),
			payrollLine('ada-tax', { employeeId: 'a', ...deduction, createdAt: new Date(1) }),
			payrollLine('other-ada', { employeeId: 'a2' }),
			payrollLine('ada-bonus', { employeeId: 'a', createdAt: new Date(3) }),
			payrollLine('ada-salary', { employeeId: 'a', createdAt: new Date(2) })
		];
		expect(linesInOrder(lines, names).map(({ line }) => line.id)).toEqual([
			'ada-salary',
			'ada-bonus',
			'ada-tax',
			'other-ada',
			'bruno',
			'unknown'
		]);
	});

	it('leaves the rows it was given as they were', () => {
		const rows = [{ name: 'B' }, { name: null }, { name: 'A' }];
		expect(inNameOrder(rows).map(({ name }) => name)).toEqual(['A', 'B', null]);
		expect(rows[0].name).toBe('B');
	});
});

describe('what the API answered', () => {
	it.each([
		[404, 'notFound'],
		[403, 'forbidden'],
		[500, 'error'],
		[0, 'error']
	])('shows a load that ended with %p as %p', (status, view) => {
		expect(viewOfLoadError(refusal(status))).toBe(view);
	});

	it('explains a refusal and keeps what the API said', () => {
		expect(payrollError(refusal(400, ['one', 'two']))).toEqual({
			key: 'PAYROLL.ERRORS.ACTION',
			detail: 'one; two'
		});
		expect(payrollError(refusal(403, 'no'))).toEqual({ key: 'PAYROLL.ERRORS.FORBIDDEN', detail: 'no' });
		expect(payrollError({ status: 0, error: { type: 'error' } })).toEqual({
			key: 'PAYROLL.ERRORS.ACTION',
			detail: ''
		});
	});
});

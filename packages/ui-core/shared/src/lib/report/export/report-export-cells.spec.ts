import { IEmployee } from '@gauzy/contracts';
import { reportAmount, reportEmployeeName } from './report-export-cells';

describe('reportEmployeeName', () => {
	it.each([
		['the full name', { fullName: 'Ada Lovelace', user: { name: 'ada' } }, 'Ada Lovelace'],
		['the name of the user', { user: { name: 'Ada Lovelace' } }, 'Ada Lovelace'],
		['the first and last name', { user: { firstName: 'Ada', lastName: 'Lovelace' } }, 'Ada Lovelace'],
		['the only name there is', { user: { firstName: 'Ada' } }, 'Ada'],
		['nothing for an employee without a user', { id: 'e-1' }, ''],
		['nothing for no employee', null, '']
	])('reads %s', (_label, employee, expected) => {
		expect(reportEmployeeName(employee as unknown as IEmployee)).toBe(expected);
	});
});

describe('reportAmount', () => {
	it.each([
		['a number', 1234.5, 1234.5],
		['a decimal answered as text', '1234.50', 1234.5],
		['a refund', -20, -20],
		['a real zero', 0, 0]
	])('keeps %s as a plain number', (_label, amount, expected) => {
		expect(reportAmount(amount)).toBe(expected);
	});

	it.each([
		['null', null],
		['undefined', undefined],
		['an empty text', ''],
		['a text that is not a number', 'n/a']
	])('leaves the cell empty, not zero, for %s', (_label, amount) => {
		expect(reportAmount(amount)).toBeNull();
	});
});

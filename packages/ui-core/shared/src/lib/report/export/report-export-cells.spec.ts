import { TestBed } from '@angular/core/testing';
import moment from 'moment-timezone';
import { NEVER } from 'rxjs';
import { IEmployee } from '@gauzy/contracts';
import { Store } from '@gauzy/ui-core/core';
import { DateFormatPipe } from '../../pipes/date-format.pipe';
import { reportAmount, reportEmployeeName, reportGridDay } from './report-export-cells';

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

describe('reportGridDay', () => {
	afterEach(() => {
		moment.tz.setDefault();
		TestBed.resetTestingModule();
	});

	it.each([
		['America/New_York', '2026-09-30'],
		['UTC', '2026-10-01'],
		['Asia/Tokyo', '2026-10-01']
	])('names the day the grid shows in %s', (timeZone, expected) => {
		moment.tz.setDefault(timeZone);
		TestBed.configureTestingModule({
			providers: [{ provide: Store, useValue: { selectedOrganization$: NEVER, preferredLanguage$: NEVER } }]
		});
		// What the templates of the grids write the day with
		const pipe = TestBed.runInInjectionContext(() => new DateFormatPipe());

		expect(reportGridDay('2026-10-01')).toBe(expected);
		expect(reportGridDay('2026-10-01')).toBe(pipe.transform('2026-10-01', 'en', 'YYYY-MM-DD'));
	});

	it.each([
		['no day', null],
		['an empty text', ''],
		['a text that is not a day', 'Invalid date']
	])('leaves the cell empty for %s', (_label, date) => {
		expect(reportGridDay(date)).toBe('');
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

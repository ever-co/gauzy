import { Injector, runInInjectionContext } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { of, Subject, throwError } from 'rxjs';
import { ConsoleRead, consoleRead } from './console-read';
import { changeRefusalKey, errorMessageOf, refusalOf } from './console-refusal';
import { endOfDay, startOfDay, startOfNextDay } from './day-range';

const answered = (status: number, code?: string) => ({ status, error: code ? { code } : {} });

describe('refusalOf', () => {
	it.each([
		[answered(403, 'ADMIN_OPERATOR_REQUIRED'), 'operator'],
		[answered(403, 'ADMIN_OPERATOR_NOT_NAMED'), 'operator-not-named'],
		[answered(403), 'permission'],
		[answered(401), 'permission'],
		[answered(404), 'off'],
		[answered(404, 'RESOURCE_NOT_FOUND'), 'not-found'],
		[answered(404, 'JOB_DEAD_LETTER_NOT_FOUND'), 'not-found'],
		[answered(500), 'failed'],
		[{ status: 0, error: null }, 'failed'],
		[new Error('offline'), 'failed']
	])('reads %j as %s', (error, refusal) => {
		expect(refusalOf(error)).toBe(refusal);
	});

	it('has a text for a change nobody foresaw, and keeps what the API wrote', () => {
		expect(changeRefusalKey('ENTITY_VERSION_CONFLICT')).toBe('ADMIN_CONSOLE.ERRORS.CHANGED_MEANWHILE');
		expect(changeRefusalKey('SOMETHING_NEW')).toBe('ADMIN_CONSOLE.ERRORS.NOT_SAVED');
		expect(errorMessageOf({ error: { message: ['reason is too long', 7] } })).toBe('reason is too long');
		expect(errorMessageOf({ error: '<html>' })).toBeNull();
	});
});

describe('ConsoleRead', () => {
	it('lets the newer of two requests win, whichever answers first', () => {
		const read = new ConsoleRead<string>();
		const slow = new Subject<string>();
		read.start(slow);
		read.start(of('new'));
		slow.next('old');
		expect(read.answer()).toBe('new');
		expect(read.loading()).toBe(false);
	});

	it('keeps the last answer through a refresh and a failure, and drops it once the API refuses the person', () => {
		const read = new ConsoleRead<string>();
		read.start(of('first'));
		read.start(new Subject<string>());
		expect([read.answer(), read.loading()]).toEqual(['first', true]);
		read.start(throwError(() => answered(500)));
		expect([read.answer(), read.refusal()]).toEqual(['first', 'failed']);
		const told = jest.fn();
		read.start(
			throwError(() => answered(403)),
			told
		);
		expect([read.answer(), read.refusal()]).toEqual([null, 'permission']);
		expect(told).toHaveBeenCalledWith('permission');
		read.start(of('again'), told);
		expect(told).toHaveBeenLastCalledWith(null);
	});

	it('ends with the component it was made in', () => {
		const answer = new Subject<string>();
		const read = runInInjectionContext(TestBed.inject(Injector), () => consoleRead<string>());
		read.start(answer);
		TestBed.resetTestingModule();
		expect(answer.observed).toBe(false);
	});
});

describe('A range of days', () => {
	it('runs from the first instant of its first day to the last of its last day, in local time', () => {
		expect(startOfDay('2026-12-20')).toEqual(new Date(2026, 11, 20));
		expect(endOfDay('2026-12-31')).toEqual(new Date(2026, 11, 31, 23, 59, 59, 999));
		expect(startOfNextDay('2026-12-31')).toEqual(new Date(2027, 0, 1));
	});

	it('is open where a field is empty or unfinished', () => {
		expect(startOfDay('')).toBeNull();
		expect(endOfDay('2026-1')).toBeNull();
	});
});

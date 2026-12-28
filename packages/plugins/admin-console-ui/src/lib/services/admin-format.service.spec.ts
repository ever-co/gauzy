import { TestBed } from '@angular/core/testing';
import { TranslateService } from '@ngx-translate/core';
import { AdminFormatService } from './admin-format.service';

describe('AdminFormatService', () => {
	let format: AdminFormatService;

	beforeEach(() => {
		TestBed.inject(TranslateService).use('en');
		format = TestBed.inject(AdminFormatService);
	});

	it.each([
		[null, '–'],
		[0, '0 ms'],
		[850, '850 ms'],
		[12_400, '12.4 sec'],
		[59_600, '1 min'],
		[185_000, '3 min 5 sec'],
		[3_600_000, '1 hr'],
		[7_800_000, '2 hr 10 min'],
		[93_600_000, '1 day 2 hr']
	])('writes %p milliseconds as %p', (milliseconds, text) => {
		expect(format.duration(milliseconds)).toBe(text);
	});

	it('writes dates in the language of the app, and a dash for none', () => {
		const instant = new Date(2026, 11, 28, 14, 5, 9).toISOString();
		const plain = (text: string) => text.replace(/\s/g, ' ');
		expect(plain(format.dateTime(instant))).toBe('Dec 28, 2026, 2:05:09 PM');
		expect(format.day(instant)).toBe('Dec 28');
		expect(plain(format.dayAndHour(instant))).toBe('Dec 28, 2:05 PM');
		expect(format.dateTime(null)).toBe('–');
		expect(format.dateTime('not a date')).toBe('–');
		TestBed.inject(TranslateService).use('de');
		expect(format.dateTime(instant)).toBe('28.12.2026, 14:05:09');
		expect(format.day(instant)).toBe('28. Dez.');
	});

	it('says how long ago an instant was, and never that it is to come', () => {
		const now = new Date('2026-12-20T12:00:00.000Z');
		expect(format.ago('2026-12-20T11:59:40.000Z', now)).toBe('20 seconds ago');
		expect(format.ago('2026-12-20T09:00:00.000Z', now)).toBe('3 hours ago');
		expect(format.ago('2026-12-10T12:00:00.000Z', now)).toBe('10 days ago');
		// A clock a little ahead of this one.
		expect(format.ago('2026-12-20T12:00:05.000Z', now)).toBe('0 seconds ago');
		expect(format.ago(null, now)).toBe('–');
	});

	it('never rounds a success rate up to all', () => {
		expect(format.successRate(14, 0)).toBe('100%');
		expect(format.successRate(5_000, 1)).toBe('99.9%');
		expect(format.successRate(3, 1)).toBe('66.6%');
		expect(format.successRate(0, 0)).toBeNull();
	});

	it('writes an interval in words and leaves a cron expression to be shown as it is', () => {
		expect(format.interval('every:300000')).toBe('5 min');
		expect(format.interval('0 6 * * *')).toBeNull();
		expect(format.interval(null)).toBeNull();
	});

	it('writes sizes', () => {
		expect(format.bytes(512)).toBe('512 byte');
		expect(format.bytes(1_432)).toBe('1.4 kB');
	});

	it('uses the language the app is shown in', () => {
		TestBed.inject(TranslateService).use('de');
		expect(format.number(1_204)).toBe('1.204');
		expect(format.duration(12_400)).toBe('12,4 Sek.');
	});
});

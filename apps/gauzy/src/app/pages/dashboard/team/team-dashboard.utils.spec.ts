jest.mock('@gauzy/ui-core/common', () => ({ AVATAR_DEFAULT_SVG: 'avatar-default.svg' }));

import * as moment from 'moment-timezone';
import { activityOf, workPeriodOf } from './team-dashboard.utils';

describe('activityOf', () => {
	it('weights by tracked time: active seconds over tracked seconds', () => {
		expect(
			activityOf([
				{ id: 'a', overall: 600, duration: 600 },
				{ id: 'b', overall: 0, duration: 1800 }
			])
		).toBe(25);
	});

	it('keeps each team to its own slots: 100% on one team and 0% on another stay apart', () => {
		const teamA = [{ id: 'a1', overall: 600, duration: 600 }];
		const teamB = [{ id: 'b1', overall: 0, duration: 600 }];

		expect(activityOf(teamA)).toBe(100);
		expect(activityOf(teamB)).toBe(0);
		// The employee-wide figure the daily report gives both teams.
		expect(activityOf([...teamA, ...teamB])).toBe(50);
	});

	it('counts a slot shared by several logs once', () => {
		const slot = { id: 's', overall: 300, duration: 600 };
		expect(activityOf([slot, slot, { id: 't', overall: 600, duration: 600 }])).toBe(75);
	});

	it('is null when there is nothing to measure', () => {
		expect(activityOf([])).toBeNull();
		expect(activityOf([{ id: 'z', overall: 0, duration: 0 }])).toBeNull();
	});
});

describe('workPeriodOf', () => {
	it('is the time between the working hours', () => {
		expect(workPeriodOf({ defaultStartTime: '09:00', defaultEndTime: '17:00' })).toBe(28800);
	});

	it('runs into the next day when the hours end before they start', () => {
		expect(workPeriodOf({ defaultStartTime: '22:00', defaultEndTime: '06:00' })).toBe(28800);
	});

	it('is not moved by a clock change on the current day', () => {
		// New York's clocks go back an hour on this day.
		jest.useFakeTimers().setSystemTime(new Date('2026-11-01T12:00:00Z'));
		moment.tz.setDefault('America/New_York');
		try {
			expect(workPeriodOf({ defaultStartTime: '23:30', defaultEndTime: '00:00' })).toBe(1800);
			expect(workPeriodOf({ defaultStartTime: '00:00', defaultEndTime: '08:00' })).toBe(28800);
		} finally {
			moment.tz.setDefault();
			jest.useRealTimers();
		}
	});

	it('is a whole day without working hours', () => {
		expect(workPeriodOf({} as Parameters<typeof workPeriodOf>[0])).toBe(86400);
		expect(workPeriodOf(null)).toBe(86400);
	});
});

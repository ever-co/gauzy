import { IHubstaffTimeSlotActivity, TimeLogType } from '@gauzy/contracts';
import {
	activityWindows,
	sessionsByProject,
	sessionsFromSlots,
	splitAtWindowEnd,
	uniqueSlots
} from './hubstaff-time-import';

/** A ten-minute Hubstaff slot. */
function slot(id: number, user: number, startsAt: string, extra: Partial<IHubstaffTimeSlotActivity> = {}): IHubstaffTimeSlotActivity {
	return {
		id,
		date: startsAt.slice(0, 10),
		time_slot: new Date(startsAt),
		starts_at: new Date(startsAt),
		user_id: user,
		project_id: 100,
		task_id: 500,
		keyboard: 10,
		mouse: 20,
		overall: 30,
		tracked: 600,
		input_tracked: 600,
		tracks_input: true,
		billable: true,
		paid: false,
		client_invoiced: false,
		team_invoiced: false,
		immutable: false,
		time_type: 'normal',
		client: 'windows',
		...extra
	} as IHubstaffTimeSlotActivity;
}

describe('Hubstaff imported time', () => {
	describe('sessionsFromSlots', () => {
		it('gives two people who tracked the same hour on one project a session each', () => {
			const sessions = sessionsFromSlots([
				slot(1, 7, '2026-12-01T09:00:00Z'),
				slot(2, 8, '2026-12-01T09:00:00Z'),
				slot(3, 7, '2026-12-01T09:10:00Z'),
				slot(4, 8, '2026-12-01T09:10:00Z')
			]);

			expect(sessions).toHaveLength(2);
			expect(sessions.map((session) => [session.user_id, session.timeSlots.map(({ id }) => id)])).toEqual([
				[7, [1, 3]],
				[8, [2, 4]]
			]);
			for (const session of sessions) {
				expect(session.startedAt.toISOString()).toBe('2026-12-01T09:00:00.000Z');
				expect(session.stoppedAt.toISOString()).toBe('2026-12-01T09:20:00.000Z');
			}
		});

		it('gives one person’s two tasks a session each', () => {
			const sessions = sessionsFromSlots([
				slot(1, 7, '2026-12-01T09:00:00Z', { task_id: 501 }),
				slot(2, 7, '2026-12-01T09:10:00Z', { task_id: 502 })
			]);

			expect(sessions.map(({ task_id }) => task_id)).toEqual([501, 502]);
		});

		it('joins slots that touch or overlap, and splits at a gap', () => {
			const sessions = sessionsFromSlots([
				slot(1, 7, '2026-12-01T09:00:00Z'),
				slot(2, 7, '2026-12-01T09:10:00Z'),
				slot(3, 7, '2026-12-01T09:15:00Z', { tracked: 300 }),
				slot(4, 7, '2026-12-01T11:00:00Z')
			]);

			expect(sessions.map(({ startedAt, stoppedAt }) => [startedAt.toISOString(), stoppedAt.toISOString()])).toEqual([
				['2026-12-01T09:00:00.000Z', '2026-12-01T09:20:00.000Z'],
				['2026-12-01T11:00:00.000Z', '2026-12-01T11:10:00.000Z']
			]);
		});

		it('joins slots that arrive out of order', () => {
			const sessions = sessionsFromSlots([slot(2, 7, '2026-12-01T09:10:00Z'), slot(1, 7, '2026-12-01T09:00:00Z')]);

			expect(sessions).toHaveLength(1);
			expect(sessions[0].startedAt.toISOString()).toBe('2026-12-01T09:00:00.000Z');
		});

		it('maps a session under the id one person’s time was imported under before, so it is recognized again', () => {
			// Before: the id of the last slot, in Hubstaff's order, of the day the first slot is on.
			const [session] = sessionsFromSlots([
				slot(11, 7, '2026-12-01T23:40:00Z'),
				slot(12, 7, '2026-12-01T23:50:00Z'),
				slot(13, 7, '2026-12-02T00:00:00Z', { date: '2026-12-02' })
			]);

			expect(session.id).toBe('12');
			expect(session.date).toBe('2026-12-01');
		});

		it('keeps the kind of the session’s last slot', () => {
			const [session] = sessionsFromSlots([
				slot(1, 7, '2026-12-01T09:00:00Z', { client: 'windows' }),
				slot(2, 7, '2026-12-01T09:10:00Z', { client: 'web' })
			]);

			expect(session.logType).toBe(TimeLogType.MANUAL);
		});

		it('leaves out a slot without a person, and answers nothing for nothing', () => {
			expect(sessionsFromSlots([slot(1, undefined as never, '2026-12-01T09:00:00Z')])).toEqual([]);
			expect(sessionsFromSlots([])).toEqual([]);
			expect(sessionsFromSlots(undefined as never)).toEqual([]);
		});
	});

	describe('activityWindows', () => {
		it('reads a 21-day range in three windows of seven days', () => {
			expect(activityWindows('2026-11-01', '2026-11-22')).toEqual([
				{ start: '2026-11-01', stop: '2026-11-08' },
				{ start: '2026-11-08', stop: '2026-11-15' },
				{ start: '2026-11-15', stop: '2026-11-22' }
			]);
		});

		it('ends the last window at the range’s end', () => {
			expect(activityWindows('2026-11-01', '2026-11-09')).toEqual([
				{ start: '2026-11-01', stop: '2026-11-08' },
				{ start: '2026-11-08', stop: '2026-11-09' }
			]);
		});

		it('keeps a range of seven days or less whole', () => {
			expect(activityWindows('2026-11-01', '2026-11-08')).toEqual([{ start: '2026-11-01', stop: '2026-11-08' }]);
			expect(activityWindows('2026-11-01', '2026-11-01')).toEqual([{ start: '2026-11-01', stop: '2026-11-01' }]);
		});

		it('reads nothing for a range that ends before it starts', () => {
			expect(activityWindows('2026-11-10', '2026-11-03')).toEqual([]);
		});
	});

	describe('splitAtWindowEnd', () => {
		it('holds back a session that may go on in the next window', () => {
			const sessions = sessionsFromSlots([
				slot(1, 7, '2026-11-05T09:00:00Z'),
				slot(2, 8, '2026-11-07T23:50:00Z')
			]);

			const { ready, open } = splitAtWindowEnd(sessions, '2026-11-08');

			expect(ready.map(({ user_id }) => user_id)).toEqual([7]);
			expect(open.map(({ user_id }) => user_id)).toEqual([8]);
		});

		it('completes every session in the last window', () => {
			const sessions = sessionsFromSlots([slot(2, 8, '2026-11-07T23:50:00Z')]);

			expect(splitAtWindowEnd(sessions, undefined)).toEqual({ ready: sessions, open: [] });
		});

		it('joins a held-back session with the next window’s slots into one', () => {
			const first = splitAtWindowEnd(sessionsFromSlots([slot(1, 7, '2026-11-07T23:50:00Z')]), '2026-11-08');
			const carried = first.open.flatMap(({ timeSlots }) => timeSlots);

			const next = sessionsFromSlots(uniqueSlots([...carried, slot(1, 7, '2026-11-07T23:50:00Z'), slot(2, 7, '2026-11-08T00:00:00Z', { date: '2026-11-08' })]));

			expect(next).toHaveLength(1);
			expect(next[0].timeSlots.map(({ id }) => id)).toEqual([1, 2]);
		});
	});

	it('groups sessions by their Hubstaff project', () => {
		const sessions = sessionsFromSlots([
			slot(1, 7, '2026-12-01T09:00:00Z', { project_id: 100 }),
			slot(2, 7, '2026-12-01T09:00:00Z', { project_id: 200 })
		]);

		expect([...sessionsByProject(sessions).keys()]).toEqual(['100', '200']);
	});
});

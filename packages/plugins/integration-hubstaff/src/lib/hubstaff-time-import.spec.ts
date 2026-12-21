import { IHubstaffTimeSlotActivity, TimeLogType } from '@gauzy/contracts';
import {
	activityWindows,
	HubstaffSessionIssue,
	IHubstaffStoredLog,
	planExtension,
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

describe('planExtension — a session never stores the same hours twice, nor changes time it must not', () => {
	const at = (hhmm: string) => new Date(`2026-11-02T${hhmm}:00Z`);
	const session = (from: string, to: string) => ({ startedAt: at(from), stoppedAt: at(to) });
	const log = (id: string, from: string, to: string, extra: Partial<IHubstaffStoredLog> = {}): IHubstaffStoredLog => ({
		id,
		startedAt: at(from),
		stoppedAt: at(to),
		importedHere: true,
		sameWork: true,
		locked: false,
		edited: false,
		holdsSessionSlots: false,
		...extra
	});

	it('creates a log when no imported log of the same work is over or next to the session', () => {
		expect(planExtension(session('09:00', '10:00'), [])).toEqual({ kind: 'create' });
		expect(planExtension(session('09:00', '10:00'), [log('other-day', '11:00', '12:00')])).toEqual({ kind: 'create' });
	});

	it('changes nothing when the same window is imported again', () => {
		const stored = log('log-1', '09:00', '10:00');

		expect(planExtension(session('09:00', '10:00'), [stored])).toEqual({ kind: 'covered', log: stored });
		expect(planExtension(session('09:10', '09:50'), [stored])).toEqual({ kind: 'covered', log: stored });
	});

	it('grows the imported log when its session came back longer', () => {
		const stored = log('log-1', '09:00', '09:30');

		expect(planExtension(session('09:00', '10:00'), [stored])).toEqual({
			kind: 'extend',
			log: stored,
			startedAt: at('09:00'),
			stoppedAt: at('10:00')
		});
	});

	it('grows the imported log a window edge cut, the session starting where it stops', () => {
		const stored = log('log-1', '23:00', '23:59');

		expect(planExtension({ startedAt: at('23:59'), stoppedAt: new Date('2026-11-03T00:40:00Z') }, [stored])).toEqual({
			kind: 'extend',
			log: stored,
			startedAt: at('23:00'),
			stoppedAt: new Date('2026-11-03T00:40:00Z')
		});
	});

	it('joins the imported logs a session bridges into the first, the others deleted', () => {
		const first = log('log-1', '09:00', '09:30');
		const second = log('log-2', '10:00', '10:30');

		expect(planExtension(session('09:20', '10:10'), [second, first])).toEqual({
			kind: 'merge',
			keep: first,
			remove: [second],
			startedAt: at('09:00'),
			stoppedAt: at('10:30')
		});
	});

	it('finishes a merge that grew the kept log and stopped before deleting the logs it grew over', () => {
		const kept = log('kept', '09:00', '10:30');
		const left = log('left', '10:00', '10:30');

		expect(planExtension(session('09:20', '10:10'), [kept, left])).toEqual({
			kind: 'merge',
			keep: kept,
			remove: [left],
			startedAt: at('09:00'),
			stoppedAt: at('10:30')
		});
	});

	it('leaves a merge unfinished while a log it grew over, or the kept log, may not change', () => {
		const kept = log('kept', '09:00', '10:30');

		for (const stuck of [{ locked: true }, { edited: true }]) {
			const left = log('left', '10:00', '10:30', stuck);
			expect(planExtension(session('09:20', '10:10'), [kept, left])).toEqual({ kind: 'covered', log: kept });
			const lockedKept = log('kept', '09:00', '10:30', stuck);
			expect(planExtension(session('09:20', '10:10'), [lockedKept, log('left', '10:00', '10:30')])).toEqual({
				kind: 'covered',
				log: lockedKept
			});
		}
	});

	it('maps a session to the combined log an earlier import stored for touching tasks', () => {
		const combined = log('combined', '09:00', '10:00', { sameWork: false, holdsSessionSlots: true });

		expect(planExtension(session('09:20', '09:40'), [combined])).toEqual({ kind: 'covered', log: combined });
	});

	it('stores a session of its own beside a log of other work that holds less of its time, or not its slots', () => {
		// Another task's log, stored over part of the session's time
		const overlapping = log('other-task', '09:00', '09:10', { sameWork: false, holdsSessionSlots: true });
		expect(planExtension(session('09:05', '09:15'), [overlapping])).toEqual({ kind: 'create' });
		// Another task's log over all of its time, stored by this import: the session's slots are not in it
		const around = log('other-task', '09:00', '10:00', { sameWork: false });
		expect(planExtension(session('09:20', '09:40'), [around])).toEqual({ kind: 'create' });
	});

	it('never changes a log on an approved or billed timesheet: the session over it is listed', () => {
		const approved = log('log-1', '09:00', '09:30', { locked: true });

		expect(planExtension(session('09:00', '10:00'), [approved])).toEqual({
			kind: 'skip',
			reason: HubstaffSessionIssue.LOCKED,
			logs: [approved]
		});
	});

	it('lists the whole session over a locked or edited log, though another imported log touches it', () => {
		for (const [stuck, reason] of [
			[{ locked: true }, HubstaffSessionIssue.LOCKED],
			[{ edited: true }, HubstaffSessionIssue.EDITED]
		] as const) {
			const blocking = log('log-1', '09:00', '09:30', stuck);
			const touching = log('log-2', '10:00', '10:30');

			expect(planExtension(session('09:20', '10:00'), [blocking, touching])).toEqual({
				kind: 'skip',
				reason,
				logs: [blocking]
			});
		}
	});

	it('changes nothing for a session an approved log already holds', () => {
		const approved = log('log-1', '09:00', '10:00', { locked: true });

		expect(planExtension(session('09:00', '10:00'), [approved])).toEqual({ kind: 'covered', log: approved });
	});

	it('never changes a log a person changed after its import: the session over it is listed', () => {
		const edited = log('log-1', '09:00', '09:30', { edited: true });

		expect(planExtension(session('09:00', '10:00'), [edited])).toEqual({
			kind: 'skip',
			reason: HubstaffSessionIssue.EDITED,
			logs: [edited]
		});
	});

	it('never changes a Hubstaff log of the same work that another connection imported', () => {
		const foreign = log('log-1', '09:00', '09:30', { importedHere: false });

		expect(planExtension(session('09:00', '10:00'), [foreign])).toEqual({
			kind: 'skip',
			reason: HubstaffSessionIssue.NOT_IMPORTED_HERE,
			logs: [foreign]
		});
	});

	it('stores the session beside a locked or edited log it only touches, growing the others', () => {
		const approved = log('approved', '08:00', '09:00', { locked: true });
		const next = log('next', '10:00', '10:30');

		expect(planExtension(session('09:00', '09:40'), [approved])).toEqual({ kind: 'create' });
		expect(planExtension(session('09:00', '10:00'), [approved, next])).toEqual({
			kind: 'extend',
			log: next,
			startedAt: at('09:00'),
			stoppedAt: at('10:30')
		});
	});

	it('stops a session over a locked or edited log of other work, though storing it would change none of that log', () => {
		const approved = log('approved', '09:00', '09:30', { sameWork: false, locked: true });
		const edited = log('edited', '09:00', '09:30', { sameWork: false, edited: true });
		const elsewhere = log('elsewhere', '09:00', '09:30', { sameWork: false, importedHere: false, locked: true });

		expect(planExtension(session('09:00', '10:00'), [approved])).toEqual({
			kind: 'skip',
			reason: HubstaffSessionIssue.LOCKED,
			logs: [approved]
		});
		expect(planExtension(session('09:00', '10:00'), [elsewhere])).toEqual({
			kind: 'skip',
			reason: HubstaffSessionIssue.LOCKED,
			logs: [elsewhere]
		});
		expect(planExtension(session('09:00', '10:00'), [edited])).toEqual({
			kind: 'skip',
			reason: HubstaffSessionIssue.EDITED,
			logs: [edited]
		});
		// Only next to it, it keeps its time and the session is stored beside it
		expect(planExtension(session('09:30', '10:00'), [approved, edited])).toEqual({ kind: 'create' });
	});
});

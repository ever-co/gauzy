import { addDays, subDays } from 'date-fns';
import {
	buildGoalRows,
	countGoalStates,
	countStatuses,
	loadTimeFrames,
	otherTimeFrames,
	paceOf
} from './time-frame-view';

const SCOPE = { organizationId: 'o', tenantId: 't' };
const now = new Date();
const timeFrame = (values: Record<string, unknown> = {}): any => ({
	id: 't1',
	name: 'Q4-2026',
	status: 'Active',
	startDate: subDays(now, 50),
	endDate: addDays(now, 50),
	goals: [],
	...values
});

describe('time frame page', () => {
	it('reads the time frames by start date, each with the objectives due in it', async () => {
		const goals = [{ id: 'g1', deadline: 'Q4-2026' }, { id: 'g2', deadline: 'Q3-2026' }];
		const items = [
			{ id: 't1', name: 'Q4-2026', startDate: '2026-10-01' },
			{ id: 't2', name: 'Q3-2026', startDate: '2026-07-01' }
		];
		const records = await loadTimeFrames(
			{ getAllTimeFrames: async () => ({ items, count: 2 }) } as any,
			{ getAllGoals: async () => ({ items: goals, count: 2 }) } as any,
			SCOPE
		);

		expect(records.map(({ id, goals: own }) => [id, own.map((goal) => goal.id)])).toEqual([
			['t2', ['g2']],
			['t1', ['g1']]
		]);
	});

	it('shows a time frame even when its objectives cannot be read, which is not to have none', async () => {
		const [record] = await loadTimeFrames(
			{ getAllTimeFrames: async () => ({ items: [{ id: 't1', name: 'Q4-2026' }], count: 1 }) } as any,
			{ getAllGoals: () => Promise.reject(new Error('500')) } as any,
			SCOPE
		);

		expect(record.goals).toBeNull();
		expect(paceOf(record)).toEqual({ progress: null, elapsed: null, expected: null, lead: null });
		expect(buildGoalRows(record, 'Acme', 'en')).toEqual([]);
	});

	it('states how far the progress is from a steady pace', () => {
		const { progress, elapsed, expected, lead } = paceOf(timeFrame({ goals: [{ progress: 20 }, { progress: 40 }] }));

		expect(progress).toBe(30);
		expect(elapsed).toBeGreaterThanOrEqual(49);
		expect(elapsed).toBeLessThanOrEqual(51);
		expect(expected).toBe(elapsed);
		expect(lead).toBe(30 - elapsed);
	});

	it('expects nothing more once everything is complete, and nothing without objectives', () => {
		expect(paceOf(timeFrame({ goals: [{ progress: 100 }] }))).toMatchObject({ progress: 100, expected: null, lead: null });

		const empty = paceOf(timeFrame());
		expect(empty).toMatchObject({ progress: null, expected: null, lead: null });
		// The time that has passed is still known.
		expect(empty.elapsed).not.toBeNull();
	});

	it('lists the objectives with their key results', () => {
		const [own, organizations] = buildGoalRows(
			timeFrame({
				goals: [
					{
						id: 'g1',
						name: 'Grow',
						level: 'Employee',
						progress: 60,
						ownerEmployee: { user: { name: 'Sam' } },
						keyResults: [
							{
								id: 'k1',
								name: 'Signups',
								type: 'Numerical',
								update: 5000,
								targetValue: 10000,
								unit: 'signups',
								progress: 50,
								status: 'off track'
							},
							{ id: 'k2', name: 'Launch', type: 'True/False', progress: 100, status: 'on track' }
						]
					},
					{ id: 'g2', name: 'Hire', level: 'Organization', progress: 0 }
				]
			}),
			'Acme',
			'en'
		);

		// An objective has the worst status of its key results.
		expect(own).toMatchObject({
			owner: 'Sam',
			levelKey: 'GOALS_PAGE.LEVELS.EMPLOYEE',
			done: 1,
			status: 'OFF_TRACK',
			progress: 60
		});
		expect(own.keyResults[0]).toMatchObject({ current: '5,000', target: '10,000 signups', status: 'OFF_TRACK' });
		expect(own.keyResults[1]).toMatchObject({ current: null, target: null, status: 'ON_TRACK', expected: null });
		expect(organizations).toMatchObject({ owner: 'Acme', done: 0, status: 'NONE', keyResults: [] });
	});

	it('counts the objectives by progress and the key results by status', () => {
		const rows = buildGoalRows(
			timeFrame({
				goals: [
					{ id: '1', progress: 100, keyResults: [{ id: 'a', status: 'on track' }, { id: 'b', status: null }] },
					{ id: '2', progress: 40, keyResults: [{ id: 'c', status: 'on track' }] },
					{ id: '3', progress: 0 }
				]
			}),
			'Acme',
			'en'
		);

		expect(countGoalStates(rows).map(({ count }) => count)).toEqual([1, 1, 1]);
		expect(countStatuses(rows.flatMap(({ keyResults }) => keyResults))).toEqual([
			{ status: 'ON_TRACK', count: 2 },
			{ status: 'NEEDS_ATTENTION', count: 0 },
			{ status: 'OFF_TRACK', count: 0 },
			{ status: 'NONE', count: 1 }
		]);
	});

	it('counts an objective by its progress before it is rounded, as the average does', () => {
		const rows = buildGoalRows(
			timeFrame({
				goals: [
					{ id: '1', progress: 99.6 },
					{ id: '2', progress: 0.4 }
				]
			}),
			'Acme',
			'en'
		);

		expect(rows.map(({ progress }) => progress)).toEqual([100, 0]);
		expect(countGoalStates(rows).map(({ count }) => count)).toEqual([0, 2, 0]);
		expect(paceOf(timeFrame({ goals: [{ progress: 99.6 }] })).progress).toBe(99);
	});

	it('lists the other time frames, the latest first, with their progress', () => {
		const timeFrames = [
			timeFrame({ id: 'old', startDate: '2026-01-01', endDate: '2026-03-31', goals: [{ progress: 100 }] }),
			timeFrame(),
			timeFrame({ id: 'new', startDate: '2027-01-01', endDate: '2027-03-31', goals: null })
		];

		expect(otherTimeFrames('t1', timeFrames).map(({ id, goals, progress }) => [id, goals, progress])).toEqual([
			['new', null, null],
			['old', 1, 100]
		]);
	});
});

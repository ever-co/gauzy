import { ITask } from '@gauzy/contracts';
import {
	BACKLOG_COLUMN,
	BACKLOG_PAGES_MAX,
	backlogNarrowed,
	canShowMore,
	canStartSprint,
	newSprintStatus,
	overlappingSprint,
	sprintToFollow,
	estimateHours,
	filterPlanningTasks,
	hoursText,
	isAiPerson,
	isFinishedTask,
	isNarrowColumn,
	isOnTask,
	loadByPerson,
	loadPercent,
	NEXT_SPRINT_COLUMN,
	personCapacityHours,
	planningSprints,
	sprintColumnFacts,
	workingDays
} from './sprint-planning';

const sprint = (id: string, start: string, end: string, extra: Record<string, unknown> = {}) => ({
	id,
	name: `Sprint ${id}`,
	startDate: new Date(start),
	endDate: new Date(end),
	...extra
});

const task = (id: string, extra: Partial<ITask> = {}): ITask =>
	({ id, title: `Task ${id}`, members: [], ...extra }) as unknown as ITask;

const member = (id: string) => ({ id }) as never;

describe('sprint planning', () => {
	describe('planningSprints', () => {
		const now = new Date(2026, 11, 17, 12).getTime();

		it('takes the open sprints, earliest first, and marks the one running today', () => {
			const sprints = [
				sprint('52', '2026-12-21T00:00:00', '2026-12-25T23:59:00', { status: 'upcoming' }),
				sprint('51', '2026-12-14T00:00:00', '2026-12-18T23:59:00', { status: 'active' }),
				sprint('50', '2026-12-07T00:00:00', '2026-12-11T23:59:00', { status: 'completed' })
			];
			const planned = planningSprints(sprints, now);
			expect(planned.columns.map((s) => s.id)).toEqual(['51', '52']);
			expect(planned.current?.id).toBe('51');
		});

		it('leaves out a sprint switched off by the old Complete button, and has no current one without open sprints', () => {
			const planned = planningSprints([sprint('49', '2026-11-30', '2026-12-04', { isActive: false })], now);
			expect(planned.columns).toEqual([]);
			expect(planned.current).toBeNull();
		});

		it('leaves out a sprint without dates', () => {
			expect(planningSprints([{ id: 'x', name: 'x', startDate: null, endDate: null }], now).columns).toEqual([]);
		});
	});

	it('starts a new sprint only when none is open (one sprint at a time)', () => {
		expect(canStartSprint([])).toBe(true);
		expect(canStartSprint([{ id: 'a', status: 'completed' }])).toBe(true);
		// An open sprint without dates cannot be planned around.
		expect(canStartSprint([{ id: 'a', status: 'active' }])).toBe(false);
		expect(canStartSprint([{ id: 'a', status: 'upcoming' }])).toBe(false);
	});

	describe('planning the next sprint while one runs', () => {
		const today = new Date(2026, 11, 17, 10);
		const running = sprint('1', '2026-12-16T00:00:00', '2026-12-18T23:59:59', { status: 'active', isActive: true });
		const planned = sprint('2', '2026-12-21T00:00:00', '2026-12-25T23:59:59', { status: 'upcoming', isActive: true });
		const done = sprint('0', '2026-12-07T00:00:00', '2026-12-11T23:59:59', { status: 'completed' });

		it('may plan the next sprint while the current one is open', () => {
			expect(canStartSprint([done, running], today)).toBe(true);
			expect(canStartSprint([done, running, planned], today)).toBe(true);
		});

		it('plans after the open sprint ending last, else after the last sprint', () => {
			expect(sprintToFollow([done, running])?.id).toBe('1');
			expect(sprintToFollow([done, planned, running])?.id).toBe('2');
			expect(sprintToFollow([done])?.id).toBe('0');
			expect(sprintToFollow([])).toBeNull();
		});

		it('finds the open sprint whose days the new ones overlap, both ends counted', () => {
			const week = (start: string, end: string) => ({ startDate: new Date(start), endDate: new Date(end) });
			expect(overlappingSprint([done, running], week('2026-12-21T00:00:00', '2026-12-25T23:59:59'))).toBeNull();
			expect(overlappingSprint([done, running], week('2026-12-18T12:00:00', '2026-12-22T23:59:59'))?.id).toBe('1');
			// A completed sprint's days are free.
			expect(overlappingSprint([done], week('2026-12-07T00:00:00', '2026-12-11T23:59:59'))).toBeNull();
		});

		it('saves the new sprint active only when it has begun and none other is active', () => {
			const now = today.getTime();
			expect(newSprintStatus([running], new Date(2026, 11, 21), now)).toBe('upcoming');
			expect(newSprintStatus([running], new Date(2026, 11, 17), now)).toBe('upcoming');
			expect(newSprintStatus([done], new Date(2026, 11, 17), now)).toBe('active');
			expect(newSprintStatus([], new Date(2026, 11, 21), now)).toBe('upcoming');
		});
	});

	describe('the backlog', () => {
		it('reads more than its first page only for a project or a search', () => {
			expect(backlogNarrowed({ projectId: null, term: '  ' })).toBe(false);
			expect(backlogNarrowed({ projectId: 'p', term: '' })).toBe(true);
			expect(backlogNarrowed({ projectId: null, term: 'wyrys' })).toBe(true);
		});

		it('offers more while narrowed, more is there and the most pages are not read', () => {
			expect(canShowMore({ projectId: null, term: '' }, 1, 50, 13000)).toBe(false);
			expect(canShowMore({ projectId: 'p', term: '' }, 1, 50, 120)).toBe(true);
			expect(canShowMore({ projectId: 'p', term: '' }, 3, 120, 120)).toBe(false);
			expect(canShowMore({ projectId: 'p', term: '' }, BACKLOG_PAGES_MAX, 500, 900)).toBe(false);
		});

		it('leaves out finished tasks, by their status in any case', () => {
			expect(isFinishedTask(task('a', { status: 'Completed' as never }))).toBe(true);
			expect(isFinishedTask(task('b', { taskStatus: { value: 'done' } as never }))).toBe(true);
			expect(isFinishedTask(task('c', { status: 'Active' as never }))).toBe(false);
			expect(isFinishedTask(task('d'))).toBe(false);
		});
	});

	describe('filterPlanningTasks', () => {
		const tasks = [
			task('1', { projectId: 'p1', title: 'Wyrys granic', prefix: 'PIL', number: 252, members: [member('anna')] }),
			task('2', { projectId: 'p2', title: 'Analiza wniosków', prefix: 'KRO', number: 118 }),
			task('3', { project: { id: 'p1' } as never, title: 'Legenda', members: [member('tomek')] })
		];

		it('keeps every task without filters', () => {
			expect(filterPlanningTasks(tasks, { projectId: null, employeeId: null, term: '' })).toHaveLength(3);
		});

		it('keeps the tasks of the project, the person and the words picked', () => {
			const ids = (filters: Parameters<typeof filterPlanningTasks>[1]) =>
				filterPlanningTasks(tasks, filters).map((t) => t.id);
			expect(ids({ projectId: 'p1', employeeId: null, term: '' })).toEqual(['1', '3']);
			expect(ids({ projectId: null, employeeId: 'tomek', term: '' })).toEqual(['3']);
			expect(ids({ projectId: null, employeeId: null, term: 'WYRYS' })).toEqual(['1']);
			expect(ids({ projectId: null, employeeId: null, term: 'kro-118' })).toEqual(['2']);
		});
	});

	describe('hours', () => {
		it('counts the working days of a sprint, both ends included', () => {
			expect(workingDays(sprint('a', '2026-12-14T00:00:00', '2026-12-18T23:59:59'))).toBe(5);
			// Monday 21.12 to Sunday 3.01: ten working days.
			expect(workingDays(sprint('b', '2026-12-21T00:00:00', '2027-01-03T23:59:59'))).toBe(10);
			expect(workingDays(sprint('c', '2026-12-19T00:00:00', '2026-12-20T23:59:59'))).toBe(0);
			expect(workingDays(null)).toBe(0);
		});

		it('gives a person eight hours a working day', () => {
			expect(personCapacityHours(sprint('a', '2026-12-21T00:00:00', '2026-12-23T23:59:59'))).toBe(24);
		});

		it('reads the estimate in hours (the platform keeps seconds)', () => {
			expect(estimateHours(task('a', { estimate: 5400 }))).toBe(1.5);
			expect(estimateHours(task('b'))).toBe(0);
		});

		it('counts the whole estimate of a task for each person on it', () => {
			const load = loadByPerson([
				task('1', { estimate: 3600 * 8, members: [member('anna')] }),
				task('2', { estimate: 3600 * 2, members: [member('anna'), member('tomek')] }),
				task('3', { estimate: 3600 * 4 })
			]);
			expect(load.get('anna')).toBe(10);
			expect(load.get('tomek')).toBe(2);
			expect(load.has('')).toBe(false);
		});

		it('sums a sprint column: planned hours, the team’s hours and the tasks without a person', () => {
			const facts = sprintColumnFacts(
				[task('1', { estimate: 3600 * 30, members: [member('anna')] }), task('2', { estimate: 3600 * 20 })],
				sprint('a', '2026-12-14T00:00:00', '2026-12-18T23:59:59'),
				1
			);
			expect(facts).toEqual({ count: 2, plannedHours: 50, capacityHours: 40, unassigned: 1, over: true });
		});

		it('writes hours with a decimal comma and caps the share at 100', () => {
			expect(hoursText(12.46)).toBe('12,5');
			expect(hoursText(8)).toBe('8');
			expect(loadPercent(20, 40)).toBe(50);
			expect(loadPercent(50, 40)).toBe(100);
			expect(loadPercent(0, 0)).toBe(0);
			expect(loadPercent(3, 0)).toBe(100);
		});
	});

	it('draws narrow a later sprint with no task yet and the place of the next sprint', () => {
		expect(isNarrowColumn(NEXT_SPRINT_COLUMN, 's51', 0)).toBe(true);
		expect(isNarrowColumn('s52', 's51', 0)).toBe(true);
		expect(isNarrowColumn('s52', 's51', 1)).toBe(false);
		expect(isNarrowColumn('s51', 's51', 0)).toBe(false);
		expect(isNarrowColumn(BACKLOG_COLUMN, 's51', 0)).toBe(false);
	});

	it('knows whether a person is on a task', () => {
		expect(isOnTask(task('1', { members: [member('anna')] }), 'anna')).toBe(true);
		expect(isOnTask(task('1'), 'anna')).toBe(false);
		expect(isOnTask(null, 'anna')).toBe(false);
	});

	it('marks as AI only an account named so', () => {
		expect(isAiPerson('Claude (AI)')).toBe(true);
		expect(isAiPerson('AI Claude')).toBe(true);
		expect(isAiPerson('Anna Wiśniewska')).toBe(false);
		expect(isAiPerson('Klaudia Nowak')).toBe(false);
	});
});

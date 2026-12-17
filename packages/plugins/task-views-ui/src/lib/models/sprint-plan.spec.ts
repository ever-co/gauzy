import {
	canEditPlan,
	estimateHoursByPerson,
	fieldsFromPlan,
	formatHours,
	planFromFields,
	plannedHoursOf,
	planTotals,
	fromDateInput,
	isOpenSprint,
	nextSprintWeek,
	planNextSprint,
	sprintNumber,
	sprintRange,
	sprintToClose,
	toDateInput
} from './sprint-plan';

describe('[GARD] the next sprint', () => {
	const sprint51 = {
		id: '51',
		name: 'Sprint 51 (14–18.12)',
		startDate: new Date(2026, 11, 14),
		endDate: new Date(2026, 11, 18, 23, 59, 59, 999),
		status: 'upcoming',
		isActive: true
	};

	it('reads the number of a sprint, not the days in its name', () => {
		expect(sprintNumber('Sprint 51 (14–18.12)')).toBe(51);
		expect(sprintNumber('Sprint 1')).toBe(1);
		expect(sprintNumber('Release')).toBeNull();
	});

	it('writes the days short, in one month or across two', () => {
		expect(sprintRange(new Date(2026, 11, 21), new Date(2026, 11, 25))).toBe('21–25.12');
		expect(sprintRange(new Date(2026, 11, 28), new Date(2027, 0, 1))).toBe('28.12–1.01');
	});

	it('proposes the week after the closing sprint, numbered on', () => {
		const plan = planNextSprint(sprint51, new Date(2026, 11, 18));
		expect(plan.name).toBe('Sprint 52 (21–25.12)');
		expect(plan.startDate).toEqual(new Date(2026, 11, 21));
		expect(plan.endDate).toEqual(new Date(2026, 11, 25, 23, 59, 59, 999));
	});

	it('starts on this Monday or the next one when there is no sprint before', () => {
		expect(nextSprintWeek(null, new Date(2026, 11, 14, 9)).startDate).toEqual(new Date(2026, 11, 14));
		expect(nextSprintWeek(null, new Date(2026, 11, 16)).startDate).toEqual(new Date(2026, 11, 21));
		expect(planNextSprint(null, new Date(2026, 11, 16)).name).toBe('Sprint 1 (21–25.12)');
	});

	it('closes the open sprint running now, not a completed or switched-off one', () => {
		const sprint50 = { ...sprint51, id: '50', startDate: new Date(2026, 11, 7), endDate: new Date(2026, 11, 11), isActive: false };
		const done = { ...sprint51, id: 'done', status: 'completed' };
		expect(isOpenSprint(sprint50)).toBe(false);
		expect(sprintToClose([sprint50, done, sprint51], new Date(2026, 11, 15).getTime())?.id).toBe('51');
		expect(sprintToClose([sprint50, done])).toBeNull();
	});

	it('keeps the local day through a date field', () => {
		expect(toDateInput(new Date(2026, 11, 21))).toBe('2026-12-21');
		expect(fromDateInput('2026-12-25', true)).toEqual(new Date(2026, 11, 25, 23, 59, 59, 999));
		expect(fromDateInput('')).toBeNull();
	});
});

describe('[GARD] the planned hours of a sprint', () => {
	it('shares a task estimate evenly among its people, and skips tasks with no one or no estimate', () => {
		const hours = estimateHoursByPerson([
			{ estimate: 7200, members: [{ id: 'a' }] },
			{ estimate: 3600, members: [{ id: 'a' }, { id: 'b' }] },
			{ estimate: 3600, members: [] },
			{ estimate: null, members: [{ id: 'b' }] }
		]);
		expect(hours.get('a')).toBe(2.5);
		expect(hours.get('b')).toBe(0.5);
		expect(hours.size).toBe(2);
	});

	it('reads one person and everyone from a plan', () => {
		const plan = { a: 16, b: 8.5 };
		expect(plannedHoursOf(plan, 'a')).toBe(16);
		expect(plannedHoursOf(plan, 'c')).toBe(0);
		expect(plannedHoursOf(null, 'a')).toBe(0);
		expect(planTotals(plan)).toEqual({ hours: 24.5, people: 2 });
		expect(planTotals(null)).toEqual({ hours: 0, people: 0 });
	});

	it('makes the fields into a plan: comma decimals, quarters, no zeros or empty fields', () => {
		expect(planFromFields({ a: '12,5', b: '', c: '0', d: '7.1' })).toEqual({ a: 12.5, d: 7 });
		expect(planFromFields({ a: '', b: '0' })).toBeNull();
		expect(planFromFields({ a: 'dużo' })).toBeUndefined();
		expect(planFromFields({ a: '-1' })).toBeUndefined();
		expect(planFromFields({ a: '1001' })).toBeUndefined();
	});

	it('shows a plan in the fields', () => {
		expect(fieldsFromPlan({ a: 12.5 }, ['a', 'b'])).toEqual({ a: '12,5', b: '' });
		expect(formatHours(3.25)).toBe('3,25');
		expect(formatHours(10 / 3)).toBe('3,33');
		expect(fieldsFromPlan({ a: 16.25 }, ['a'])).toEqual({ a: '16,25' });
	});

	it('lets the sprint creator change the plan, or any sprint manager when no creator is recorded', () => {
		expect(canEditPlan({ createdByUserId: 'u1' }, 'u1', true)).toBe(true);
		expect(canEditPlan({ createdByUserId: 'u1' }, 'u2', true)).toBe(false);
		expect(canEditPlan({ createdByUserId: 'u1' }, 'u1', false)).toBe(false);
		expect(canEditPlan({ createdByUserId: null }, 'u2', true)).toBe(true);
		expect(canEditPlan(null, 'u1', true)).toBe(false);
	});
});

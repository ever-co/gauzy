import { ITask } from '@gauzy/contracts';
import {
	dateOnlyOfDay,
	daysOfBar,
	GANTT_MAX_DAYS,
	GANTT_NOBODY,
	GANTT_PADDING_DAYS,
	GANTT_UNDATED,
	ganttGroupsOf,
	ganttLayoutOf,
	ganttRescheduleOf,
	ganttScaleOf,
	ganttTreeOf,
	ganttSpanOf,
	GanttTaskInput,
	isoWeekOf,
	sprintOfWeek
} from './gantt';
import { NO_PROJECT } from './sprint-board-projects';
import { dateOfDayNumber, dayNumberOf } from './timeline';

const TODAY = new Date(2026, 11, 16, 10, 0); // Wed 16 Dec 2026, local
const day = (y: number, m: number, d: number) => dayNumberOf(new Date(y, m - 1, d));
const SPRINT_51 = { startDate: '2026-12-14', endDate: '2026-12-18' };

const task = (id: string, overrides: Partial<GanttTaskInput> = {}): GanttTaskInput => ({
	id,
	title: id,
	startDate: null,
	dueDate: null,
	isDone: false,
	sprint: null,
	groups: [{ key: 'p1', name: 'Plan miejscowy' }],
	...overrides
});

describe('the days of a task’s bar', () => {
	it('runs from the start date to the due date', () => {
		expect(ganttSpanOf({ startDate: '2026-12-14', dueDate: '2026-12-16' }, SPRINT_51)).toMatchObject({
			start: day(2026, 12, 14),
			end: day(2026, 12, 16),
			startFromSprint: false,
			endFromSprint: false,
			invalid: false
		});
	});

	it('takes the dates a task lacks from its sprint, and both when it has none', () => {
		expect(ganttSpanOf({ dueDate: '2026-12-16' }, SPRINT_51)).toMatchObject({
			start: day(2026, 12, 14),
			end: day(2026, 12, 16),
			startFromSprint: true,
			endFromSprint: false
		});
		expect(ganttSpanOf({ startDate: '2026-12-15' }, SPRINT_51)).toMatchObject({
			start: day(2026, 12, 15),
			end: day(2026, 12, 18),
			endFromSprint: true
		});
		expect(ganttSpanOf({}, SPRINT_51)).toMatchObject({
			start: day(2026, 12, 14),
			end: day(2026, 12, 18),
			startFromSprint: true,
			endFromSprint: true,
			taskStart: null,
			taskDue: null
		});
	});

	it('keeps one day when the sprint would turn the bar round, and when there is no sprint', () => {
		// Due before the sprint begins: one day at the due date, not a bar running backwards.
		expect(ganttSpanOf({ dueDate: '2026-12-10' }, SPRINT_51)).toMatchObject({
			start: day(2026, 12, 10),
			end: day(2026, 12, 10),
			startFromSprint: false
		});
		expect(ganttSpanOf({ startDate: '2026-12-20' }, SPRINT_51)).toMatchObject({
			start: day(2026, 12, 20),
			end: day(2026, 12, 20),
			endFromSprint: false
		});
		expect(ganttSpanOf({ dueDate: '2026-12-16' }, null)).toMatchObject({
			start: day(2026, 12, 16),
			end: day(2026, 12, 16)
		});
	});

	it('draws a due date before the start as one day at the start, marked', () => {
		expect(ganttSpanOf({ startDate: '2026-12-16', dueDate: '2026-12-14' }, null)).toMatchObject({
			start: day(2026, 12, 16),
			end: day(2026, 12, 16),
			invalid: true
		});
	});

	it('has no bar without any date and without a dated sprint', () => {
		expect(ganttSpanOf({}, null)).toBeNull();
		expect(ganttSpanOf({}, { startDate: null, endDate: '2026-12-18' })).toBeNull();
	});
});

describe('the groups of a task', () => {
	const shared = {
		projectId: 'p1',
		project: { id: 'p1', name: 'Plan miejscowy' },
		members: [
			{ id: 'e1', user: { firstName: 'Anna', lastName: 'Nowak' } },
			{ id: 'e2', user: { email: 'jan@gard.pl' } }
		]
	} as unknown as ITask;

	it('files a task under its project, or no project', () => {
		expect(ganttGroupsOf(shared, 'project')).toEqual([{ key: 'p1', name: 'Plan miejscowy' }]);
		expect(ganttGroupsOf({ members: [] } as unknown as ITask, 'project')).toEqual([{ key: NO_PROJECT, name: '' }]);
	});

	it('files a shared task under each of its people, and a task of nobody apart', () => {
		expect(ganttGroupsOf(shared, 'person')).toEqual([
			{ key: 'e1', name: 'Anna Nowak' },
			{ key: 'e2', name: 'jan@gard.pl' }
		]);
		expect(ganttGroupsOf({ members: [] } as unknown as ITask, 'person')).toEqual([{ key: GANTT_NOBODY, name: '' }]);
	});
});

describe('the layout of the Gantt chart', () => {
	const sprints = [
		{ id: 's50', name: 'Sprint 50', startDate: '2026-12-07', endDate: '2026-12-11' },
		{ id: 's51', name: 'Sprint 51', startDate: '2026-12-14', endDate: '2026-12-18', focus: true },
		{ id: 's60', name: 'Sprint 60', startDate: '2027-03-01', endDate: '2027-03-05' }
	];

	it('covers the bars, the picked sprints and today, padded, and shades the sprints in view', () => {
		const layout = ganttLayoutOf([task('a', { startDate: '2026-12-15', dueDate: '2026-12-22' })], {
			today: TODAY,
			zoom: 'week',
			sprints
		});
		const pad = GANTT_PADDING_DAYS.week;
		expect(dayNumberOf(layout.firstDay)).toBe(day(2026, 12, 14) - pad);
		expect(layout.dayCount).toBe(day(2026, 12, 22) - day(2026, 12, 14) + 1 + 2 * pad);
		expect(layout.todayDay).toBe(day(2026, 12, 16) - day(2026, 12, 14) + pad);
		// Sprint 50 ends inside the padding: shaded; Sprint 60 is months away: not.
		expect(layout.bands.map((band) => band.name)).toEqual(['Sprint 50', 'Sprint 51']);
		const s51 = layout.bands.find((band) => band.sprintId === 's51')!;
		expect([s51.startDay, s51.endDay, s51.focus]).toEqual([pad, pad + 4, true]);
	});

	it('groups by name with the tasks without a project last, each group’s tasks by their start', () => {
		const layout = ganttLayoutOf(
			[
				task('late', { title: 'Late', startDate: '2026-12-17', dueDate: '2026-12-18' }),
				task('early', { title: 'Early', startDate: '2026-12-14', dueDate: '2026-12-15' }),
				task('loose', { dueDate: '2026-12-16', groups: [{ key: NO_PROJECT, name: '' }] }),
				task('other', { dueDate: '2026-12-16', groups: [{ key: 'p0', name: 'Analiza' }] })
			],
			{ today: TODAY, zoom: 'day' }
		);
		expect(
			layout.rows.map((row) => (row.kind === 'group' ? `#${row.name || row.key}:${row.count}` : row.taskId))
		).toEqual(['#Analiza:1', 'other', '#Plan miejscowy:2', 'early', 'late', `#${NO_PROJECT}:1`, 'loose']);
		const group = layout.rows[2];
		const first = dayNumberOf(layout.firstDay);
		expect(group.kind === 'group' && [group.startDay, group.endDay]).toEqual([
			day(2026, 12, 14) - first,
			day(2026, 12, 18) - first
		]);
	});

	it('shows a shared task under each person, counts it once, and folds a collapsed group', () => {
		const people = [
			{ key: 'e1', name: 'Anna' },
			{ key: 'e2', name: 'Bartek' }
		];
		const layout = ganttLayoutOf([task('a', { dueDate: '2026-12-16', groups: people })], {
			today: TODAY,
			zoom: 'week',
			collapsed: new Set(['e2'])
		});
		expect(layout.rows.map((row) => (row.kind === 'group' ? `#${row.name}:${row.collapsed}` : row.taskId))).toEqual([
			'#Anna:false',
			'a',
			'#Bartek:true'
		]);
		expect(layout.datedCount).toBe(1);
	});

	it('draws the tasks of a sprint without dates over its days, and lists the ones with no date at all apart', () => {
		const layout = ganttLayoutOf(
			[task('sprinted', { sprint: SPRINT_51 }), task('nothing', { title: 'Nothing' }), task('own', { dueDate: '2026-12-16' })],
			{ today: TODAY, zoom: 'week' }
		);
		expect(layout.sprintDatedCount).toBe(1);
		expect(layout.undatedIds).toEqual(['nothing']);
		const last = layout.rows.slice(-2);
		expect(last[0]).toMatchObject({ kind: 'group', key: GANTT_UNDATED, count: 1, startDay: null });
		expect(last[1]).toMatchObject({ kind: 'task', taskId: 'nothing', bar: null });
	});

	it('marks a task overdue by its own due date unless it is done', () => {
		const layout = ganttLayoutOf(
			[
				task('late', { dueDate: '2026-12-10' }),
				task('done', { dueDate: '2026-12-10', isDone: true }),
				// Its end comes from the sprint (which is over): not overdue, it has no due date.
				task('open', { startDate: '2026-12-07', sprint: { startDate: '2026-12-07', endDate: '2026-12-11' } })
			],
			{ today: TODAY, zoom: 'week' }
		);
		const overdue = Object.fromEntries(
			layout.rows.flatMap((row) => (row.kind === 'task' && row.bar ? [[row.taskId, row.bar.isOverdue]] : []))
		);
		expect(overdue).toEqual({ late: true, done: false, open: false });
	});

	it('caps the calendar around today and marks the bars outside it', () => {
		const layout = ganttLayoutOf(
			[task('past', { dueDate: '2020-01-10' }), task('far', { startDate: '2030-01-01', dueDate: '2030-01-05' })],
			{ today: TODAY, zoom: 'month' }
		);
		expect(layout.dayCount).toBe(GANTT_MAX_DAYS);
		expect(layout.todayDay).toBe(Math.floor(GANTT_MAX_DAYS / 3));
		const bars = layout.rows.flatMap((row) => (row.kind === 'task' && row.bar ? [row.bar] : []));
		expect(bars.map((bar) => [bar.taskId, bar.outside])).toEqual([
			['past', 'before'],
			['far', 'after']
		]);
		expect(bars[1].startDay).toBe(GANTT_MAX_DAYS - 1);
	});
});

describe('the header of the calendar', () => {
	it('by days: weeks from Monday above, each day below', () => {
		const scale = ganttScaleOf(new Date(2026, 11, 12), 10, 'day'); // Sat 12 – Mon 21 Dec
		expect(scale.top.map((cell) => [cell.day, cell.days])).toEqual([
			[0, 2],
			[2, 7],
			[9, 1]
		]);
		expect(scale.bottom).toHaveLength(10);
		expect(scale.bottom.filter((cell) => cell.isWeekend).map((cell) => cell.date.getDate())).toEqual([12, 13, 19, 20]);
	});

	it('by weeks and by months: months above, weeks below', () => {
		const scale = ganttScaleOf(new Date(2026, 10, 28), 14, 'month'); // 28 Nov – 11 Dec
		expect(scale.top.map((cell) => [cell.date.getMonth(), cell.days])).toEqual([
			[10, 3],
			[11, 11]
		]);
		expect(scale.bottom.map((cell) => cell.date.getDate())).toEqual([28, 30, 7]);
		expect([scale.topUnit, scale.bottomUnit]).toEqual(['month', 'week']);
	});

	it('numbers the weeks as ISO weeks', () => {
		expect(isoWeekOf(new Date(2026, 11, 14))).toBe(51);
		expect(isoWeekOf(new Date(2027, 0, 1))).toBe(53);
		expect(isoWeekOf(new Date(2027, 0, 4))).toBe(1);
	});
});

describe('dragging a bar', () => {
	const span = { start: 100, end: 104 };

	it('moves both ends, or one end never past the other', () => {
		expect(ganttRescheduleOf('t', span, 'move', 2)).toEqual({ taskId: 't', startDay: 102, dueDay: 106 });
		expect(ganttRescheduleOf('t', span, 'start', 9)).toEqual({ taskId: 't', startDay: 104, dueDay: 104 });
		expect(ganttRescheduleOf('t', span, 'end', -9)).toEqual({ taskId: 't', startDay: 100, dueDay: 100 });
		expect(ganttRescheduleOf('t', span, 'end', 0.4)).toBeNull();
		expect(ganttRescheduleOf('t', { start: 100, end: 100 }, 'start', 3)).toBeNull();
	});

	it('saves a day as its midnight UTC, the platform’s date-only form', () => {
		const dec16 = day(2026, 12, 16);
		expect(dateOnlyOfDay(dec16).toISOString()).toBe('2026-12-16T00:00:00.000Z');
		expect(dateOfDayNumber(dec16).getDate()).toBe(16);
	});
});

describe('the rows of SVAR Gantt', () => {
	it('makes each group a summary row over its days, its tasks under it with exclusive ends', () => {
		const layout = ganttLayoutOf(
			[
				task('a', { title: 'A', startDate: '2026-12-14', dueDate: '2026-12-16' }),
				task('b', { title: 'B' }),
				task('c', { title: 'C', sprint: SPRINT_51, groups: [{ key: 'p2', name: 'Studium' }] })
			],
			{ today: TODAY, zoom: 'day', collapsed: new Set(['p2']) }
		);
		const rows = ganttTreeOf(
			layout,
			(group) => group.name || group.key,
			(id) => ({ title: id.toUpperCase(), tone: 'primary' })
		);
		expect(rows.map((row) => [row.id, row.type, row.parent ?? null, row.open ?? null])).toEqual([
			['g:p1', 'summary', null, true],
			['p1|a', 'task', 'g:p1', null],
			['g:p2', 'summary', null, false],
			[`g:${GANTT_UNDATED}`, 'summary', null, true],
			[`${GANTT_UNDATED}|b`, 'task', `g:${GANTT_UNDATED}`, null]
		]);
		const a = rows[1];
		expect([a.start, a.end]).toEqual([new Date(2026, 11, 14), new Date(2026, 11, 17)]);
		expect(rows[0].text).toBe('Plan miejscowy (1)');
		expect(rows[3].unscheduled).toBe(true);
		expect(rows[4]).toMatchObject({ unscheduled: true, taskId: 'b' });
	});

	it('reads a moved bar back as its first and last day', () => {
		expect(daysOfBar(new Date(2026, 11, 14), new Date(2026, 11, 17))).toEqual({
			startDay: day(2026, 12, 14),
			dueDay: day(2026, 12, 16)
		});
		expect(daysOfBar(new Date(2026, 11, 14), new Date(2026, 11, 14, 12))).toEqual({
			startDay: day(2026, 12, 14),
			dueDay: day(2026, 12, 14)
		});
	});

	it('names the week by the sprint that has most of its days', () => {
		const sprints = [
			{ name: 'Sprint 50', startDate: '2026-12-07', endDate: '2026-12-11' },
			{ name: 'Sprint 51', startDate: '2026-12-14', endDate: '2026-12-18' }
		];
		expect(sprintOfWeek(sprints, new Date(2026, 11, 14))?.name).toBe('Sprint 51');
		expect(sprintOfWeek(sprints, new Date(2026, 11, 21))).toBeNull();
	});

	it('names the week by the picked sprint when sprints overlap', () => {
		const sprints = [
			{ id: 's-studenci', name: 'Sprint 1 – Studenci', startDate: '2026-12-15', endDate: '2026-12-23' },
			{ id: 's-short', name: 'sprint 1 16-18.12', startDate: '2026-12-16', endDate: '2026-12-18' }
		];
		const week = new Date(2026, 11, 14);
		expect(sprintOfWeek(sprints, week)?.name).toBe('Sprint 1 – Studenci');
		expect(sprintOfWeek(sprints, week, ['s-short'])?.name).toBe('sprint 1 16-18.12');
		expect(sprintOfWeek(sprints, week, ['s-studenci'])?.name).toBe('Sprint 1 – Studenci');
		// A picked sprint outside the week does not name it.
		expect(sprintOfWeek(sprints, new Date(2026, 11, 21), ['s-short'])?.name).toBe('Sprint 1 – Studenci');
	});
});

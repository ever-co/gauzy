import { addDays, subDays } from 'date-fns';
import {
	buildGoalTemplateViewSections,
	buildKpiTemplateViewSections,
	buildKpiViewSections,
	buildTimeFrameViewSections,
	goalsOfTimeFrame
} from './goal-settings-record-view';

const translate = (key: string, params?: Record<string, unknown>) =>
	params?.count === undefined ? key : `${key}:${params.count}`;

const fieldsOf = (sections: any[]) => sections.flatMap(({ fields }) => fields);
const field = (sections: any[], label: string): any => fieldsOf(sections).find((item) => item.label === label);

const DEADLINE = 'GOALS_PAGE.FORM.LABELS.DEADLINE';
const OBJECTIVES = 'GOALS_PAGE.FORM.LABELS.OBJECTIVE';
const timeFrame = (from: Date, to: Date, goals: any[] | null = []): any => ({
	id: 't1',
	name: 'Q4-2026',
	startDate: from,
	endDate: to,
	goals
});

describe('goal settings record views', () => {
	it('lists the objectives of a time frame with their progress', () => {
		const now = new Date();
		const sections = buildTimeFrameViewSections(
			timeFrame(subDays(now, 10), addDays(now, 10), [
				{ name: 'One', progress: 20 },
				{ name: 'Two', progress: 80 }
			]),
			translate
		);

		expect(field(sections, OBJECTIVES).value).toBe(2);
		expect(field(sections, 'GOALS_PAGE.PROGRESS').value).toEqual({ text: '50%', tone: 'info' });
		expect(field(sections, 'GOALS_PAGE.EXPECTED').value).toMatch(/^(4|5)\d%$/);
		expect(field(sections, 'One').value).toEqual({ text: '20%', tone: 'warning' });
		expect(field(sections, 'Two').value).toEqual({ text: '80%', tone: 'success' });
		expect(field(sections, DEADLINE)).toMatchObject({ value: 'EMPLOYEES_PAGE.VIEW.DUE.IN_DAYS:10', tone: undefined });
	});

	it('states no progress of a time frame without objectives', () => {
		const now = new Date();
		const sections = buildTimeFrameViewSections(timeFrame(now, addDays(now, 1)), translate);

		expect(field(sections, OBJECTIVES).value).toBe(0);
		expect(field(sections, 'GOALS_PAGE.PROGRESS').value).toBeNull();
		expect(field(sections, 'GOALS_PAGE.EXPECTED').value).toBeNull();
		expect(field(sections, DEADLINE).value).toBe('EMPLOYEES_PAGE.VIEW.DUE.TOMORROW');
	});

	it('marks as overdue only a time frame with objectives left to complete', () => {
		const now = new Date();
		const ended = (goals: any[]) =>
			field(buildTimeFrameViewSections(timeFrame(subDays(now, 30), subDays(now, 3), goals), translate), DEADLINE);

		expect(ended([{ name: 'One', progress: 99 }])).toMatchObject({
			value: 'EMPLOYEES_PAGE.VIEW.DUE.OVERDUE_DAYS:3',
			tone: 'danger'
		});
		expect(ended([{ name: 'One', progress: 100 }, { name: 'Two', progress: 99 }])).toMatchObject({ tone: 'danger' });
		expect(ended([{ name: 'One', progress: 100 }])).toBeUndefined();
		expect(ended([])).toBeUndefined();
	});

	it('tells objectives that could not be read from none', () => {
		const now = new Date();
		const sections = buildTimeFrameViewSections(timeFrame(now, addDays(now, 1), null), translate);
		expect(field(sections, OBJECTIVES).value).toBe('—');
		expect(goalsOfTimeFrame({ name: 'Q4-2026' } as any, null)).toBeNull();
	});

	it('takes the objectives whose deadline is the time frame', () => {
		const goals: any[] = [{ id: '1', deadline: 'Q4-2026' }, { id: '2', deadline: 'Q3-2026' }];
		expect(goalsOfTimeFrame({ name: 'Q4-2026' } as any, goals)).toEqual([goals[0]]);
	});

	it('states the progress of a KPI, and none of a KPI template', () => {
		const kpi: any = { name: 'Bugs', currentValue: 5, targetValue: 10, operator: '>=', type: 'Numerical' };

		expect(field(buildKpiViewSections(kpi, translate), 'GOALS_PAGE.PROGRESS').value).toEqual({
			text: '50%',
			tone: 'info'
		});
		expect(field(buildKpiTemplateViewSections(kpi, translate), 'GOALS_PAGE.PROGRESS')).toBeUndefined();
	});

	it('counts the key results of a goal template', () => {
		const count = (keyResults?: any[]) =>
			field(buildGoalTemplateViewSections({ name: 'A', keyResults } as any, translate), 'GOALS_PAGE.KEY_RESULTS').value;

		expect(count([{ name: 'x', type: 'Task' }])).toBe(1);
		expect(count()).toBe(0);
	});

	it('ends every view with when the record was created', () => {
		for (const sections of [
			buildKpiViewSections({} as any, translate),
			buildKpiTemplateViewSections({} as any, translate),
			buildGoalTemplateViewSections({} as any, translate),
			buildTimeFrameViewSections({} as any, translate)
		]) {
			const last = sections[sections.length - 1];
			expect(last.variant).toBe('meta');
			expect(last.fields[0].key).toBe('createdAt');
		}
	});
});

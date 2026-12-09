import { KeyResultDeadlineEnum, KeyResultTypeEnum, KpiOperatorEnum } from '@gauzy/contracts';
import { buildGoalRows, elapsedPercent, kpiProgress, refreshGoalRows, summarizeGoals } from './goal-rows';

describe('goal rows', () => {
	const NOW = new Date(2026, 0, 16, 12);
	const timeFrame: any = { name: 'Jan-2026', startDate: new Date(2026, 0, 1), endDate: new Date(2026, 0, 31) };
	const keyResult = (id: string, over: Record<string, unknown> = {}): any => ({
		id,
		type: KeyResultTypeEnum.NUMERICAL,
		unit: 'items',
		initialValue: 0,
		update: 5,
		targetValue: 10,
		progress: 50,
		status: 'on track',
		deadline: KeyResultDeadlineEnum.NO_CUSTOM_DEADLINE,
		owner: { id: 'e-1', user: { name: 'Ada', imageUrl: 'ada.png' } },
		updates: [],
		...over
	});
	const goal = (keyResults: any[], over: Record<string, unknown> = {}): any => ({
		id: 'g-1',
		deadline: 'Jan-2026',
		progress: 50,
		organization: { name: 'Acme' },
		keyResults,
		...over
	});
	const row = (kr: any) => buildGoalRows([goal([kr])], [timeFrame], NOW).get(kr.id);

	it('sums an objective up from its key results: the worst status, the complete ones, the last report', () => {
		const rows = buildGoalRows(
			[
				goal([
					keyResult('a', { progress: 100, updates: [{ createdAt: '2026-01-03' }, { createdAt: '2026-01-09' }] }),
					keyResult('b', { status: 'needs attention', updates: [{ createdAt: '2026-01-05' }] }),
					keyResult('c', { status: 'none' })
				])
			],
			[timeFrame],
			NOW
		);

		expect(rows.get('g-1')).toEqual({
			status: 'needs attention',
			value: null,
			keyResults: { done: 1, total: 3 },
			type: null,
			deadline: timeFrame.endDate,
			overdue: false,
			updatedAt: new Date('2026-01-09'),
			expected: 50
		});
		expect(rows.get('c').status).toBeNull();
	});

	it('states the values of a key result, and the unit of its KPI', () => {
		expect(row(keyResult('a')).value).toEqual({ current: 5, target: 10, unit: 'items' });
		const kpi = row(keyResult('b', { type: KeyResultTypeEnum.KPI, unit: null, kpi: { unit: 'ms' } }));
		expect(kpi.value).toEqual({ current: 5, target: 10, unit: 'ms' });
		expect(kpi.expected).toBeNull();
	});

	it('states the type of a key result that is either done or not', () => {
		expect(row(keyResult('a', { type: KeyResultTypeEnum.TRUE_OR_FALSE }))).toMatchObject({
			value: null,
			type: 'True/False',
			expected: null
		});
	});

	it('is overdue after its own deadline, until complete', () => {
		const own = { deadline: KeyResultDeadlineEnum.HARD_DEADLINE, hardDeadline: new Date(2026, 0, 15) };
		expect(row(keyResult('a', own)).overdue).toBe(true);
		expect(row(keyResult('a', { ...own, progress: 100 })).overdue).toBe(false);
		// Until the end of the day.
		expect(row(keyResult('a', { ...own, hardDeadline: new Date(2026, 0, 16) })).overdue).toBe(false);
	});

	it('has no deadline and no expected progress without its time frame', () => {
		const rows = buildGoalRows([goal([keyResult('a')])], [], NOW);
		for (const id of ['g-1', 'a']) {
			expect(rows.get(id)).toMatchObject({ deadline: null, overdue: false, expected: null });
		}
	});

	it('leaves the key results as the dialogs write them back', () => {
		const kr = keyResult('a', { type: KeyResultTypeEnum.KPI, kpiId: 'k-1', kpi: { id: 'k-1', unit: 'ms' } });
		buildGoalRows([goal([kr])], [timeFrame], NOW);
		expect(kr).not.toHaveProperty('kpi');
		expect(kr.kpiId).toBe('k-1');
		expect(kr.owner).toEqual({ id: 'e-1', user: { name: 'Ada', imageUrl: 'ada.png' } });
	});

	it('takes a goal without key results, and progress that is not a number', () => {
		const rows = buildGoalRows([goal(undefined, { progress: NaN })], [timeFrame], NOW);
		expect(rows.get('g-1').keyResults).toEqual({ done: 0, total: 0 });
		expect(summarizeGoals([{ progress: NaN }, { progress: 150 }])).toEqual({ count: 2, progress: 50 });
		expect(summarizeGoals([])).toEqual({ count: 0, progress: null });
	});

	it('is complete once every objective is', () => {
		expect(summarizeGoals([{ progress: 100 }, { progress: 99 }]).progress).toBe(99);
		expect(summarizeGoals([{ progress: 100 }, { progress: 99.6 }]).progress).toBe(99);
		expect(summarizeGoals([{ progress: 100 }, { progress: 100 }]).progress).toBe(100);
	});

	it('does not count objectives that could not be read', () => {
		expect(summarizeGoals(null)).toEqual({ count: null, progress: null });
	});

	it('brings what depends on the time up to date, and leaves the rest', () => {
		const kr = keyResult('a', { type: KeyResultTypeEnum.KPI, unit: null, kpi: { unit: 'ms' } });
		const goals = [goal([kr, keyResult('b')])];
		const rows = buildGoalRows(goals, [timeFrame], NOW);
		expect(rows.get('b').overdue).toBe(false);

		refreshGoalRows(rows, goals, [timeFrame], new Date(2026, 1, 2));

		for (const id of ['g-1', 'a', 'b']) {
			expect(rows.get(id).overdue).toBe(true);
		}
		expect(rows.get('b').expected).toBe(100);
		expect(rows.get('a').value.unit).toBe('ms');
	});

	it('measures the elapsed share of a period', () => {
		expect(elapsedPercent(timeFrame.startDate, timeFrame.endDate, new Date(2025, 11, 1))).toBe(0);
		expect(elapsedPercent(timeFrame.startDate, timeFrame.endDate, new Date(2026, 5, 1))).toBe(100);
		expect(elapsedPercent(null, timeFrame.endDate, NOW)).toBeNull();
		expect(elapsedPercent(timeFrame.endDate, timeFrame.startDate, NOW)).toBeNull();
	});

	it('measures a KPI in the direction it states', () => {
		const up = KpiOperatorEnum.GREATER_THAN_EQUAL_TO;
		const down = KpiOperatorEnum.LESSER_THAN_EQUAL_TO;
		expect(kpiProgress({ currentValue: 5, targetValue: 20, operator: up })).toBe(25);
		expect(kpiProgress({ currentValue: 25, targetValue: 20, operator: up })).toBe(100);
		expect(kpiProgress({ currentValue: 1000, targetValue: 500, operator: down })).toBe(50);
		expect(kpiProgress({ currentValue: 400, targetValue: 500, operator: down })).toBe(100);
		expect(kpiProgress({ currentValue: -5, targetValue: 0, operator: up })).toBe(0);
	});

	it('is complete only once the target of a KPI is met', () => {
		const up = KpiOperatorEnum.GREATER_THAN_EQUAL_TO;
		const down = KpiOperatorEnum.LESSER_THAN_EQUAL_TO;
		expect(kpiProgress({ currentValue: -5, targetValue: -10, operator: down })).toBe(0);
		expect(kpiProgress({ currentValue: -10, targetValue: -5, operator: up })).toBe(0);
		expect(kpiProgress({ currentValue: 999, targetValue: 1000, operator: up })).toBe(99);
		expect(kpiProgress({ currentValue: 1001, targetValue: 1000, operator: down })).toBe(99);
		expect(kpiProgress({ currentValue: -10, targetValue: -10, operator: down })).toBe(100);
	});
});

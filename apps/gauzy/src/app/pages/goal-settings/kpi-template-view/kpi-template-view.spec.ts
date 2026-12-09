import { buildKpiTemplateUseRows, loadKpiTemplates, otherKpiTemplates, usersOf } from './kpi-template-view';

const SCOPE = { organizationId: 'o', tenantId: 't' };
const kpiTemplate = (values: Record<string, unknown> = {}): any => ({
	id: 'k1',
	name: 'Visitors',
	type: 'Numerical',
	unit: 'visitors',
	operator: '>=',
	currentValue: 0,
	targetValue: 10000,
	...values
});
const USES: any[] = [
	{ id: 'r2', name: 'Second', targetValue: 500, createdAt: '2026-02-01', goal: null },
	{
		id: 'r1',
		name: 'First',
		initialValue: 100,
		targetValue: 10000,
		deadline: 'No Custom Deadline',
		createdAt: '2026-01-01',
		goal: { id: 'g1', name: 'Grow' }
	}
];

const service = (values: Record<string, unknown> = {}): any => ({
	getAllGoalKpiTemplates: jest.fn(async () => ({ items: [kpiTemplate(), kpiTemplate({ id: 'k2' })] })),
	getAllKeyResultTemplates: jest.fn(async () => ({ items: USES })),
	...values
});

describe('KPI template page', () => {
	it('reads the KPI templates, and what the one shown measures', async () => {
		const api = service();
		const [own, other] = await loadKpiTemplates(api, SCOPE, 'k1');

		expect(api.getAllKeyResultTemplates).toHaveBeenCalledWith({ ...SCOPE, kpiId: 'k1' }, ['goal']);
		expect(own.uses).toBe(USES);
		expect(other.uses).toBeUndefined();
	});

	it('shows a KPI template even when what it measures cannot be read', async () => {
		const [own] = await loadKpiTemplates(
			service({ getAllKeyResultTemplates: () => Promise.reject(new Error('500')) }),
			SCOPE,
			'k1'
		);

		expect(own.uses).toBeNull();
		expect(buildKpiTemplateUseRows(own, 'en')).toEqual([]);
	});

	it('lists what it measures in the order it was added, in its unit, with the goal template', () => {
		expect(buildKpiTemplateUseRows(kpiTemplate({ uses: USES }), 'en')).toEqual([
			{
				id: 'r1',
				name: 'First',
				template: { id: 'g1', name: 'Grow' },
				from: '100 visitors',
				to: '10,000 visitors',
				deadlineKey: 'KEY_RESULT_PAGE.DEADLINE.NO_CUSTOM_DEADLINE'
			},
			// The goal template of this one is archived: it is not read.
			{ id: 'r2', name: 'Second', template: null, from: '0 visitors', to: '500 visitors', deadlineKey: null }
		]);
	});

	it('names each goal template that measures itself by it once', () => {
		expect(usersOf([...USES, { name: 'Third', goal: { name: 'Grow' } } as any])).toEqual(['Second', 'Grow']);
		expect(usersOf([])).toEqual([]);
	});

	it('lists the other KPI templates by name, without reordering the list', () => {
		const templates = [kpiTemplate({ id: 'c', name: 'C' }), kpiTemplate(), kpiTemplate({ id: 'b', name: 'B' })];

		expect(otherKpiTemplates('k1', templates, 'en')).toEqual([
			expect.objectContaining({ id: 'b', metricKey: 'GOALS_PAGE.KPI_METRIC.NUMERICAL', target: '10,000 visitors' }),
			expect.objectContaining({ id: 'c' })
		]);
		expect(templates.map(({ id }) => id)).toEqual(['c', 'k1', 'b']);
	});
});

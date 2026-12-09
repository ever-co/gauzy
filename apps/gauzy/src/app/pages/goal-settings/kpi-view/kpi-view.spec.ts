import { of, throwError } from 'rxjs';
import { buildUseRows, gapOf, loadKpis, metricKeyOf, operatorKeyOf, otherKpis, usesOf } from './kpi-view';

const SCOPE = { organizationId: 'o', tenantId: 't' };
const kpi = (values: Record<string, unknown> = {}): any => ({
	id: 'k1',
	name: 'Signups',
	type: 'Numerical',
	unit: 'signups',
	operator: '>=',
	currentValue: 2500,
	targetValue: 10000,
	uses: [],
	...values
});
const goals: any[] = [
	{
		id: 'g1',
		name: 'Grow',
		level: 'Team',
		deadline: 'Q4-2026',
		keyResults: [
			{
				id: 'r1',
				name: 'More signups',
				type: 'KPI',
				kpiId: 'k1',
				kpi: { unit: 'signups' },
				update: 2500,
				targetValue: 10000,
				progress: 25,
				status: 'needs attention'
			},
			{ id: 'r2', name: 'Other', kpiId: 'k2' }
		]
	},
	{ id: 'g2', name: 'Hire' }
];

const services = (values: Record<string, unknown> = {}): any => ({
	goalSettingsService: { getAllKPI: async () => ({ items: [kpi({ lead: { id: 'e1' } }), kpi({ id: 'k2' })] }) },
	goalService: { getAllGoals: async () => ({ items: goals }) },
	employeesService: { getEmployeeById: () => of({ id: 'e1', user: { name: 'Sam' } }) },
	...values
});

describe('KPI page', () => {
	it('reads the KPIs with the key results each measures, and the lead of the one shown', async () => {
		const [own, other] = await loadKpis(services(), SCOPE, 'k1');

		expect(own.uses.map(({ keyResult }) => keyResult.id)).toEqual(['r1']);
		expect(own.leadName).toBe('Sam');
		expect(other.uses.map(({ keyResult }) => keyResult.id)).toEqual(['r2']);
		expect(other.leadName).toBeUndefined();
	});

	it('shows a KPI even when its key results or its lead cannot be read', async () => {
		const [own] = await loadKpis(
			services({
				goalService: { getAllGoals: () => Promise.reject(new Error('500')) },
				employeesService: { getEmployeeById: () => throwError(() => new Error('403')) }
			}),
			SCOPE,
			'k1'
		);

		expect(own.uses).toBeNull();
		expect(own.leadName).toBeUndefined();
		expect(buildUseRows(own, 'en')).toEqual([]);
	});

	it('does not name the viewer as the lead, whose own record the API may answer with', async () => {
		const [own] = await loadKpis(
			services({ employeesService: { getEmployeeById: () => of({ id: 'viewer', user: { name: 'Viewer' } }) } }),
			SCOPE,
			'k1'
		);

		expect(own.leadName).toBeUndefined();
	});

	it('finds the key results a KPI measures', () => {
		expect(usesOf('k1', goals).map(({ goal, keyResult }) => [goal.id, keyResult.id])).toEqual([['g1', 'r1']]);
		expect(usesOf('none', goals)).toEqual([]);
	});

	it('names its metric and the side of the target it should be on', () => {
		expect(metricKeyOf(kpi())).toBe('GOALS_PAGE.KPI_METRIC.NUMERICAL');
		expect(operatorKeyOf(kpi({ operator: '<=' }))).toBe('GOALS_PAGE.KPI_OPERATOR.LESSER_THAN_EQUAL_TO');
	});

	it('states how far it is from its target, on either side of it', () => {
		expect(gapOf(kpi(), 'en')).toEqual({ progress: 25, met: false, away: '7,500 signups' });
		expect(gapOf(kpi({ currentValue: 12000 }), 'en')).toMatchObject({ progress: 100, met: true });
		expect(gapOf(kpi({ operator: '<=', unit: 'bugs', currentValue: 20, targetValue: 10 }), 'en')).toEqual({
			progress: 50,
			met: false,
			away: '10 bugs'
		});
	});

	it('lists the key results it measures with their objective and progress', () => {
		expect(buildUseRows(kpi({ uses: usesOf('k1', goals) }), 'en')).toEqual([
			expect.objectContaining({
				id: 'r1',
				goalName: 'Grow',
				levelKey: 'GOALS_PAGE.LEVELS.TEAM',
				deadline: 'Q4-2026',
				current: '2,500',
				target: '10,000 signups',
				status: 'NEEDS_ATTENTION',
				progress: 25
			})
		]);
	});

	it('lists the other KPIs by name, without reordering the list', () => {
		const kpis = [kpi({ id: 'c', name: 'C' }), kpi(), kpi({ id: 'b', name: 'B', currentValue: 10000 })];

		expect(otherKpis('k1', kpis, 'en').map(({ id, progress }) => [id, progress])).toEqual([
			['b', 100],
			['c', 25]
		]);
		expect(kpis.map(({ id }) => id)).toEqual(['c', 'k1', 'b']);
	});
});

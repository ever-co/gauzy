import { neighboursOf } from '../goal-settings-record-page';
import {
	buildKeyResultRows,
	categoryKeyOf,
	countCreatedKpis,
	countKeyResultTypes,
	levelKeyOf,
	relatedTemplates
} from './goal-template-view';

const template = (values: Record<string, unknown> = {}): any => ({
	id: 'a',
	name: 'A',
	level: 'Organization',
	category: 'Sales',
	...values
});

describe('goal template page', () => {
	it('names the level and the category by their translation, and leaves an unknown one as it is', () => {
		expect(levelKeyOf(template())).toBe('GOALS_PAGE.LEVELS.ORGANIZATION');
		expect(categoryKeyOf(template({ category: 'Product Management' }))).toBe(
			'GOALS_PAGE.TEMPLATE_CATEGORIES.PRODUCT_MANAGEMENT'
		);
		expect(categoryKeyOf(template({ category: 'Legal' }))).toBe('Legal');
		expect(levelKeyOf(template({ level: null }))).toBeNull();
	});

	it('lists the key results in the order they were added, with the values they go between', () => {
		const rows = buildKeyResultRows(
			template({
				keyResults: [
					{ id: '2', name: 'Second', type: 'True/False', targetValue: 1, createdAt: '2026-02-01' },
					{
						id: '1',
						name: 'First',
						type: 'Numerical',
						initialValue: null,
						targetValue: 10000,
						unit: 'signups',
						deadline: 'No Custom Deadline',
						createdAt: '2026-01-01'
					}
				]
			}),
			'en'
		);

		expect(rows.map(({ name }) => name)).toEqual(['First', 'Second']);
		expect(rows[0]).toMatchObject({
			typeKey: 'KEY_RESULT_PAGE.TYPE.NUMERICAL',
			from: '0 signups',
			to: '10,000 signups',
			deadlineKey: 'KEY_RESULT_PAGE.DEADLINE.NO_CUSTOM_DEADLINE',
			kpi: null
		});
		// Done or not: it has no values to state.
		expect(rows[1]).toMatchObject({ from: null, to: null, deadlineKey: null });
	});

	it('measures a KPI key result in the unit of its KPI', () => {
		const kpi = { id: 'k', name: 'Visitors', unit: '%', operator: '>=' };
		const [row] = buildKeyResultRows(
			template({ keyResults: [{ id: '1', name: 'x', type: 'KPI', unit: 'old', initialValue: 5, targetValue: 50, kpi }] }),
			'en'
		);

		expect(row).toMatchObject({
			from: '5 %',
			to: '50 %',
			kpi: { id: 'k', name: 'Visitors', operatorKey: 'GOALS_PAGE.KPI_OPERATOR.GREATER_THAN_EQUAL_TO' }
		});
	});

	it('counts the key results by type and the KPIs it creates', () => {
		const withKeyResults = template({
			keyResults: [
				{ id: '1', type: 'KPI' },
				{ id: '2', type: 'Numerical' },
				{ id: '3', type: 'Numerical' }
			]
		});

		expect(countKeyResultTypes(buildKeyResultRows(withKeyResults, 'en'))).toEqual([
			{ typeKey: 'KEY_RESULT_PAGE.TYPE.NUMERICAL', count: 2 },
			{ typeKey: 'KEY_RESULT_PAGE.TYPE.KPI', count: 1 }
		]);
		expect(countCreatedKpis(withKeyResults)).toBe(1);
		expect(countCreatedKpis(template())).toBe(0);
	});

	it('relates the other templates of the category, by name, without reordering the list', () => {
		const templates = [
			template(),
			template({ id: 'c', name: 'C', keyResults: [{}] }),
			template({ id: 'b', name: 'B' }),
			template({ id: 'd', name: 'D', category: 'HR' })
		];

		expect(relatedTemplates(templates[0], templates).map(({ id, keyResults }) => [id, keyResults])).toEqual([
			['b', 0],
			['c', 1]
		]);
		expect(templates.map(({ id }) => id)).toEqual(['a', 'c', 'b', 'd']);
	});

	it('finds the templates either side of one', () => {
		const templates = [template(), template({ id: 'b' }), template({ id: 'c' })];

		expect(neighboursOf('b', templates)).toEqual({ previous: templates[0], next: templates[2] });
		expect(neighboursOf('a', templates)).toEqual({ previous: null, next: templates[1] });
		expect(neighboursOf('c', templates)).toEqual({ previous: templates[1], next: null });
		expect(neighboursOf('x', templates)).toEqual({ previous: null, next: null });
	});
});

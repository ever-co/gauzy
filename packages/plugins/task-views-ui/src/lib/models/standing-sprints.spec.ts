import { ID, ITaskViewFilterGroup, ITaskViewGroupCount } from '@gauzy/contracts';
import { filtersSprint, projectsOfFilter, SprintOption, standingSprints, withStandingSprints } from './standing-sprints';

const NOW = new Date('2026-12-15T12:00:00Z').getTime();
const WEB = 'project-web' as ID;
const APP = 'project-app' as ID;
const sprint = (name: string, projectId: ID, startDate: string, endDate: string | null, completed = false): SprintOption => ({
	id: name as ID,
	label: name,
	projectId,
	startDate,
	endDate,
	completed
});
const SPRINTS = [
	sprint('Sprint 49', WEB, '2026-11-17', '2026-11-30'),
	sprint('Sprint 50', WEB, '2026-12-01', '2026-12-14'),
	sprint('Sprint 51', WEB, '2026-12-15', '2026-12-28'),
	sprint('Sprint 52', WEB, '2026-12-29', '2027-01-11'),
	sprint('App 7', APP, '2026-12-08', '2026-12-21'),
	sprint('Closed early', WEB, '2026-12-10', '2026-12-20', true)
];
const person = { field: 'assignees', operator: 'in', values: ['w.stasiak' as ID] } as const;
const project = (...values: ID[]) => ({ field: 'project', operator: 'in', values }) as const;
const and = (...conditions: any[]): ITaskViewFilterGroup => ({ op: 'and', conditions });
const or = (...conditions: any[]): ITaskViewFilterGroup => ({ op: 'or', conditions });
const names = (sprints: SprintOption[]) => sprints.map((it) => it.label);

describe('standingSprints — the sprints a view grouped by sprint always shows', () => {
	it("shows the running and upcoming sprints when filtered on a person, as w.stasiak's view lacked Sprint 51", () => {
		expect(names(standingSprints(SPRINTS, and(person, project(WEB)), NOW))).toEqual(['Sprint 51', 'Sprint 52']);
	});

	it('leaves out the ended sprints, so the past does not fill the view', () => {
		expect(names(standingSprints(SPRINTS, and(person, project(WEB)), NOW))).not.toContain('Sprint 49');
		expect(names(standingSprints(SPRINTS, and(person, project(WEB)), NOW))).not.toContain('Sprint 50');
	});

	it('leaves out a sprint marked completed before its end', () => {
		expect(names(standingSprints(SPRINTS, null, NOW))).not.toContain('Closed early');
	});

	it("keeps to the filter's projects, and shows every project's sprints without one", () => {
		expect(names(standingSprints(SPRINTS, and(project(APP)), NOW))).toEqual(['App 7']);
		expect(names(standingSprints(SPRINTS, and(person), NOW))).toEqual(['Sprint 51', 'Sprint 52', 'App 7']);
		expect(names(standingSprints(SPRINTS, null, NOW))).toEqual(['Sprint 51', 'Sprint 52', 'App 7']);
	});

	it('adds no sprint when the filter names sprints itself', () => {
		const onlySprint50 = and(person, { field: 'sprint', operator: 'in', values: ['Sprint 50' as ID] });
		expect(standingSprints(SPRINTS, onlySprint50, NOW)).toEqual([]);
	});

	it('keeps a sprint without an end date, which has not ended', () => {
		expect(names(standingSprints([sprint('Open-ended', WEB, '2026-12-01', null)], null, NOW))).toEqual(['Open-ended']);
	});
});

describe('projectsOfFilter — the projects a filter keeps the tasks to', () => {
	it.each([
		['no filter', null, null],
		['a filter without a project', and(person), null],
		['"project is any of" beside a person', and(person, project(WEB, APP)), [WEB, APP]],
		['two project conditions, both met', and(project(WEB, APP), project(APP)), [APP]],
		['a project in an "or" with a person', or(person, project(WEB)), null],
		['a project only in a nested group', and(person, or(project(WEB))), null],
		['"project is none of"', and({ field: 'project', operator: 'notIn', values: [WEB] }), null],
		['a lone project condition in an "or"', or(project(WEB)), [WEB]]
	])('reads %s', (_case, tree, expected) => {
		expect(projectsOfFilter(tree as ITaskViewFilterGroup | null)).toEqual(expected);
	});
});

describe('filtersSprint', () => {
	it('finds a sprint condition at any depth', () => {
		expect(filtersSprint(and(person, or({ field: 'sprint', operator: 'isEmpty' })))).toBe(true);
		expect(filtersSprint(and(person))).toBe(false);
		expect(filtersSprint(null)).toBe(false);
	});
});

describe('withStandingSprints — counts with the empty sprints added', () => {
	const count = (key: string | null, label: string | null, n: number): ITaskViewGroupCount => ({
		key: key as ID | null,
		label,
		count: n
	});

	it('adds the sprints not counted as empty groups, in the platform order, the tasks without a sprint last', () => {
		const counts = [count('Sprint 50', 'Sprint 50', 3), count(null, null, 1)];
		const standing = SPRINTS.filter((it) => ['Sprint 51', 'App 7'].includes(it.label));

		expect(withStandingSprints(counts, standing)).toEqual([
			count('App 7', 'App 7', 0),
			count('Sprint 50', 'Sprint 50', 3),
			count('Sprint 51', 'Sprint 51', 0),
			count(null, null, 1)
		]);
	});

	it('keeps the count of a sprint already counted', () => {
		const counts = [count('Sprint 51', 'Sprint 51', 2)];
		expect(withStandingSprints(counts, [SPRINTS[2]])).toEqual(counts);
	});
});

import { ListedSprint, runningSprint, statesSprint } from './sprint-select.utils';

/** [GARD] The current sprint is the organization's open sprint whose days include today: a new task goes into it. */
describe('runningSprint: the sprint a new task opens in', () => {
	// A Tuesday inside "Sprint 51 bis (14–18.12)".
	const NOW = new Date('2026-12-15T12:00:00Z').getTime();
	const sprint = (name: string, startDate: string | null, endDate: string | null, status?: string) =>
		({ id: name, name, startDate, endDate, status }) as unknown as ListedSprint;

	it('is the sprint whose days include today', () => {
		const sprints = [
			sprint('Sprint 50', '2026-12-07', '2026-12-11T23:59:59Z'),
			sprint('Sprint 51', '2026-12-14', '2026-12-18T23:59:59Z'),
			sprint('Sprint 52', '2026-12-21', '2026-12-25T23:59:59Z')
		];

		expect(runningSprint(sprints, NOW)?.name).toBe('Sprint 51');
	});

	it('is none between two sprints, so the task opens on "no sprint"', () => {
		const saturday = new Date('2026-12-19T12:00:00Z').getTime();
		const sprints = [
			sprint('Sprint 51', '2026-12-14', '2026-12-18T23:59:59Z'),
			sprint('Sprint 52', '2026-12-21', '2026-12-25T23:59:59Z')
		];

		expect(runningSprint(sprints, saturday)).toBeNull();
	});

	it('is none when the organization has no sprint yet', () => {
		expect(runningSprint([], NOW)).toBeNull();
	});

	it('is not a sprint marked completed before its last day', () => {
		expect(runningSprint([sprint('Closed early', '2026-12-14', '2026-12-18T23:59:59Z', 'completed')], NOW)).toBeNull();
	});

	it('is not a sprint without both dates: its days cannot include today', () => {
		expect(runningSprint([sprint('Open-ended', '2026-12-01', null)], NOW)).toBeNull();
	});

	it("of several running at once (older data), is the shortest: the week's sprint over a longer one", () => {
		const sprints = [
			sprint('Fortnight', '2026-12-07', '2026-12-20T23:59:59Z'),
			sprint('Week', '2026-12-14', '2026-12-18T23:59:59Z')
		];

		expect(runningSprint(sprints, NOW)?.name).toBe('Week');
	});
});

describe('statesSprint: whether a task form states the sprint when it saves', () => {
	it('always does for a new task, a sprint or none', () => {
		expect(statesSprint(false, null, 'sprint-1')).toBe(true);
		expect(statesSprint(false, null, null)).toBe(true);
	});

	it('does for an edited task moved to another sprint, into one, or out of one', () => {
		expect(statesSprint(true, 'sprint-1', 'sprint-2')).toBe(true);
		expect(statesSprint(true, null, 'sprint-2')).toBe(true);
		expect(statesSprint(true, 'sprint-1', null)).toBe(true);
	});

	it('does not for an edited task whose sprint was left alone, read with its sprint or without', () => {
		expect(statesSprint(true, 'sprint-1', 'sprint-1')).toBe(false);
		expect(statesSprint(true, undefined, null)).toBe(false);
	});
});

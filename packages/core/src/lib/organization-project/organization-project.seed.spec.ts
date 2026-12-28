import { SEEDED_PROJECT_STATUSES } from './organization-project.seed';

describe('the statuses of demo projects', () => {
	it('are the four a demo project always started with', () => {
		expect(SEEDED_PROJECT_STATUSES).toEqual(['open', 'in-progress', 'completed', 'cancelled']);
	});
});

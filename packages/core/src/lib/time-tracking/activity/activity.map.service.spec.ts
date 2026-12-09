import { IActivity } from '@gauzy/contracts';
import { ActivityMapService } from './activity.map.service';

const row = (overrides: Record<string, unknown>): IActivity =>
	({
		employeeId: 'employee-1',
		projectId: 'project-1',
		date: '2026-11-07',
		title: 'Code',
		duration: '0',
		...overrides
	}) as unknown as IActivity;

/** The percentages of the rows `mapByDate` answers for one day, one employee and one project. */
const percentagesOf = (activities: IActivity[]): unknown[] => {
	const [day] = new ActivityMapService().mapByDate(activities);
	return day.employees[0].projects[0].activity.map((activity: IActivity) => activity['duration_percentage']);
};

describe('ActivityMapService duration percentage', () => {
	it('shares the day between its activities, to two decimals', () => {
		const percentages = percentagesOf([
			row({ title: 'Code', duration: '300' }),
			row({ title: 'Chrome', duration: '100' })
		]);

		expect(percentages).toEqual(['75.00', '25.00']);
	});

	it('keeps a zero-duration activity of a busy day at 0.00', () => {
		const percentages = percentagesOf([
			row({ title: 'Code', duration: '200' }),
			row({ title: 'Idle', duration: '0' })
		]);

		expect(percentages).toEqual(['100.00', '0.00']);
	});

	it('reports 0, not "NaN", when the durations of the day add up to 0', () => {
		const percentages = percentagesOf([row({ title: 'Code', duration: '0' }), row({ title: 'Chrome', duration: '0' })]);

		expect(percentages).toEqual([0, 0]);
	});

	it('reports 0 for a duration that is not a number, and keeps the real share of the other rows', () => {
		const percentages = percentagesOf([row({ title: 'Code', duration: '120' }), row({ title: 'Chrome', duration: null })]);

		expect(percentages).toEqual(['100.00', 0]);
	});
});

import { GoalsComponent } from './goals.component';

/** Only the read of the page is exercised, on a bare instance: no template or DI is needed. */
describe('GoalsComponent — overlapping reads', () => {
	const frames = (name: string) => ({ items: [{ name, startDate: '2026-01-01', endDate: '2026-01-31' }] });

	it('keeps the goals and the time frames of the latest read', async () => {
		let answerFirst: (goals: unknown) => void;
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const component: any = Object.create(GoalsComponent.prototype);
		Object.assign(component, {
			organization: { id: 'org-1' },
			store: { user: { tenantId: 'tenant-1' } },
			lastLoad: 0,
			timeFrames: [],
			goalSettingsService: {
				getAllTimeFrames: jest.fn().mockResolvedValueOnce(frames('First')).mockResolvedValueOnce(frames('Second'))
			},
			goalService: {
				getAllGoals: jest
					.fn()
					.mockImplementationOnce(() => new Promise((resolve) => (answerFirst = resolve)))
					.mockResolvedValueOnce({ items: [{ id: 'g-2', deadline: 'Second' }] })
			},
			toastrService: { danger: jest.fn() },
			getGoalSettings: jest.fn(),
			filterGoals: jest.fn(),
			applySearch: jest.fn()
		});

		const first = component.loadPage();
		await new Promise((resolve) => setTimeout(resolve));
		await component.loadPage();
		answerFirst({ items: [{ id: 'g-1', deadline: 'First' }] });
		await first;

		expect(component.allGoals.map(({ id }: { id: string }) => id)).toEqual(['g-2']);
		expect(component.timeFrames[0].name).toBe('Second');
		expect(component.rows.get('g-2').deadline).not.toBeNull();
		expect(component.loading).toBe(false);
	});
});

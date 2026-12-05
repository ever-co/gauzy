import { NEVER } from 'rxjs';
import { GoalDetailsComponent } from './goal-details.component';

/** The objective's details shown read-only, on a bare instance: no template or DI is needed. */
describe('GoalDetailsComponent — read-only', () => {
	function create(readOnly: boolean) {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const component: any = Object.create(GoalDetailsComponent.prototype);
		Object.assign(component, {
			readOnly,
			goal: { id: 'g-1', keyResults: [] },
			dialogService: { open: jest.fn(() => ({ onClose: NEVER })) },
			getTranslation: (key: string) => key
		});
		return component;
	}

	it('asks nothing and deletes nothing', async () => {
		const component = create(true);

		await component.deleteGoal();

		expect(component.dialogService.open).not.toHaveBeenCalled();
	});

	it('still asks before a delete otherwise', () => {
		const component = create(false);

		void component.deleteGoal();

		expect(component.dialogService.open).toHaveBeenCalledTimes(1);
	});
});

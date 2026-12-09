import { NEVER } from 'rxjs';
import { KeyResultDetailsComponent } from './keyresult-details.component';

/** A key result's details shown read-only, on a bare instance: no template or DI is needed. */
describe('KeyResultDetailsComponent — read-only', () => {
	function create(readOnly: boolean) {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const component: any = Object.create(KeyResultDetailsComponent.prototype);
		Object.assign(component, {
			readOnly,
			keyResult: { id: 'kr-1', type: 'Numerical' },
			dialogService: { open: jest.fn(() => ({ onClose: NEVER })) },
			getTranslation: (key: string) => key
		});
		return component;
	}

	it('files no progress update and deletes nothing', async () => {
		const component = create(true);

		await component.keyResultUpdate();
		await component.deleteKeyResult();

		expect(component.dialogService.open).not.toHaveBeenCalled();
	});

	it('still opens the progress update and the delete confirmation otherwise', () => {
		const component = create(false);

		void component.keyResultUpdate();
		void component.deleteKeyResult();

		expect(component.dialogService.open).toHaveBeenCalledTimes(2);
	});
});

import { UntypedFormBuilder } from '@angular/forms';
import { IKeyResult, KeyResultTypeEnum, KeyResultWeightEnum } from '@gauzy/contracts';
import { KeyResultParametersComponent } from './key-result-parameters.component';

/**
 * The page reads its objectives again once the dialog answers, so the dialog answers after the save: the objective's
 * progress moves with the weight. Built by hand: no template or DI is needed.
 */
describe('KeyResultParametersComponent — when the save is done', () => {
	const setup = async (update: jest.Mock) => {
		const keyResult = { id: 'kr-1', type: KeyResultTypeEnum.NUMERICAL, weight: '1' } as unknown as IKeyResult;
		const dialogRef = { close: jest.fn() };
		const errorHandler = { handleError: jest.fn() };
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const component = new (KeyResultParametersComponent as any)(
			new UntypedFormBuilder(),
			dialogRef,
			{ update },
			{},
			{ getAllKPI: async () => ({ items: [] }) },
			{ selectedOrganization: { id: 'org-1', tenantId: 'tenant-1' } },
			errorHandler
		) as KeyResultParametersComponent;
		component.data = { selectedKeyResult: keyResult, allKeyResults: [keyResult], settings: null, orgId: 'org-1' };
		await component.ngOnInit();
		component.weightForm.patchValue({ weight: KeyResultWeightEnum.INCREASE_BY_4X });

		return { component, keyResult, dialogRef, errorHandler };
	};

	it('answers only once the key result is saved', async () => {
		let saved: () => void;
		const { component, dialogRef } = await setup(jest.fn(() => new Promise<void>((resolve) => (saved = resolve))));

		const done = component.updateKeyResult();
		expect(dialogRef.close).not.toHaveBeenCalled();

		saved();
		await done;
		expect(dialogRef.close).toHaveBeenCalledWith(expect.objectContaining({ id: 'kr-1', weight: '4' }));
	});

	it('stays open, says so and leaves the listed key result as stored when the save fails', async () => {
		const { component, keyResult, dialogRef, errorHandler } = await setup(jest.fn().mockRejectedValue('no'));

		await component.updateKeyResult();

		expect(dialogRef.close).not.toHaveBeenCalled();
		expect(errorHandler.handleError).toHaveBeenCalledWith('no');
		expect(keyResult.weight).toBe('1');
	});
});

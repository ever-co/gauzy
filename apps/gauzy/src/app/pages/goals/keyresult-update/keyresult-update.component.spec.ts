import { UntypedFormBuilder } from '@angular/forms';
import { KeyResultTypeEnum, KeyResultUpdateStatusEnum } from '@gauzy/contracts';
import { KeyResultUpdateComponent } from './keyresult-update.component';

/** The report the dialog files, on a bare instance: no template or DI is needed. */
describe('KeyResultUpdateComponent — filing a report', () => {
	const file = async (values: object) => {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const component: any = Object.create(KeyResultUpdateComponent.prototype);
		Object.assign(component, {
			keyResult: {
				id: 'kr-1',
				type: KeyResultTypeEnum.NUMERICAL,
				initialValue: 0,
				targetValue: 10,
				updates: [],
				...values
			},
			keyResultUpdateForm: new UntypedFormBuilder().group({
				newValueNumber: [5],
				newValueBoolean: [0],
				newStatus: [KeyResultUpdateStatusEnum.ON_TRACK]
			}),
			store: { selectedOrganization: { id: 'org-1', tenantId: 'tenant-1' } },
			keyResultUpdateService: { createUpdate: jest.fn(async () => ({ id: 'update-1' })) },
			dialogRef: { close: jest.fn() }
		});
		await component.updateKeyResult();
		return component;
	};

	it.each([
		['the owner read with the key result', { owner: { id: 'owner' }, ownerId: 'owner' }, 'owner'],
		['a removed owner, who is not read with it', { owner: null, ownerId: 'removed' }, 'removed']
	])('names %s, and closes', async (_, values, owner) => {
		const component = await file(values);

		expect(component.keyResultUpdateService.createUpdate).toHaveBeenCalledWith({
			keyResultId: 'kr-1',
			owner,
			update: 5,
			progress: 50,
			status: KeyResultUpdateStatusEnum.ON_TRACK,
			organizationId: 'org-1',
			tenantId: 'tenant-1'
		});
		expect(component.dialogRef.close).toHaveBeenCalledWith(component.keyResult);
	});
});

import { UntypedFormBuilder } from '@angular/forms';
import { IKeyResult, IKPI, KeyResultDeadlineEnum, KeyResultTypeEnum, KeyResultWeightEnum } from '@gauzy/contracts';
import { KeyResultParametersComponent } from './key-result-parameters.component';

/**
 * What the dialog sends to `PUT /key-results/:id` after its fields are changed. Built by hand: no template or DI is
 * needed.
 */
describe('KeyResultParametersComponent — saving', () => {
	const dueDate = new Date('2027-02-01T00:00:00.000Z');
	const KPIs = [{ id: 'kpi-1' }, { id: 'kpi-2' }] as IKPI[];

	const save = async (stored: Partial<IKeyResult>, picked: Partial<IKeyResult>) => {
		const keyResult = {
			id: 'kr-1',
			type: KeyResultTypeEnum.NUMERICAL,
			unit: 'items',
			initialValue: 0,
			targetValue: 10,
			weight: KeyResultWeightEnum.DEFAULT,
			deadline: KeyResultDeadlineEnum.NO_CUSTOM_DEADLINE,
			...stored
		} as IKeyResult;
		const keyResultService = { update: jest.fn() };
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const component = new (KeyResultParametersComponent as any)(
			new UntypedFormBuilder(),
			{ close: jest.fn() },
			keyResultService,
			{ getById: jest.fn(async (id: string) => ({ id, dueDate })) },
			{ getAllKPI: jest.fn(async () => ({ items: KPIs })) },
			{ selectedOrganization: { id: 'org-1', tenantId: 'tenant-1' } }
		) as KeyResultParametersComponent;
		component.data = { selectedKeyResult: keyResult, allKeyResults: [keyResult], settings: null, orgId: 'org-1' };

		await component.ngOnInit();
		component.typeForm.patchValue(picked);
		await component.updateKeyResult();

		return keyResultService.update.mock.calls[0][1] as IKeyResult;
	};

	it('sends the picked unit', async () => {
		expect(await save({}, { unit: 'clients', targetValue: 20 })).toMatchObject({
			unit: 'clients',
			targetValue: 20
		});
	});

	it('sends the picked project and task, and takes the deadline from the task', async () => {
		const picked = { type: KeyResultTypeEnum.TASK, projectId: 'project-1', taskId: 'task-1' };

		expect(await save({}, picked)).toMatchObject({
			...picked,
			deadline: KeyResultDeadlineEnum.HARD_DEADLINE,
			hardDeadline: dueDate
		});
	});

	it('sends the picked KPI, not the one the key result was loaded with', async () => {
		const stored = { type: KeyResultTypeEnum.KPI, kpiId: 'kpi-1', kpi: KPIs[0] };

		expect(await save(stored, { kpiId: 'kpi-2' })).toMatchObject({ kpiId: 'kpi-2', kpi: { id: 'kpi-2' } });
	});

	it('keeps the project of a key result that is not measured by a task', async () => {
		// Changing the type clears the project field, which is only shown for the Task type.
		const sent = await save({ projectId: 'project-1' }, { type: KeyResultTypeEnum.CURRENCY, projectId: undefined });

		expect(sent).toMatchObject({ type: KeyResultTypeEnum.CURRENCY, projectId: 'project-1' });
	});
});

import { IKeyResultTemplate, KeyResultDeadlineEnum, KeyResultTypeEnum } from '@gauzy/contracts';
import { buildKeyResultTemplate, inCreationOrder, KeyResultTemplateForm } from './goal-template-key-results';

describe('buildKeyResultTemplate', () => {
	// Everything the form can hold at once, after its type was changed back and forth.
	const form: KeyResultTemplateForm = {
		name: 'Interviews',
		type: KeyResultTypeEnum.NUMERICAL,
		unit: 'interviews',
		initialValue: 2,
		targetValue: 10,
		deadline: KeyResultDeadlineEnum.HARD_DEADLINE,
		kpiId: 'kpi-1'
	};

	it('keeps the unit and the values of a number, without a KPI', () => {
		expect(buildKeyResultTemplate(form)).toEqual({ ...form, kpiId: null });
	});

	it('keeps the KPI and the values of a KPI key result, without a unit', () => {
		expect(buildKeyResultTemplate({ ...form, type: KeyResultTypeEnum.KPI })).toEqual({
			...form,
			type: KeyResultTypeEnum.KPI,
			unit: null
		});
	});

	it('goes from 0 to 1 when the key result is either done or not', () => {
		expect(buildKeyResultTemplate({ ...form, type: KeyResultTypeEnum.TRUE_OR_FALSE })).toEqual({
			...form,
			type: KeyResultTypeEnum.TRUE_OR_FALSE,
			unit: null,
			initialValue: 0,
			targetValue: 1,
			kpiId: null
		});
	});

	it('sends no id, scope or relation of the row it was read from', () => {
		const row = { ...form, id: 'kr-1', goalId: 'goal-1', kpi: {}, tenantId: 'tenant-1' };
		expect(Object.keys(buildKeyResultTemplate(row)).sort()).toEqual(Object.keys(form).sort());
	});
});

describe('inCreationOrder', () => {
	it('orders by creation, and leaves the given list as it is', () => {
		const late = { name: 'late', createdAt: new Date('2026-02-01') } as IKeyResultTemplate;
		const early = { name: 'early', createdAt: new Date('2026-01-01') } as IKeyResultTemplate;
		const list = [late, early];

		expect(inCreationOrder(list)).toEqual([early, late]);
		expect(list).toEqual([late, early]);
		expect(inCreationOrder(undefined)).toEqual([]);
	});
});

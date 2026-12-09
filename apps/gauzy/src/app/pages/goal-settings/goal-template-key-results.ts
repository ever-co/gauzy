import { IKeyResultTemplate, KeyResultTypeEnum } from '@gauzy/contracts';

/** A key result of the goal template dialog's form. */
export type KeyResultTemplateForm = Pick<
	IKeyResultTemplate,
	'name' | 'type' | 'unit' | 'initialValue' | 'targetValue' | 'deadline' | 'kpiId'
>;

/** Whether a key result of a type goes from one value to another; the others are either done or not. */
export function hasValues(type: string): boolean {
	return (
		type === KeyResultTypeEnum.NUMERICAL || type === KeyResultTypeEnum.CURRENCY || type === KeyResultTypeEnum.KPI
	);
}

/**
 * The key result template to save, from the dialog's form.
 *
 * Only a KPI key result keeps its KPI, only a number or an amount keeps its unit, and one that is either done or not
 * goes from 0 to 1 — whatever the form held before its type was changed.
 */
export function buildKeyResultTemplate(form: KeyResultTemplateForm): KeyResultTemplateForm {
	const { name, type, unit, initialValue, targetValue, deadline, kpiId } = form;
	const isKpi = type === KeyResultTypeEnum.KPI;
	const hasUnit = type === KeyResultTypeEnum.NUMERICAL || type === KeyResultTypeEnum.CURRENCY;
	const measured = hasValues(type);

	return {
		name,
		type,
		unit: hasUnit ? unit : null,
		initialValue: measured ? initialValue : 0,
		targetValue: measured ? targetValue : 1,
		deadline,
		kpiId: isKpi ? kpiId : null
	};
}

/** The key results in the order they were added; the API states none. */
export function inCreationOrder(keyResults: IKeyResultTemplate[] = []): IKeyResultTemplate[] {
	return [...keyResults].sort(
		(a, b) => new Date(a.createdAt ?? 0).getTime() - new Date(b.createdAt ?? 0).getTime()
	);
}

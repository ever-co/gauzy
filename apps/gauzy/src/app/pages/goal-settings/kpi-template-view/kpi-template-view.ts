import { ID, IGoalKPITemplate, IKeyResultTemplate, KeyResultDeadlineEnum } from '@gauzy/contracts';
import { GoalTemplatesService } from '@gauzy/ui-core/core';
import { IRecordViewScope } from '@gauzy/ui-core/shared';
import { enumKey, formatValue } from '../goal-settings-format';
import { inCreationOrder } from '../goal-template-key-results';
import { metricKeyOf } from '../kpi-view/kpi-view';

/** How many of the other KPI templates the page lists. */
export const OTHER_KPI_TEMPLATES_SHOWN = 5;

/** A KPI template with what it measures. */
export interface IKpiTemplateWithUses extends IGoalKPITemplate {
	/** The key result templates it measures, `null` when they could not be read; read for the page's own one only. */
	uses?: IKeyResultTemplate[] | null;
}

/** A key result template the KPI template measures, as the page's table lists it. */
export interface IKpiTemplateUseRow {
	id: ID;
	name: string;
	/** The goal template it belongs to; an archived one is not read. */
	template: { id: ID; name: string } | null;
	from: string | null;
	to: string | null;
	/** i18n key of its deadline. */
	deadlineKey: string | null;
}

/** Another KPI template of the organization. */
export interface IOtherKpiTemplate {
	id: ID;
	name: string;
	/** i18n key of its metric. */
	metricKey: string | null;
	current: string | null;
	target: string | null;
}

/** The key result templates a KPI template measures, with their goal templates. */
export async function loadKpiTemplateUses(
	service: Pick<GoalTemplatesService, 'getAllKeyResultTemplates'>,
	{ organizationId, tenantId }: IRecordViewScope,
	kpiId: ID
): Promise<IKeyResultTemplate[]> {
	const { items } = await service.getAllKeyResultTemplates({ organizationId, tenantId, kpiId }, ['goal']);
	return items ?? [];
}

/**
 * The organization's KPI templates.
 *
 * @param id The one the page is about, read with the key result templates it measures.
 */
export async function loadKpiTemplates(
	service: Pick<GoalTemplatesService, 'getAllGoalKpiTemplates' | 'getAllKeyResultTemplates'>,
	scope: IRecordViewScope,
	id: ID
): Promise<IKpiTemplateWithUses[]> {
	const [{ items }, uses] = await Promise.all([
		service.getAllGoalKpiTemplates({ ...scope }),
		// Without what it measures a KPI template is still worth showing.
		loadKpiTemplateUses(service, scope, id).catch((): null => null)
	]);
	return (items ?? []).map((kpiTemplate) => (kpiTemplate.id === id ? { ...kpiTemplate, uses } : kpiTemplate));
}

/** The key result templates the KPI template measures, in the order they were added and in its unit. */
export function buildKpiTemplateUseRows(kpiTemplate: IKpiTemplateWithUses, locale: string): IKpiTemplateUseRow[] {
	return inCreationOrder(kpiTemplate.uses ?? []).map((keyResult) => ({
		id: keyResult.id,
		name: keyResult.name,
		template: keyResult.goal ? { id: keyResult.goal.id, name: keyResult.goal.name } : null,
		from: formatValue(keyResult.initialValue ?? 0, kpiTemplate.unit, locale),
		to: formatValue(keyResult.targetValue, kpiTemplate.unit, locale),
		deadlineKey: enumKey(keyResult.deadline, KeyResultDeadlineEnum, 'KEY_RESULT_PAGE.DEADLINE')
	}));
}

/** What measures itself by the KPI template: its goal templates, or the key results of the ones not read. */
export function usersOf(uses: IKeyResultTemplate[]): string[] {
	return [...new Set(uses.map(({ name, goal }) => goal?.name ?? name))];
}

/** The other KPI templates, by name. */
export function otherKpiTemplates(id: ID, kpiTemplates: IGoalKPITemplate[], locale: string): IOtherKpiTemplate[] {
	return kpiTemplates
		.filter((kpiTemplate) => kpiTemplate.id !== id)
		.sort((a, b) => a.name.localeCompare(b.name))
		.map((kpiTemplate) => ({
			id: kpiTemplate.id,
			name: kpiTemplate.name,
			metricKey: metricKeyOf(kpiTemplate),
			current: formatValue(kpiTemplate.currentValue, kpiTemplate.unit, locale),
			target: formatValue(kpiTemplate.targetValue, kpiTemplate.unit, locale)
		}));
}

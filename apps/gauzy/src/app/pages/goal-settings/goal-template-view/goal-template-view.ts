import {
	GoalLevelEnum,
	GoalTemplateCategoriesEnum,
	ID,
	IGoalTemplate,
	IKeyResultTemplate,
	KeyResultDeadlineEnum,
	KeyResultTypeEnum,
	KpiOperatorEnum
} from '@gauzy/contracts';
import { enumKey, formatValue } from '../goal-settings-format';
import { hasValues, inCreationOrder } from '../goal-template-key-results';

/** How many of the category's other templates the page lists. */
export const RELATED_TEMPLATES_SHOWN = 5;

/** The KPI template a key result is measured by. */
export interface IKeyResultKpi {
	id: ID;
	name: string;
	/** i18n key of the side of its target the KPI should be on. */
	operatorKey: string | null;
}

/** A key result of the template, as the page's table lists it. */
export interface IKeyResultTemplateRow {
	id: ID;
	name: string;
	/** i18n key of its type. */
	typeKey: string | null;
	/** The values it goes between, `null` when it is either done or not. */
	from: string | null;
	to: string | null;
	/** i18n key of its deadline. */
	deadlineKey: string | null;
	kpi: IKeyResultKpi | null;
}

/** How many of the template's key results are of a type. */
export interface IKeyResultTypeCount {
	typeKey: string | null;
	count: number;
}

/** Another template of the same category. */
export interface IRelatedTemplate {
	id: ID;
	name: string;
	/** i18n key of its level. */
	levelKey: string | null;
	keyResults: number;
}

export function levelKeyOf({ level }: IGoalTemplate): string | null {
	return enumKey(level, GoalLevelEnum, 'GOALS_PAGE.LEVELS');
}

export function categoryKeyOf({ category }: IGoalTemplate): string | null {
	return enumKey(category, GoalTemplateCategoriesEnum, 'GOALS_PAGE.TEMPLATE_CATEGORIES');
}

/** The template's key results, in the order they were added. */
export function buildKeyResultRows(template: IGoalTemplate, locale: string): IKeyResultTemplateRow[] {
	return inCreationOrder(template.keyResults).map((keyResult: IKeyResultTemplate) => {
		const isKpi = keyResult.type === KeyResultTypeEnum.KPI;
		const kpi = isKpi ? keyResult.kpi : null;
		const unit = isKpi ? kpi?.unit : keyResult.unit;
		const measured = hasValues(keyResult.type);
		return {
			id: keyResult.id,
			name: keyResult.name,
			typeKey: enumKey(keyResult.type, KeyResultTypeEnum, 'KEY_RESULT_PAGE.TYPE'),
			from: measured ? formatValue(keyResult.initialValue ?? 0, unit, locale) : null,
			to: measured ? formatValue(keyResult.targetValue, unit, locale) : null,
			deadlineKey: enumKey(keyResult.deadline, KeyResultDeadlineEnum, 'KEY_RESULT_PAGE.DEADLINE'),
			kpi: kpi
				? {
						id: kpi.id,
						name: kpi.name,
						operatorKey: enumKey(kpi.operator, KpiOperatorEnum, 'GOALS_PAGE.KPI_OPERATOR')
				  }
				: null
		};
	});
}

/** How many key results there are of each type, the most used first. */
export function countKeyResultTypes(rows: IKeyResultTemplateRow[]): IKeyResultTypeCount[] {
	const counts = new Map<string | null, number>();
	for (const { typeKey } of rows) {
		counts.set(typeKey, (counts.get(typeKey) ?? 0) + 1);
	}
	return [...counts].map(([typeKey, count]) => ({ typeKey, count })).sort((a, b) => b.count - a.count);
}

/** How many KPIs using the template creates: one for each of its KPI key results. */
export function countCreatedKpis(template: IGoalTemplate): number {
	return (template.keyResults ?? []).filter(({ type }) => type === KeyResultTypeEnum.KPI).length;
}

/** The other templates of the template's category, by name. */
export function relatedTemplates(template: IGoalTemplate, templates: IGoalTemplate[]): IRelatedTemplate[] {
	return templates
		.filter(({ id, category }) => id !== template.id && category === template.category)
		.sort((a, b) => a.name.localeCompare(b.name))
		.map((related) => ({
			id: related.id,
			name: related.name,
			levelKey: levelKeyOf(related),
			keyResults: related.keyResults?.length ?? 0
		}));
}

import { differenceInCalendarDays } from 'date-fns';
import {
	GoalLevelEnum,
	GoalTemplateCategoriesEnum,
	IGoal,
	IGoalKPITemplate,
	IGoalTemplate,
	IGoalTimeFrame,
	IKeyResultTemplate,
	IKPI,
	KeyResultTypeEnum,
	KpiMetricEnum,
	KpiOperatorEnum
} from '@gauzy/contracts';
import { IRecordViewField, IRecordViewSection, IRecordViewStatus } from '@gauzy/ui-core/shared';
import { clampPercent, elapsedPercent, kpiProgress, progressStatus, summarizeGoals } from '../goals/goal-rows';
import { dueInWords } from '../projects/components/project-view/project-view.utils';
import { inCreationOrder } from './goal-template-key-results';

/** A time frame with the objectives that are due in it, or null when they could not be read. */
export interface ITimeFrameWithGoals extends IGoalTimeFrame {
	goals: IGoal[] | null;
}

type Translate = (key: string, params?: Record<string, unknown>) => string;

const CREATED: IRecordViewField = {
	label: 'SM_TABLE.CREATED_AT',
	key: 'createdAt',
	type: 'datetime',
	icon: 'plus-circle-outline'
};
const UPDATED: IRecordViewField = {
	label: 'SM_TABLE.LAST_UPDATED',
	key: 'updatedAt',
	type: 'datetime',
	icon: 'refresh-outline'
};

/** A percentage in the colour its bar has in the grid. */
function progressValue(progress: number): IRecordViewStatus {
	const percent = clampPercent(progress);
	return { text: `${percent}%`, tone: progressStatus(percent) };
}

/** Mirrors ValueWithUnitComponent: the value followed by the KPI's unit. */
export function kpiValueWithUnit(value: number, unit?: string): string | number | undefined {
	if (value === null || value === undefined) {
		return undefined;
	}
	return unit ? `${value} ${unit}` : value;
}

/**
 * The record stores the enum VALUE ('Numerical', '>=') while the i18n keys are indexed by the enum KEY —
 * reverse-map before translating.
 */
export function translateKpiEnum(
	value: string,
	enumType: Record<string, string>,
	i18nPrefix: string,
	translate: (key: string) => string
): string {
	const key = Object.keys(enumType).find((enumKey) => enumType[enumKey] === value);
	return key ? translate(`${i18nPrefix}.${key}`) : value;
}

/** A KPI, described for `ngx-record-view`. */
export function buildKpiViewSections(kpi: IKPI, translate: Translate): IRecordViewSection[] {
	return kpiSections(kpi, translate, [
		{ label: 'GOALS_PAGE.PROGRESS', type: 'status', value: progressValue(kpiProgress(kpi)) }
	]);
}

/** What a KPI and a KPI template have in common, with the rows only one of them has after the values. */
function kpiSections(kpi: IKPI, translate: Translate, measured: IRecordViewField[] = []): IRecordViewSection[] {
	return [
		{
			fields: [
				{ label: 'SM_TABLE.NAME', key: 'name' },
				// The grid renders these through ValueWithUnitComponent — the
				// value followed by the KPI's unit — so the View reads the same.
				{ label: 'SM_TABLE.CURRENT_VALUE', value: kpiValueWithUnit(kpi.currentValue, kpi.unit) },
				{ label: 'SM_TABLE.TARGET_VALUE', value: kpiValueWithUnit(kpi.targetValue, kpi.unit) },
				...measured,
				{ label: 'SM_TABLE.LAST_UPDATED', key: 'updatedAt', type: 'date' }
			]
		},
		{
			fields: [
				{ label: 'FORM.LABELS.DESCRIPTION', key: 'description', type: 'multiline', wide: true },
				{
					label: 'GOALS_PAGE.FORM.LABELS.KPI_METRIC',
					value: translateKpiEnum(kpi.type, KpiMetricEnum, 'GOALS_PAGE.KPI_METRIC', translate)
				},
				{
					label: 'GOALS_PAGE.FORM.LABELS.KPI_SHOULD_BE',
					value: translateKpiEnum(kpi.operator, KpiOperatorEnum, 'GOALS_PAGE.KPI_OPERATOR', translate)
				},
				{ label: 'GOALS_PAGE.FORM.LABELS.LEAD', key: 'lead', type: 'person' }
			]
		},
		{ variant: 'meta', fields: [CREATED] }
	];
}

/** How a key result template is measured, on one line: its type, and the values it goes between. */
function keyResultSummary(keyResult: IKeyResultTemplate, translate: (key: string) => string): string {
	const type = translateKpiEnum(keyResult.type, KeyResultTypeEnum, 'KEY_RESULT_PAGE.TYPE', translate);
	if (keyResult.type === KeyResultTypeEnum.TRUE_OR_FALSE || keyResult.type === KeyResultTypeEnum.TASK) {
		return type;
	}
	const unit = keyResult.type === KeyResultTypeEnum.KPI ? keyResult.kpi?.unit : keyResult.unit;
	const measure = keyResult.type === KeyResultTypeEnum.KPI && keyResult.kpi ? `${type} (${keyResult.kpi.name})` : type;
	const from = keyResult.initialValue ?? 0;
	const to = kpiValueWithUnit(keyResult.targetValue, unit);
	return to === undefined ? measure : `${measure}: ${from} → ${to}`;
}

/** A goal template and its key results, described for `ngx-record-view`. */
export function buildGoalTemplateViewSections(
	template: IGoalTemplate,
	translate: (key: string) => string
): IRecordViewSection[] {
	return [
		{
			fields: [
				{ label: 'SM_TABLE.NAME', key: 'name' },
				{
					label: 'GOALS_PAGE.FORM.LABELS.LEVEL',
					value: translateKpiEnum(template.level, GoalLevelEnum, 'GOALS_PAGE.LEVELS', translate)
				},
				{
					label: 'SM_TABLE.CATEGORY',
					value: translateKpiEnum(
						template.category,
						GoalTemplateCategoriesEnum,
						'GOALS_PAGE.TEMPLATE_CATEGORIES',
						translate
					)
				},
				{ label: 'GOALS_PAGE.KEY_RESULTS', value: template.keyResults?.length ?? 0 }
			]
		},
		{
			title: 'GOALS_PAGE.KEY_RESULTS',
			fields: inCreationOrder(template.keyResults).map((keyResult) => ({
				label: keyResult.name,
				value: keyResultSummary(keyResult, translate),
				wide: true
			}))
		},
		{ variant: 'meta', fields: [CREATED, UPDATED] }
	];
}

/** A KPI template, described for `ngx-record-view`: a KPI without a lead, and without a progress to state. */
export function buildKpiTemplateViewSections(
	kpiTemplate: IGoalKPITemplate,
	translate: (key: string) => string
): IRecordViewSection[] {
	return kpiSections(kpiTemplate as IKPI, translate);
}

/** The objectives due in a time frame: they name it. */
export function goalsOfTimeFrame(timeFrame: IGoalTimeFrame, goals: IGoal[] | null): IGoal[] | null {
	return goals && goals.filter(({ deadline }) => deadline === timeFrame.name);
}

/** How far off the end of a time frame is, as an i18n key and its count. */
export interface ITimeFrameDue {
	key: string;
	count?: number;
	overdue: boolean;
}

/** How far off the end of a time frame is. Nothing once its objectives are complete, or if it ended without any. */
export function timeFrameDue({ endDate }: IGoalTimeFrame, progress: number | null): ITimeFrameDue | null {
	const daysLeft = endDate ? differenceInCalendarDays(new Date(endDate), new Date()) : null;
	const overdue = daysLeft !== null && daysLeft < 0;
	if (daysLeft === null || progress === 100 || (overdue && progress === null)) {
		return null;
	}
	return { ...dueInWords(daysLeft, false), overdue };
}

function timeFrameDeadline(timeFrame: IGoalTimeFrame, progress: number | null, translate: Translate): IRecordViewField[] {
	const due = timeFrameDue(timeFrame, progress);
	if (!due) {
		return [];
	}
	return [
		{
			label: 'GOALS_PAGE.FORM.LABELS.DEADLINE',
			value: translate(due.key, { count: due.count }),
			tone: due.overdue ? 'danger' : undefined
		}
	];
}

/** A time frame and its objectives, described for `ngx-record-view`. */
export function buildTimeFrameViewSections(
	timeFrame: ITimeFrameWithGoals,
	translate: Translate
): IRecordViewSection[] {
	const { goals } = timeFrame;
	const { count, progress } = summarizeGoals(goals);
	const expected =
		progress === null || progress === 100 ? null : elapsedPercent(timeFrame.startDate, timeFrame.endDate);

	return [
		{
			fields: [
				{ label: 'SM_TABLE.NAME', key: 'name' },
				{ label: 'SM_TABLE.START_DATE', key: 'startDate', type: 'date' },
				{ label: 'SM_TABLE.END_DATE', key: 'endDate', type: 'date' },
				// The drawer's rows already carry the grid's `{ text, class }` badge as `status`.
				{ label: 'SM_TABLE.STATUS', type: 'badge', key: 'status' },
				...timeFrameDeadline(timeFrame, progress, translate),
				{ label: 'GOALS_PAGE.FORM.LABELS.OBJECTIVE', value: count ?? '—' },
				{
					label: 'GOALS_PAGE.PROGRESS',
					type: 'status',
					value: progress === null ? null : progressValue(progress)
				},
				{ label: 'GOALS_PAGE.EXPECTED', value: expected === null ? null : `${expected}%` }
			]
		},
		{
			title: 'GOALS_PAGE.FORM.LABELS.OBJECTIVE',
			fields: (goals ?? []).map((goal) => ({
				label: goal.name,
				type: 'status' as const,
				value: progressValue(goal.progress),
				wide: true
			}))
		},
		{ variant: 'meta', fields: [CREATED, UPDATED] }
	];
}

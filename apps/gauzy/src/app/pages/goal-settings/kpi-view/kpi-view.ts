import { firstValueFrom } from 'rxjs';
import { GoalLevelEnum, ID, IGoal, IKeyResult, IKPI, KpiMetricEnum, KpiOperatorEnum } from '@gauzy/contracts';
import { EmployeesService, GoalService, GoalSettingsService } from '@gauzy/ui-core/core';
import { IRecordViewScope } from '@gauzy/ui-core/shared';
import { kpiProgress } from '../../goals/goal-rows';
import { enumKey, formatValue } from '../goal-settings-format';
import { buildKeyResultRow, ITimeFrameKeyResultRow } from '../time-frame-view/time-frame-view';

/** How many of the other KPIs the page lists. */
export const OTHER_KPIS_SHOWN = 5;

/** What the page reads of the key results: who owns them, and the unit of their KPI. */
const GOAL_RELATIONS = ['keyResults', 'keyResults.owner', 'keyResults.owner.user', 'keyResults.kpi'];

/** A key result measured by a KPI, and the objective it belongs to. */
export interface IKpiUse {
	goal: IGoal;
	keyResult: IKeyResult;
}

/** A KPI with what it measures. */
export interface IKpiWithUses extends IKPI {
	/** The key results it measures, `null` when they could not be read. */
	uses: IKpiUse[] | null;
	/** The name of its lead, when it could be read. */
	leadName?: string;
}

/** A key result the KPI measures, as the page's table lists it. */
export interface IKpiUseRow extends ITimeFrameKeyResultRow {
	goalName: string;
	/** i18n key of the objective's level. */
	levelKey: string | null;
	/** The time frame the objective is due in. */
	deadline: string;
}

/** How far the KPI is from its target. */
export interface IKpiGap {
	progress: number;
	met: boolean;
	/** What is left between the current value and the target, with the unit. */
	away: string;
}

/** Another KPI of the organization. */
export interface IOtherKpi {
	id: ID;
	name: string;
	current: string | null;
	target: string | null;
	progress: number;
}

/** The key results that a KPI measures. */
export function usesOf(kpiId: ID, goals: IGoal[]): IKpiUse[] {
	return goals.flatMap((goal) =>
		(goal.keyResults ?? [])
			.filter((keyResult) => keyResult.kpiId === kpiId)
			.map((keyResult) => ({ goal, keyResult }))
	);
}

/**
 * The organization's KPIs, each with the key results it measures (`null` when they could not be read).
 *
 * @param id The KPI the page is about: the list names no lead, so that one's is read on its own.
 */
export async function loadKpis(
	services: {
		goalSettingsService: Pick<GoalSettingsService, 'getAllKPI'>;
		goalService: Pick<GoalService, 'getAllGoals'>;
		employeesService: Pick<EmployeesService, 'getEmployeeById'>;
	},
	{ organizationId, tenantId }: IRecordViewScope,
	id: ID
): Promise<IKpiWithUses[]> {
	const [{ items }, goals] = await Promise.all([
		services.goalSettingsService.getAllKPI({ organization: { id: organizationId }, tenantId } as any),
		// Without its key results a KPI is still worth showing.
		services.goalService
			.getAllGoals(GOAL_RELATIONS, { organizationId, tenantId })
			.then((response) => response.items)
			.catch((): null => null)
	]);
	const kpis: IKpiWithUses[] = (items ?? []).map((kpi) => ({ ...kpi, uses: goals && usesOf(kpi.id, goals) }));
	const lead = kpis.find((kpi) => kpi.id === id)?.lead;
	if (!lead) {
		return kpis;
	}
	const leadName = await loadEmployeeName(services.employeesService, lead.id);
	return kpis.map((kpi) => (kpi.id === id ? { ...kpi, leadName } : kpi));
}

/**
 * An employee's name, or nothing when they could not be read: to a viewer who may not select employees, the API
 * answers with their own record whichever one is asked for.
 */
async function loadEmployeeName(
	employeesService: Pick<EmployeesService, 'getEmployeeById'>,
	id: ID
): Promise<string | undefined> {
	try {
		const employee = await firstValueFrom(employeesService.getEmployeeById(id, ['user']));
		if (employee?.id !== id) {
			return undefined;
		}
		return employee.user?.name || employee.fullName || undefined;
	} catch {
		return undefined;
	}
}

export function metricKeyOf({ type }: Pick<IKPI, 'type'>): string | null {
	return enumKey(type, KpiMetricEnum, 'GOALS_PAGE.KPI_METRIC');
}

export function operatorKeyOf({ operator }: Pick<IKPI, 'operator'>): string | null {
	return enumKey(operator, KpiOperatorEnum, 'GOALS_PAGE.KPI_OPERATOR');
}

/** How far the KPI is from its target, on whichever side of it the KPI is. */
export function gapOf(kpi: IKPI, locale: string): IKpiGap {
	const progress = kpiProgress(kpi);
	const left = Math.abs((Number(kpi.targetValue) || 0) - (Number(kpi.currentValue) || 0));
	return { progress, met: progress === 100, away: formatValue(left, kpi.unit, locale) };
}

/** The key results the KPI measures, with how far along each is. */
export function buildUseRows(kpi: IKpiWithUses, locale: string): IKpiUseRow[] {
	return (kpi.uses ?? []).map(({ goal, keyResult }) => ({
		...buildKeyResultRow(keyResult, undefined, locale),
		goalName: goal.name,
		levelKey: enumKey(goal.level, GoalLevelEnum, 'GOALS_PAGE.LEVELS'),
		deadline: goal.deadline
	}));
}

/** The other KPIs, by name. */
export function otherKpis(id: ID, kpis: IKPI[], locale: string): IOtherKpi[] {
	return kpis
		.filter((kpi) => kpi.id !== id)
		.sort((a, b) => a.name.localeCompare(b.name))
		.map((kpi) => ({
			id: kpi.id,
			name: kpi.name,
			current: formatValue(kpi.currentValue, kpi.unit, locale),
			target: formatValue(kpi.targetValue, kpi.unit, locale),
			progress: kpiProgress(kpi)
		}));
}

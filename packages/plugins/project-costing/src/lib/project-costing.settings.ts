import {
	PROJECT_COSTING_SETTING_KEYS,
	ProjectBillRateMode,
	ProjectBudgetSource,
	ProjectClosedTaskTime,
	ProjectCostRateStep,
	ProjectDependencyEnforcement,
	ProjectReschedulingMode,
	ProjectRevenueBasis
} from '@gauzy/contracts';
import { PluginSettingContribution } from '@gauzy/plugin';

const KEYS = PROJECT_COSTING_SETTING_KEYS;

/** The order a cost rate is looked up in until an organization sets its own: the most specific rate first. */
export const DEFAULT_COST_RATE_ORDER: readonly ProjectCostRateStep[] = [
	ProjectCostRateStep.EMPLOYEE_ACTIVITY_CARD,
	ProjectCostRateStep.EMPLOYEE_CARD,
	ProjectCostRateStep.LEVEL_ACTIVITY_CARD,
	ProjectCostRateStep.ACTIVITY_DEFAULT,
	ProjectCostRateStep.PAYROLL,
	ProjectCostRateStep.LOG_PAY_RATE
];

/** The shares of a budget, in percent, its managers are told at until an organization sets its own. */
export const DEFAULT_BUDGET_THRESHOLDS: readonly number[] = [80, 100];

/** One setting, resolved per organization. */
function setting(contribution: Omit<PluginSettingContribution, 'scope'>): PluginSettingContribution {
	return { ...contribution, scope: 'ORGANIZATION' };
}

/**
 * The organization settings this plugin declares, resolved through the platform settings store. Each one that could
 * refuse or change something an organization does today defaults to leaving it: logs keep the bill rates they get
 * today, approved time stays editable, holders may approve their own timesheet, time may be tracked on closed tasks,
 * dependencies only warn, and a moved task only proposes moving the ones after it.
 */
export const PROJECT_COSTING_SETTING_CONTRIBUTIONS: PluginSettingContribution[] = [
	setting({
		key: KEYS.COST_RATE_ORDER,
		type: 'json',
		default: DEFAULT_COST_RATE_ORDER,
		description: 'The order the cost rate of a time log is looked up in. The first place that has one is used.'
	}),
	setting({
		key: KEYS.BILL_RATE_MODE,
		type: 'string',
		default: ProjectBillRateMode.EXISTING_FIRST,
		description:
			'Which bill rate a new time log takes: the rates it gets today, or the rates of activity types and clients first.'
	}),
	setting({
		key: KEYS.LOCK_APPROVED_TIME,
		type: 'boolean',
		default: false,
		description: 'Lock the time of a timesheet once it is approved, until someone reopens it.'
	}),
	setting({
		key: KEYS.REFUSE_SELF_APPROVAL,
		type: 'boolean',
		default: false,
		description: 'Refuse a person who approves their own timesheet.'
	}),
	setting({
		key: KEYS.DEPENDENCY_ENFORCEMENT,
		type: 'string',
		default: ProjectDependencyEnforcement.WARN,
		description:
			'What happens when a task moves on while a task it depends on is open: nothing, a warning or a refusal.'
	}),
	setting({
		key: KEYS.CLOSED_TASK_TIME,
		type: 'string',
		default: ProjectClosedTaskTime.ALLOW,
		description: 'What happens to time on a completed or cancelled task: it is allowed, warned about or refused.'
	}),
	setting({
		key: KEYS.RESCHEDULING,
		type: 'string',
		default: ProjectReschedulingMode.PROPOSED,
		description: 'Whether moving a task moves the tasks that depend on it at once, or proposes the new dates.'
	}),
	setting({
		key: KEYS.MARGIN_REVENUE_BASIS,
		type: 'string',
		default: ProjectRevenueBasis.BILLED,
		description:
			"The revenue a project's margin is computed from: billed, recognized, or billed plus still billable."
	}),
	setting({
		key: KEYS.HEALTH_AT_RISK_PERCENT,
		type: 'number',
		default: 80,
		description: 'The share of the budget, in percent, from which a project is at risk.'
	}),
	setting({
		key: KEYS.HEALTH_OVER_PERCENT,
		type: 'number',
		default: 100,
		description: 'The share of the budget, in percent, from which a project is off track.'
	}),
	setting({
		key: KEYS.MIRROR_BUDGET,
		type: 'boolean',
		default: true,
		description: 'Copy the total of an approved budget to the budget of the project, which existing reports read.'
	}),
	setting({
		key: KEYS.BUDGET_SOURCE,
		type: 'string',
		default: ProjectBudgetSource.PROJECT,
		description: 'Which budget a project is measured against: its own, or the accounting budget kept on it.'
	}),
	setting({
		key: KEYS.PROJECT_CODE_SERIES_KEY,
		type: 'string',
		description: 'The number series new projects take their code from. Empty leaves the code to be typed.'
	}),
	setting({
		key: KEYS.BUDGET_THRESHOLDS,
		type: 'json',
		default: DEFAULT_BUDGET_THRESHOLDS,
		description: 'The shares of a budget line, in percent, at which the managers of the project are told once.'
	}),
	setting({
		key: KEYS.EVIDENCE_ACTIVITY_LEVEL,
		type: 'boolean',
		default: false,
		description: 'Include activity levels in the evidence file of a project invoice.'
	}),
	setting({
		key: KEYS.EVIDENCE_SCREENSHOTS,
		type: 'boolean',
		default: false,
		description:
			"Include screenshots in the evidence file of a project invoice, where the employee's own settings allow it."
	}),
	setting({
		key: KEYS.SUBMISSION_REMINDER_DAYS,
		type: 'number',
		description:
			'How many days before a period ends people are reminded to submit their timesheet. Empty sends no reminder.'
	})
];

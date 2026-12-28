import { InvoiceScheduleFrequencyEnum } from './invoice-schedule.model';
import { ProjectStatusEnum } from './organization-projects.model';
import { ProjectBillingEnum } from './organization.model';
import {
	PROJECT_COSTING_PERMISSIONS,
	PROJECT_COSTING_SETTING_KEYS,
	PROJECT_KEY_NONE,
	ProjectBudgetLineKind,
	ProjectBudgetVersionState,
	ProjectContractSource,
	ProjectCostingErrorCode,
	ProjectCostingEvent,
	ProjectCostRateStep,
	ProjectHealth,
	ProjectProgressMethod,
	TimeActivitySource,
	TimeBillSource,
	TimeCostApprovalState,
	TimeCostSource,
	TimesheetPortionOverride,
	TimesheetPortionState
} from './project-costing.model';
import { PermissionsEnum } from './role-permission.model';

describe('the project enumerations other code stores', () => {
	it('gain a paused status, and keep every value they had', () => {
		expect(ProjectStatusEnum).toEqual({
			OPEN: 'open',
			IN_PROGRESS: 'in-progress',
			COMPLETED: 'completed',
			CANCELLED: 'cancelled',
			CUSTOM: 'custom',
			PAUSED: 'paused'
		});
	});

	it('gain the retainer billing method, and keep every value they had', () => {
		expect(ProjectBillingEnum).toEqual({
			RATE: 'RATE',
			FLAT_FEE: 'FLAT_FEE',
			MILESTONES: 'MILESTONES',
			RETAINER: 'RETAINER'
		});
	});

	it('leave the frequencies of an invoice schedule as they were', () => {
		expect(Object.values(InvoiceScheduleFrequencyEnum)).toEqual(['WEEKLY', 'BIWEEKLY', 'MONTHLY']);
	});
});

describe('the permissions of project costing', () => {
	const keys = Object.keys(PROJECT_COSTING_PERMISSIONS);

	it('are seventeen, each stored under its own name', () => {
		expect(keys).toHaveLength(17);
		expect(Object.values(PROJECT_COSTING_PERMISSIONS)).toEqual(keys);
		keys.forEach((key) => expect(key).toMatch(/^PROJECT_[A-Z_]+$/));
	});

	it('repeat none of the platform', () => {
		const existing = new Set<string>(Object.values(PermissionsEnum));

		expect(keys.filter((key) => existing.has(key))).toEqual([]);
	});
});

describe('the settings, events and errors of project costing', () => {
	it('keep every setting key apart, under one prefix', () => {
		const values = Object.values(PROJECT_COSTING_SETTING_KEYS);

		expect(values).toHaveLength(17);
		expect(new Set(values).size).toBe(values.length);
		values.forEach((value) => expect(value).toMatch(/^projectCosting\.[a-zA-Z]+$/));
	});

	it('name every event once, under one prefix', () => {
		const values = Object.values(ProjectCostingEvent);

		expect(new Set(values).size).toBe(values.length);
		values.forEach((value) => expect(value).toMatch(/^project_costing\.[a-z_.]+$/));
	});

	it('answer an error with its own name', () => {
		expect(Object.values(ProjectCostingErrorCode)).toEqual(Object.keys(ProjectCostingErrorCode));
	});
});

describe('the stored values of project costing', () => {
	/** Each enumeration with the longest value its column holds. */
	const columns: [string, Record<string, string>, number][] = [
		['ProjectProgressMethod', ProjectProgressMethod, 16],
		['ProjectBillingEnum', ProjectBillingEnum, 16],
		['ProjectContractSource', ProjectContractSource, 16],
		['ProjectHealth', ProjectHealth, 12],
		['TimeActivitySource', TimeActivitySource, 16],
		['TimeCostSource', TimeCostSource, 24],
		['TimeBillSource', TimeBillSource, 24],
		['TimeCostApprovalState', TimeCostApprovalState, 12],
		['TimesheetPortionState', TimesheetPortionState, 16],
		['TimesheetPortionOverride', TimesheetPortionOverride, 24],
		['ProjectBudgetVersionState', ProjectBudgetVersionState, 16],
		['ProjectBudgetLineKind', ProjectBudgetLineKind, 16]
	];

	it.each(columns)('%s holds upper-case codes that fit their column', (_name, values, width) => {
		Object.entries(values).forEach(([key, value]) => {
			expect(value).toBe(key);
			expect(value.length).toBeLessThanOrEqual(width);
		});
	});

	it('looks a cost rate up in six places, the most specific first', () => {
		expect(Object.values(ProjectCostRateStep)).toEqual([
			'EMPLOYEE_ACTIVITY_CARD',
			'EMPLOYEE_CARD',
			'LEVEL_ACTIVITY_CARD',
			'ACTIVITY_DEFAULT',
			'PAYROLL',
			'LOG_PAY_RATE'
		]);
	});

	it('keeps the key of time without a project apart from every project id', () => {
		expect(PROJECT_KEY_NONE).toBe('-');
	});
});

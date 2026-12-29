import { BehaviorSubject } from 'rxjs';
import {
	IPayrollItem,
	IPayrollRun,
	PayrollFrequencyEnum,
	PayrollItemCategoryEnum,
	PayrollItemTypeEnum,
	PayrollRunStatusEnum,
	PermissionsEnum
} from '@gauzy/contracts';

/** The part of the app's `Store` these pages read, for a user who holds the given permissions. */
export function storeOf(permissions: PermissionsEnum[], { enabled = true, organization = true } = {}) {
	const selected = organization ? { id: 'org-1', tenantId: 'tenant-1', currency: 'EUR' } : null;
	const state = { enabled, permissions };
	return {
		state,
		selectedOrganization: selected as { id: string; tenantId: string; currency: string } | null,
		selectedOrganization$: new BehaviorSubject<unknown>(selected),
		featureOrganizations$: new BehaviorSubject<unknown[]>([]),
		featureTenant$: new BehaviorSubject<unknown[]>([]),
		userRolePermissions$: new BehaviorSubject<unknown[]>([]),
		user: { id: 'user-1', tenantId: 'tenant-1' },
		preferredLanguage: 'en',
		hasPermission: (permission: PermissionsEnum) => state.permissions.includes(permission),
		hasAnyPermission: (...any: PermissionsEnum[]) =>
			any.some((permission) => state.permissions.includes(permission)),
		hasFeatureEnabled: () => state.enabled
	};
}

export function payrollLine(id: string, overrides: Partial<IPayrollItem> = {}): IPayrollItem {
	return {
		id,
		payrollRunId: 'run-1',
		employeeId: 'employee-ada',
		type: PayrollItemTypeEnum.BASIC_SALARY,
		category: PayrollItemCategoryEnum.EARNING,
		amount: 3000,
		taxable: true,
		...overrides
	};
}

/** A run as the API answers it: the days as `YYYY-MM-DD`, whatever the contract calls them. */
export function payRun(overrides: Partial<IPayrollRun> = {}): IPayrollRun {
	return {
		id: 'run-1',
		periodStart: '2026-12-01' as unknown as Date,
		periodEnd: '2026-12-31' as unknown as Date,
		payDate: '2026-12-30' as unknown as Date,
		frequency: PayrollFrequencyEnum.MONTHLY,
		status: PayrollRunStatusEnum.DRAFT,
		currency: 'EUR',
		totalGross: 3000,
		totalDeductions: 450.5,
		totalNet: 2549.5,
		items: [
			payrollLine('tax', {
				type: PayrollItemTypeEnum.TAX_DEDUCTION,
				category: PayrollItemCategoryEnum.DEDUCTION,
				amount: 450.5
			}),
			payrollLine('salary')
		],
		...overrides
	};
}

/** A request the API refused, as Angular's `HttpClient` hands it over. */
export function refusal(status: number, message?: string | string[]) {
	return { status, error: { statusCode: status, message } };
}

jest.mock('@gauzy/core', () => jest.requireActual('./testing/core-stand-in').CORE_STAND_IN);

import { PermissionsEnum, RolesEnum } from '@gauzy/contracts';
import { getPermissionsFromPlugins } from '@gauzy/plugin';
import { AccountingSchedulePlugin } from './accounting-schedule.plugin';
import { ACCOUNTING_PERMISSION_CONTRIBUTIONS, AccountingPermissions } from './accounting.permissions';
import { AccountingPlugin } from './accounting.plugin';

const KEYS = [
	'ACCOUNTING_CHART_VIEW',
	'ACCOUNTING_CHART_EDIT',
	'ACCOUNTING_CHART_IMPORT',
	'ACCOUNTING_CHART_MERGE',
	'ACCOUNTING_SETTINGS_EDIT',
	'ACCOUNTING_FISCAL_YEAR_VIEW',
	'ACCOUNTING_FISCAL_YEAR_EDIT',
	'ACCOUNTING_LEDGER_BOOK_EDIT',
	'ANALYTIC_DIMENSION_VIEW',
	'ANALYTIC_DIMENSION_EDIT',
	'ACCOUNTING_OPENING_BALANCE_EDIT',
	'ACCOUNTING_OPENING_BALANCE_POST',
	'ACCOUNTING_ACCOUNT_POST_RESTRICTED'
];

describe('accounting permissions', () => {
	it('contributes the thirteen keys through the plugin, each labeled, grouped and described', () => {
		expect(getPermissionsFromPlugins([AccountingPlugin])).toEqual(ACCOUNTING_PERMISSION_CONTRIBUTIONS);
		expect(ACCOUNTING_PERMISSION_CONTRIBUTIONS.map((contribution) => contribution.value)).toEqual(KEYS);
		expect(Object.entries(AccountingPermissions)).toEqual(KEYS.map((key) => [key, key]));
		for (const contribution of ACCOUNTING_PERMISSION_CONTRIBUTIONS) {
			expect(contribution.label).not.toBe('');
			expect(contribution.description).toBeTruthy();
			expect(contribution.group).toBe('GENERAL');
		}
	});

	it('declares each key once: the plugin the worker hosts repeats none', () => {
		expect(getPermissionsFromPlugins([AccountingSchedulePlugin])).toEqual([]);
	});

	it('collides with no permission the platform already has', () => {
		const builtIn = new Set<string>(Object.values(PermissionsEnum));

		expect(KEYS.filter((key) => builtIn.has(key))).toEqual([]);
	});

	it('names administrators for every key, and managers and employees for viewing the dimensions only', () => {
		const namedFor = (role: RolesEnum) =>
			ACCOUNTING_PERMISSION_CONTRIBUTIONS.filter((contribution) => contribution.defaultFor?.includes(role)).map(
				(contribution) => contribution.value
			);

		expect(namedFor(RolesEnum.SUPER_ADMIN)).toEqual(KEYS);
		expect(namedFor(RolesEnum.ADMIN)).toEqual(KEYS);
		expect(namedFor(RolesEnum.MANAGER)).toEqual(['ANALYTIC_DIMENSION_VIEW']);
		expect(namedFor(RolesEnum.EMPLOYEE)).toEqual(['ANALYTIC_DIMENSION_VIEW']);
		for (const role of [RolesEnum.VIEWER, RolesEnum.DATA_ENTRY, RolesEnum.CANDIDATE, RolesEnum.INTERVIEWER]) {
			expect(namedFor(role)).toEqual([]);
		}
	});
});

jest.mock('@gauzy/ui-core/core', () => require('../testing/ui-core-core.mock'));

import { PAYROLL_NAV_GROUP, PAYROLL_ROUTE, PayrollUiPlugin } from './payroll-ui.plugin';
import { payrollFeatureGuard } from './guards/payroll-feature.guard';

describe('PayrollUiPlugin', () => {
	it('adds the Payroll group after Employees', () => {
		expect(PayrollUiPlugin.navMenu).toEqual([
			{ type: 'config', config: PAYROLL_NAV_GROUP, before: 'organization' }
		]);
	});

	it('serves /pages/payroll behind the feature guard', () => {
		expect(PayrollUiPlugin.routes).toEqual([PAYROLL_ROUTE]);
		expect(PAYROLL_ROUTE).toMatchObject({
			location: 'page-sections',
			path: 'payroll',
			canActivate: [payrollFeatureGuard]
		});
	});
});

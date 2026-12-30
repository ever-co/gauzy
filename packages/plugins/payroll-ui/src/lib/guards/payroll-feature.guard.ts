import { inject } from '@angular/core';
import { CanActivateFn, Router, UrlTree } from '@angular/router';
import { Store } from '@gauzy/ui-core/core';
import { PAYROLL_FALLBACK_LINK, PAYROLL_FEATURE } from '../payroll-ui.constants';

/**
 * Keeps `/pages/payroll` closed while `FEATURE_PAYROLL` is off, and sends the user to the dashboard.
 *
 * The organization's own feature switches are loaded by the page header, which is rendered only after the first page
 * of a visit was let in. On a page opened directly by its address no organization is selected yet and the answer is
 * not known: the page is let in, and `PayrollShellComponent` shows nothing until it is and then makes the same
 * decision. Waiting here instead would wait forever.
 */
export const payrollFeatureGuard: CanActivateFn = (): boolean | UrlTree => {
	const store = inject(Store);
	const router = inject(Router);
	if (store.hasFeatureEnabled(PAYROLL_FEATURE) || !store.selectedOrganization) {
		return true;
	}
	return router.parseUrl(PAYROLL_FALLBACK_LINK);
};

import { inject } from '@angular/core';
import { CanActivateFn, Router, UrlTree } from '@angular/router';
import { Store } from '@gauzy/ui-core/core';
import { RETURNS_LINK } from '../returns-ui.constants';
import { RETURNS_SECTIONS } from '../returns-ui.sections';

/**
 * The desk opens on the list of returns. A person who may see only claims or only exchanges is led to their page
 * instead; the desk's own route has already turned away anyone who may see none of them.
 */
export const returnsLandingGuard: CanActivateFn = (): boolean | UrlTree => {
	const store = inject(Store);
	const router = inject(Router);
	const first = RETURNS_SECTIONS.find((section) => store.hasPermission(section.permission));
	if (!first) return router.parseUrl('/pages/dashboard');
	return first.path ? router.parseUrl(`${RETURNS_LINK}/${first.path}`) : true;
};

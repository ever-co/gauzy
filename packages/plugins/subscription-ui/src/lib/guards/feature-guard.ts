import { inject } from '@angular/core';
import { CanActivateFn, Router, UrlTree } from '@angular/router';
import { FeatureEnum } from '@gauzy/contracts';
import { Store } from '@gauzy/ui-core/core';

/**
 * Keeps a page closed while a feature is off, and leads somewhere else instead.
 *
 * The organization's own feature switches are loaded by the page header, which is drawn only after the first page of
 * a visit was let in. For a page opened directly by its address no organization is selected yet and the answer is not
 * known: the page is let in, and the shell of the desk shows nothing until it is known and then decides the same way.
 * Waiting here instead would wait forever.
 */
export function featureGuard(feature: FeatureEnum, fallback: string): CanActivateFn {
	return (): boolean | UrlTree => {
		const store = inject(Store);
		const router = inject(Router);
		return store.hasFeatureEnabled(feature) || !store.selectedOrganization ? true : router.parseUrl(fallback);
	};
}

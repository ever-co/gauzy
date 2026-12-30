import { Injectable } from '@angular/core';
import { ActivatedRouteSnapshot } from '@angular/router';
import { environment } from '@gauzy/ui-config';
import { toHttpUrl } from '@gauzy/ui-core/common';

@Injectable({
	providedIn: 'root'
})
export class ExternalRedirectGuard {
	/**
	 * Checks if navigation can proceed.
	 *
	 * @param route - The activated route snapshot containing route parameters.
	 * @returns {boolean} - Returns false to prevent navigation to the route and true to allow navigation.
	 */
	canActivate(route: ActivatedRouteSnapshot): boolean {
		const externalUrl = route.paramMap.get('redirect');

		// If an external URL is provided in the route parameters
		if (externalUrl) {
			this.openCloudApp(externalUrl);
			return false; // Prevent navigation to the current route
		}

		return true; // Allow navigation if no external URL is found
	}

	/**
	 * Opens the link in a new tab. Anyone can write this address, so only the cloud app is opened: the one place the
	 * migration sends a user to (see `ImportExportComponent`).
	 */
	private openCloudApp(link: string): void {
		const target = toHttpUrl(link);
		const cloudApp = toHttpUrl(environment.GAUZY_CLOUD_APP);
		if (target && target.origin === cloudApp?.origin) {
			window.open(target.href, '_blank');
		}
	}
}

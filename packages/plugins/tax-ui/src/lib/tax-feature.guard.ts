import { inject } from '@angular/core';
import { CanActivateFn, Router, UrlTree } from '@angular/router';
import { Store } from '@gauzy/ui-core/core';
import { FEATURE_TAX, TAX_SETTINGS_FALLBACK } from './tax-ui.constants';

/**
 * Keeps the tax pages closed while `FEATURE_TAX` is off for the organization. The menu entry is hidden then too; the
 * guard covers a pasted link and a bookmark.
 */
export const taxFeatureGuard: CanActivateFn = (): boolean | UrlTree =>
	inject(Store).hasFeatureEnabled(FEATURE_TAX) ? true : inject(Router).parseUrl(TAX_SETTINGS_FALLBACK);

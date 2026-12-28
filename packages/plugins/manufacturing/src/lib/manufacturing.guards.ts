import { applyDecorators, UseGuards } from '@nestjs/common';
import { FeatureFlag } from '@gauzy/common';
import { FeatureFlagGuard, PermissionGuard, TenantPermissionGuard } from '@gauzy/core';
import { ManufacturingFeatures } from './manufacturing.features';

/**
 * Guards a manufacturing controller or resolver: the tenant, then the permission each route states, then the feature.
 * While the feature is off for the tenant, a route answers 404 to a caller who holds its permission, as if it did not
 * exist, and 403 to anyone else, as with the feature on. This is the order of the platform's other guarded routes.
 *
 * Every route has to state its permission with `@Permissions`: the guards let any user of the tenant into one that states
 * none, once the feature is on.
 */
export const ManufacturingGuarded = () =>
	applyDecorators(
		UseGuards(TenantPermissionGuard, PermissionGuard, FeatureFlagGuard),
		FeatureFlag(ManufacturingFeatures.MANUFACTURING)
	);

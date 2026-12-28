import { applyDecorators, UseGuards } from '@nestjs/common';
import { FeatureFlag } from '@gauzy/common';
import { FeatureFlagGuard, PermissionGuard, TenantPermissionGuard } from '@gauzy/core';
import { ManufacturingFeatures } from './manufacturing.features';

/**
 * Guards a manufacturing controller or resolver: the tenant, then the permission each route states, then the feature.
 * While the feature is off for the tenant, every route answers 404, as if it did not exist.
 */
export const ManufacturingGuarded = () =>
	applyDecorators(
		UseGuards(TenantPermissionGuard, PermissionGuard, FeatureFlagGuard),
		FeatureFlag(ManufacturingFeatures.MANUFACTURING)
	);

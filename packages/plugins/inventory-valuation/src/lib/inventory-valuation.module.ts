import { Module } from '@nestjs/common';

/**
 * The stock valuation feature's Nest wiring. Every controller it registers carries
 * `@FeatureFlag(FEATURE_INVENTORY_VALUATION)` with the `FeatureFlagGuard`, and every port it binds into the
 * inventory plugin answers as unbound for a tenant with the feature off.
 */
@Module({})
export class InventoryValuationModule {}

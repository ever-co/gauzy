import { Module } from '@nestjs/common';

/**
 * The business document engine's Nest wiring. Every controller it registers carries
 * `@FeatureFlag(BusinessDocumentsFeatures.BUSINESS_DOCUMENTS)` with the `FeatureFlagGuard`, so a
 * tenant with the flag off gets 404 on every route.
 */
@Module({})
export class BusinessDocumentsModule {}

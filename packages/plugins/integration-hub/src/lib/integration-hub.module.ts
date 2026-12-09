import { Module } from '@nestjs/common';

/**
 * The plugin's Nest wiring. Every controller and resolver it declares carries `FeatureFlagGuard` with
 * `@FeatureFlag(IntegrationHubFeatures.INTEGRATION_HUB)`, so a tenant with the feature off is answered 404 on each of
 * them, while the core webhook and integration routes answer as they always have.
 */
@Module({})
export class IntegrationHubModule {}

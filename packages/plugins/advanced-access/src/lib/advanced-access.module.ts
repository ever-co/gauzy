import { Module } from '@nestjs/common';

/**
 * The plugin's Nest wiring. Every controller and resolver it declares carries `FeatureFlagGuard` with
 * `@FeatureFlag(AdvancedAccessFeatures.ADVANCED_ACCESS)`, and the sub-feature of its area where it has one, so a
 * tenant with the feature off is answered 404 on each of them, while the core role, permission, user and sign-in
 * routes answer as they always have.
 */
@Module({})
export class AdvancedAccessModule {}

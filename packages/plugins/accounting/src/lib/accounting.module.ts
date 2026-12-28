import { Module } from '@nestjs/common';

/**
 * The plugin's Nest wiring. It registers no route and no provider yet. Every controller and resolver it comes to
 * declare carries `FeatureFlagGuard` with `@FeatureFlag(AccountingFeatures.ACCOUNTING)`, so a tenant with the feature
 * off is answered 404 on each of them.
 */
@Module({})
export class AccountingModule {}

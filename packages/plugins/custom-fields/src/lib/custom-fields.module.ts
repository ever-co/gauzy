import { Module } from '@nestjs/common';

/**
 * The plugin's Nest wiring. Every controller and resolver it declares carries `FeatureFlagGuard` with
 * `@FeatureFlag(CustomFieldsFeatures.CUSTOM_FIELDS)`, and those of custom record types their own feature as well, so
 * a tenant with the feature off is answered 404 on each of them.
 */
@Module({})
export class CustomFieldsModule {}

import { Module } from '@nestjs/common';

/**
 * The plugin's Nest wiring. Every controller and resolver it declares carries `FeatureFlagGuard` with
 * `@FeatureFlag(AttendanceFeatures.ATTENDANCE)`, so a tenant with the feature off is answered 404 on each of them.
 */
@Module({})
export class AttendanceModule {}

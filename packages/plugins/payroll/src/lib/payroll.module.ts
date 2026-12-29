import { Module } from '@nestjs/common';

/**
 * The plugin's Nest wiring. It declares no route: the pay-run pages read the register of the core, whose
 * `/payroll-run` routes keep their permissions and get no feature guard. Every controller and resolver added here
 * carries `FeatureFlagGuard` with `@FeatureFlag(PayrollFeatures.PAYROLL)`, so a tenant with the feature off is
 * answered 404 on each of them.
 */
@Module({})
export class PayrollModule {}

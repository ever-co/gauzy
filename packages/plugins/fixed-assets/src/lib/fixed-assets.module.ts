import { Module } from '@nestjs/common';
import { FixedAssetsPorts } from './ports/fixed-assets-ports.service';

/**
 * The plugin's Nest wiring. Every controller and resolver it declares carries `FeatureFlagGuard` with
 * `@FeatureFlag(FixedAssetsFeatures.FIXED_ASSETS)`, so a tenant with the feature off is answered 404 on each of them.
 */
@Module({
	providers: [FixedAssetsPorts],
	exports: [FixedAssetsPorts]
})
export class FixedAssetsModule {}

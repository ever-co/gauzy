import { Module } from '@nestjs/common';
import { MikroOrmModule } from '@mikro-orm/nestjs';
import { TypeOrmModule } from '@nestjs/typeorm';
import { FeatureModule, RolePermissionModule } from '@gauzy/core';
import { GoalPerformanceService } from './goals/goal-performance.service';
import { PERFORMANCE_REVIEWS_ENTITIES } from './performance-reviews.entities';
import { PERFORMANCE_REVIEWS_REPOSITORIES } from './performance-reviews.repositories';
import { PerformanceScopeService } from './performance-scope.service';
import { FocusAreaService } from './setup/focus-area.service';
import { PerformanceFirstEnableService } from './setup/performance-first-enable.service';
import { PerformanceSetupController } from './setup/performance-setup.controller';
import { RatingCriterionService } from './setup/rating-criterion.service';
import { RatingScaleService } from './setup/rating-scale.service';
import { ReviewTemplateService } from './templates/review-template.service';

/**
 * The plugin's Nest wiring. Every controller and resolver added here carries `FeatureFlagGuard` with
 * `@FeatureFlag(PerformanceReviewsFeatures.PERFORMANCE_REVIEWS)`, so a tenant with the feature off is answered 404 on
 * each of them.
 */
@Module({
	imports: [
		TypeOrmModule.forFeature([...PERFORMANCE_REVIEWS_ENTITIES]),
		MikroOrmModule.forFeature([...PERFORMANCE_REVIEWS_ENTITIES]),
		FeatureModule,
		RolePermissionModule
	],
	controllers: [PerformanceSetupController],
	providers: [
		...PERFORMANCE_REVIEWS_REPOSITORIES,
		PerformanceScopeService,
		PerformanceFirstEnableService,
		FocusAreaService,
		RatingCriterionService,
		RatingScaleService,
		ReviewTemplateService,
		GoalPerformanceService
	],
	exports: [
		...PERFORMANCE_REVIEWS_REPOSITORIES,
		FocusAreaService,
		RatingCriterionService,
		RatingScaleService,
		ReviewTemplateService,
		GoalPerformanceService
	]
})
export class PerformanceReviewsModule {}

import { GauzyCorePlugin as Plugin } from '@gauzy/plugin';
import { PERFORMANCE_REVIEWS_MIGRATIONS } from './database/performance-reviews-migrations';
import { PERFORMANCE_REVIEWS_ENTITIES } from './performance-reviews.entities';
import { PERFORMANCE_REVIEWS_FEATURE_CONTRIBUTIONS } from './performance-reviews.features';
import { PerformanceReviewsModule } from './performance-reviews.module';
import { PERFORMANCE_REVIEWS_PERMISSION_CONTRIBUTIONS } from './performance-reviews.permissions';
import { PERFORMANCE_REVIEWS_SETTING_CONTRIBUTIONS } from './performance-reviews.settings';

/**
 * Performance management: the setup reviews build on (focus areas, rating criteria, rating scales and review
 * templates) and what goals and key results carry beside their core records.
 *
 * Every installation loads it with `FEATURE_PERFORMANCE_REVIEWS` off. The core goal, key result and indicator
 * records, their routes and their pages stay as they are, and nothing changes for a tenant until the feature is
 * switched on.
 */
@Plugin({
	imports: [PerformanceReviewsModule],
	// Arrays, not factories: the platform resolves a factory for migrations but not for entities.
	entities: [...PERFORMANCE_REVIEWS_ENTITIES],
	migrations: PERFORMANCE_REVIEWS_MIGRATIONS,
	permissions: PERFORMANCE_REVIEWS_PERMISSION_CONTRIBUTIONS,
	features: PERFORMANCE_REVIEWS_FEATURE_CONTRIBUTIONS,
	settings: PERFORMANCE_REVIEWS_SETTING_CONTRIBUTIONS
})
export class PerformanceReviewsPlugin {}

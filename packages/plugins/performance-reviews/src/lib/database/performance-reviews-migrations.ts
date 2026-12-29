import { MigrationInterface } from 'typeorm';
import { CreatePerformanceSetupTables1791000027100 } from './migrations/1791000027100-CreatePerformanceSetupTables';
import { CreateGoalPerformanceTables1791000027110 } from './migrations/1791000027110-CreateGoalPerformanceTables';
import { SeedPerformanceReviewsFeature1791000027190 } from './migrations/1791000027190-SeedPerformanceReviewsFeature';
import { SeedPerformanceReviewsRolePermissions1791000027195 } from './migrations/1791000027195-SeedPerformanceReviewsRolePermissions';

/** The plugin's migrations, oldest first; the platform orders them with its own by their timestamps. */
export const PERFORMANCE_REVIEWS_MIGRATIONS: Array<new () => MigrationInterface> = [
	CreatePerformanceSetupTables1791000027100,
	CreateGoalPerformanceTables1791000027110,
	SeedPerformanceReviewsFeature1791000027190,
	SeedPerformanceReviewsRolePermissions1791000027195
];

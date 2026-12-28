import { Module } from '@nestjs/common';
import { MikroOrmModule } from '@mikro-orm/nestjs';
import { TypeOrmModule } from '@nestjs/typeorm';
import { PROJECT_COSTING_ENTITIES } from './project-costing-entities';
import { PROJECT_COSTING_REPOSITORIES } from './project-costing-repositories';

/**
 * The plugin's Nest wiring: its entities with both ORMs, and the repositories its services read them through. Every
 * controller and resolver it declares carries `FeatureFlagGuard` with
 * `@FeatureFlag(ProjectCostingFeatures.PROJECT_COSTING)`, so a tenant with the feature off is answered 404 on each of
 * them, while the core project, task, timer, timesheet and invoice routes answer as they always have.
 */
@Module({
	imports: [TypeOrmModule.forFeature(PROJECT_COSTING_ENTITIES), MikroOrmModule.forFeature(PROJECT_COSTING_ENTITIES)],
	providers: PROJECT_COSTING_REPOSITORIES
})
export class ProjectCostingModule {}

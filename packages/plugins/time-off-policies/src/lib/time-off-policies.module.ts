import { Module } from '@nestjs/common';
import { MikroOrmModule } from '@mikro-orm/nestjs';
import { TypeOrmModule } from '@nestjs/typeorm';
import { TIME_OFF_POLICIES_ENTITIES } from './time-off-policies-entities';
import { TIME_OFF_POLICIES_REPOSITORIES } from './time-off-policies-repositories';

/**
 * The plugin's Nest wiring: its entities with both ORMs, and the repositories its services read them through. It
 * declares no route yet, and binds none of the hooks of the core time-off module, so requests and balances are counted
 * as before. Every controller and resolver added here carries `FeatureFlagGuard` with
 * `@FeatureFlag(TimeOffPoliciesFeatures.TIME_OFF_POLICIES)`, so a tenant with the feature off is answered 404 on each
 * of them.
 */
@Module({
	imports: [
		TypeOrmModule.forFeature(TIME_OFF_POLICIES_ENTITIES),
		MikroOrmModule.forFeature(TIME_OFF_POLICIES_ENTITIES)
	],
	providers: TIME_OFF_POLICIES_REPOSITORIES
})
export class TimeOffPoliciesModule {}

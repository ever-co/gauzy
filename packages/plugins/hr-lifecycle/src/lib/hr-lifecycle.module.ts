import { Module } from '@nestjs/common';
import { MikroOrmModule } from '@mikro-orm/nestjs';
import { TypeOrmModule } from '@nestjs/typeorm';
import { HR_LIFECYCLE_ENTITIES } from './entities';
import { HR_LIFECYCLE_REPOSITORIES } from './repositories';

/**
 * The plugin's Nest wiring: the repositories of the HR record in both ORMs. It declares no route: a route that
 * returns personal data also records who read it. Every controller and resolver added here carries `FeatureFlagGuard`
 * with `@FeatureFlag(HrLifecycleFeatures.HR_LIFECYCLE)`, so a tenant with the feature off is answered 404 on each of
 * them.
 */
@Module({
	imports: [
		TypeOrmModule.forFeature([...HR_LIFECYCLE_ENTITIES]),
		MikroOrmModule.forFeature([...HR_LIFECYCLE_ENTITIES])
	],
	providers: [...HR_LIFECYCLE_REPOSITORIES],
	exports: [...HR_LIFECYCLE_REPOSITORIES]
})
export class HrLifecycleModule {}

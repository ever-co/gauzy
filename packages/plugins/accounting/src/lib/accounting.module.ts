import { Module } from '@nestjs/common';
import { MikroOrmModule } from '@mikro-orm/nestjs';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ACCOUNTING_ENTITIES } from './accounting-entities';
import { ACCOUNTING_REPOSITORIES } from './accounting-repositories';

/**
 * The plugin's Nest wiring: its entities with both ORMs, and the repositories its services read them through. It
 * registers no route yet. Every controller and resolver it comes to declare carries `FeatureFlagGuard` with
 * `@FeatureFlag(AccountingFeatures.ACCOUNTING)`, so a tenant with the feature off is answered 404 on each of them.
 */
@Module({
	imports: [TypeOrmModule.forFeature(ACCOUNTING_ENTITIES), MikroOrmModule.forFeature(ACCOUNTING_ENTITIES)],
	providers: ACCOUNTING_REPOSITORIES
})
export class AccountingModule {}

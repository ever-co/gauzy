import { Global, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { MikroOrmModule } from '@mikro-orm/nestjs';
import { USAGE_METER } from '@gauzy/contracts';
import { UsageCounter } from './usage-counter.entity';
import { UsageMeterService } from './usage-meter.service';
import { MikroOrmUsageCounterRepository } from './repository/mikro-orm-usage-counter.repository';
import { TypeOrmUsageCounterRepository } from './repository/type-orm-usage-counter.repository';

/**
 * The usage meter, bound to `USAGE_METER`.
 *
 * Global, so a plugin that counts injects the token with `@Optional() @Inject(USAGE_METER)` without importing
 * `StatsModule`, whose imports reach across the whole platform. Global means available once imported:
 * `StatsModule` imports it, which registers it in the API, and a process that builds its own module graph (the
 * worker) has to import it itself before anything there counts.
 */
@Global()
@Module({
	imports: [TypeOrmModule.forFeature([UsageCounter]), MikroOrmModule.forFeature([UsageCounter])],
	providers: [
		UsageMeterService,
		TypeOrmUsageCounterRepository,
		MikroOrmUsageCounterRepository,
		{ provide: USAGE_METER, useExisting: UsageMeterService }
	],
	exports: [UsageMeterService, USAGE_METER]
})
export class UsageMeterModule {}

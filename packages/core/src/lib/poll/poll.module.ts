import { Global, Module } from '@nestjs/common';
import { DiscoveryModule } from '@nestjs/core';
import { CqrsModule } from '@nestjs/cqrs';
import { TypeOrmModule } from '@nestjs/typeorm';
import { MikroOrmModule } from '@mikro-orm/nestjs';
import { CORE_POLLS } from '@gauzy/contracts';
import { RolePermissionModule } from '../role-permission/role-permission.module';
import { PollController } from './poll.controller';
import { PollHostAccessRegistry } from './poll-host-access.registry';
import { Poll } from './poll.entity';
import { PollOption } from './poll-option.entity';
import { PollVote } from './poll-vote.entity';
import { PollService } from './poll.service';
import {
	MikroOrmPollOptionRepository,
	MikroOrmPollRepository,
	MikroOrmPollVoteRepository,
	TypeOrmPollOptionRepository,
	TypeOrmPollRepository,
	TypeOrmPollVoteRepository
} from './repository';

/**
 * The platform's polls, on any record whose type registers a host policy. `@Global()` so that a package hosting polls
 * injects `CORE_POLLS` (or `PollService`) with `@Optional() @Inject(…)` without importing this module. Discovery finds the
 * host policies among every module's providers; `RolePermissionModule` is there for `PermissionGuard`.
 */
@Global()
@Module({
	imports: [
		TypeOrmModule.forFeature([Poll, PollOption, PollVote]),
		MikroOrmModule.forFeature([Poll, PollOption, PollVote]),
		CqrsModule,
		DiscoveryModule,
		RolePermissionModule
	],
	controllers: [PollController],
	providers: [
		PollService,
		PollHostAccessRegistry,
		{ provide: CORE_POLLS, useExisting: PollService },
		TypeOrmPollRepository,
		TypeOrmPollOptionRepository,
		TypeOrmPollVoteRepository,
		MikroOrmPollRepository,
		MikroOrmPollOptionRepository,
		MikroOrmPollVoteRepository
	],
	exports: [PollService, PollHostAccessRegistry, CORE_POLLS]
})
export class PollModule {}

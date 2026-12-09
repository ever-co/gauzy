import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
// eslint-disable-next-line @typescript-eslint/no-unused-vars
import { EntityRepositoryType } from '@mikro-orm/core';
import { IPoll, IPollOption, PollStatusEnum } from '@gauzy/contracts';
import { BasePerEntityType, PollOption } from '../core/entities/internal';
import { MultiORMColumn, MultiORMEntity, MultiORMOneToMany } from '../core/decorators/entity';
import { MikroOrmPollRepository } from './repository/mikro-orm-poll.repository';

/**
 * A question with options on a host record (`entity`, `entityId`). The record type's host access policy says who may
 * read, create, vote on, close and delete its polls; a type without a policy carries none. The poll is stored in the
 * host record's organization. Its author is the base entity's `createdByUserId`.
 *
 * `totalVotes` counts voters and each option's `votes` the voters who chose it: both move in the transaction that
 * changes a ballot, so a read never counts the ballots themselves.
 */
@MultiORMEntity('poll', { mikroOrmRepository: () => MikroOrmPollRepository })
export class Poll extends BasePerEntityType implements IPoll {
	[EntityRepositoryType]?: MikroOrmPollRepository;

	@ApiProperty({ type: () => String })
	@MultiORMColumn({ type: 'text' })
	question: string;

	@ApiProperty({ type: () => Boolean, default: false })
	@MultiORMColumn({ default: false })
	multiple: boolean;

	@ApiPropertyOptional({ type: () => Number })
	@MultiORMColumn({ type: 'int', nullable: true })
	maxChoices?: number | null;

	@ApiProperty({ type: () => Boolean, default: false })
	@MultiORMColumn({ default: false })
	anonymous: boolean;

	@ApiProperty({ type: () => Boolean, default: true })
	@MultiORMColumn({ default: true })
	allowChange: boolean;

	@ApiProperty({ type: () => Boolean, default: false })
	@MultiORMColumn({ default: false })
	resultsAfterClose: boolean;

	@ApiPropertyOptional({ type: () => Date })
	@MultiORMColumn({ nullable: true })
	closesAt?: Date | null;

	@ApiProperty({ type: () => String, enum: PollStatusEnum })
	@MultiORMColumn({ default: PollStatusEnum.OPEN })
	status: PollStatusEnum;

	@ApiProperty({ type: () => Number })
	@MultiORMColumn({ type: 'int', default: 0 })
	totalVotes: number;

	/*
	|--------------------------------------------------------------------------
	| @OneToMany
	|--------------------------------------------------------------------------
	*/

	@MultiORMOneToMany(() => PollOption, (option) => option.poll)
	options?: IPollOption[];
}

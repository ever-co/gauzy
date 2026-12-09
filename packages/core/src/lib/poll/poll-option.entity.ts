import { ApiProperty } from '@nestjs/swagger';
// eslint-disable-next-line @typescript-eslint/no-unused-vars
import { EntityRepositoryType } from '@mikro-orm/core';
import { JoinColumn, RelationId } from 'typeorm';
import { ID, IPoll, IPollOption } from '@gauzy/contracts';
import { Poll, TenantOrganizationBaseEntity } from '../core/entities/internal';
import { ColumnIndex, MultiORMColumn, MultiORMEntity, MultiORMManyToOne } from '../core/decorators/entity';
import { MikroOrmPollOptionRepository } from './repository/mikro-orm-poll-option.repository';

/** One answer a poll offers, and how many voters chose it. The options go with their poll. */
@MultiORMEntity('poll_option', { mikroOrmRepository: () => MikroOrmPollOptionRepository })
export class PollOption extends TenantOrganizationBaseEntity implements IPollOption {
	[EntityRepositoryType]?: MikroOrmPollOptionRepository;

	@ApiProperty({ type: () => String, maxLength: 255 })
	@MultiORMColumn({ length: 255 })
	label: string;

	/** The order the options are shown in, from 0. */
	@ApiProperty({ type: () => Number })
	@MultiORMColumn({ type: 'int' })
	position: number;

	@ApiProperty({ type: () => Number })
	@MultiORMColumn({ type: 'int', default: 0 })
	votes: number;

	/*
	|--------------------------------------------------------------------------
	| @ManyToOne
	|--------------------------------------------------------------------------
	*/

	@MultiORMManyToOne(() => Poll, (poll) => poll.options, {
		nullable: false,
		onDelete: 'CASCADE'
	})
	@JoinColumn()
	poll?: IPoll;

	@ApiProperty({ type: () => String })
	@RelationId((it: PollOption) => it.poll)
	@ColumnIndex()
	@MultiORMColumn({ relationId: true })
	pollId: ID;
}

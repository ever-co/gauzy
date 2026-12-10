import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
// eslint-disable-next-line @typescript-eslint/no-unused-vars
import { EntityRepositoryType } from '@mikro-orm/core';
import { JoinColumn, RelationId } from 'typeorm';
import { ID, IPoll, IPollOption, IPollVote } from '@gauzy/contracts';
import { Poll, PollOption, TenantOrganizationBaseEntity } from '../core/entities/internal';
import { ColumnIndex, MultiORMColumn, MultiORMEntity, MultiORMManyToOne } from '../core/decorators/entity';
import { ExportRedacted } from '../export-import/export-redact.decorator';
import { MikroOrmPollVoteRepository } from './repository/mikro-orm-poll-vote.repository';

/**
 * One option a voter chose. The voter is `voterUserId` on a poll that shows who voted, and `voterKeyHash` on an
 * anonymous one (a keyed hash of the user and the poll) or for a guest a host lets vote; the other one is null.
 *
 * The unique keys are what count a person once. Per voter, an option is chosen at most once, and the voter's choices
 * are numbered from 0 (`choiceIndex`): a single-answer ballot only ever has 0, so two answers of one person, from two
 * devices at the same moment, cannot both be stored. A null voter column never collides, on any of the three
 * databases, so each key only binds the rows that carry its voter.
 */
@MultiORMEntity('poll_vote', { mikroOrmRepository: () => MikroOrmPollVoteRepository })
@ColumnIndex('IDX_poll_vote_user_option', ['pollId', 'optionId', 'voterUserId'], { unique: true })
@ColumnIndex('IDX_poll_vote_key_option', ['pollId', 'optionId', 'voterKeyHash'], { unique: true })
@ColumnIndex('IDX_poll_vote_user_choice', ['pollId', 'voterUserId', 'choiceIndex'], { unique: true })
@ColumnIndex('IDX_poll_vote_key_choice', ['pollId', 'voterKeyHash', 'choiceIndex'], { unique: true })
export class PollVote extends TenantOrganizationBaseEntity implements IPollVote {
	[EntityRepositoryType]?: MikroOrmPollVoteRepository;

	@ApiProperty({ type: () => Number })
	@MultiORMColumn({ type: 'int', default: 0 })
	choiceIndex: number;

	@ApiPropertyOptional({ type: () => String })
	@MultiORMColumn({ type: 'uuid', nullable: true })
	voterUserId?: ID | null;

	/**
	 * Blank in an export archive, should poll votes ever be exported: `RepositoriesService` registers no poll repository
	 * today, so an archive has none. On an anonymous poll this column stands for the voter, and a deployment without a
	 * key of its own hashes the voter without a key: whoever held the archive and the user ids could tell who voted
	 * what. A blank vote still counts, but it no longer stands for anyone: a later ballot of the same voter (anonymous or
	 * guest) cannot find it, so with `allowChange` off that repeat vote is counted too. An import into another
	 * installation (another key) could not match the voter either. Whoever adds polls to the export weighs that against
	 * the anonymity this protects.
	 */
	@ExportRedacted({ blank: true })
	@ApiPropertyOptional({ type: () => String })
	@MultiORMColumn({ length: 64, nullable: true })
	voterKeyHash?: string | null;

	/*
	|--------------------------------------------------------------------------
	| @ManyToOne
	|--------------------------------------------------------------------------
	*/

	@MultiORMManyToOne(() => Poll, {
		nullable: false,
		onDelete: 'CASCADE'
	})
	@JoinColumn()
	poll?: IPoll;

	/** Indexed by the unique keys above, whose first column it is. */
	@ApiProperty({ type: () => String })
	@RelationId((it: PollVote) => it.poll)
	@MultiORMColumn({ relationId: true })
	pollId: ID;

	@MultiORMManyToOne(() => PollOption, {
		nullable: false,
		onDelete: 'CASCADE'
	})
	@JoinColumn()
	option?: IPollOption;

	@ApiProperty({ type: () => String })
	@RelationId((it: PollVote) => it.option)
	@ColumnIndex()
	@MultiORMColumn({ relationId: true })
	optionId: ID;
}

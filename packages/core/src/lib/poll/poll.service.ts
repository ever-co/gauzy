import {
	BadRequestException,
	ConflictException,
	ForbiddenException,
	Injectable,
	NotFoundException,
	Optional
} from '@nestjs/common';
import { EventBus } from '@nestjs/cqrs';
import { EntityManager, FindOptionsWhere, In, IsNull, Not } from 'typeorm';
import {
	BaseEntityEnum,
	ICorePolls,
	ID,
	IPollCreateInput,
	IPollHostFindInput,
	IPollView,
	IPollVoteInput,
	PollStatusEnum
} from '@gauzy/contracts';
import { RequestContext } from '../core/context/request-context';
import { isUniqueViolation } from '../core/errors/unique-violation';
import { IPollHost, PollHostAction } from './poll-host-access.policy';
import { PollHostAccessRegistry } from './poll-host-access.registry';
import { PollEvent, PollEventType } from './poll.event';
import { Poll } from './poll.entity';
import { PollOption } from './poll-option.entity';
import { PollVote } from './poll-vote.entity';
import { anonymousVoterHashes } from './poll-voter-key';
import { ballotProblemOf, isPollOpen, pollCreationProblemOf, pollViewOf, voterCountDelta } from './poll.rules';
import { TypeOrmPollRepository } from './repository/type-orm-poll.repository';
import { TypeOrmPollVoteRepository } from './repository/type-orm-poll-vote.repository';

/** The refusal of a ballot on a poll that takes no more votes. */
export const POLL_CLOSED = 'The poll is closed.';

const POLL_NOT_FOUND = 'Poll not found.';

/** A guest's key hash, as a host states it: the 64 hexadecimal characters of a SHA-256 or an HMAC-SHA256. */
const GUEST_KEY_HASH = /^[0-9a-f]{64}$/;

/** What a caller who may read a host record but not act on its polls is told. */
const REFUSALS: Readonly<Record<Exclude<PollHostAction, 'read'>, string>> = {
	create: 'You cannot add a poll to this record.',
	vote: 'You cannot vote on this poll.',
	close: 'You cannot close this poll.',
	delete: 'You cannot delete this poll.'
};

/** Who casts a ballot, and how their earlier ballot is found. */
interface IPollVoter {
	/** The voter columns each choice of a new ballot is stored with. */
	readonly stored: Pick<PollVote, 'voterUserId' | 'voterKeyHash'>;
	/** The condition that finds the voter's earlier choices, under any hash they may have been stored with. */
	readonly ballot: FindOptionsWhere<PollVote>;
}

/**
 * The platform's polls (`/api/polls` and `CORE_POLLS`): a question with options on a host record, governed by the host
 * type's `@PollHostAccessPolicy()`. Every read and write is scoped to the caller's tenant, and checked with the policy:
 * a poll whose host the caller cannot read answers 404, an action the policy refuses 403.
 *
 * A ballot replaces the voter's earlier one in one transaction, under the row lock of its poll, and the unique keys of
 * `poll_vote` count each person once. The writes of a ballot run without the entity listeners, which would record the
 * voter as the author of the row they change: on an anonymous poll nothing stored names a voter.
 */
@Injectable()
export class PollService implements ICorePolls {
	constructor(
		private readonly typeOrmPollRepository: TypeOrmPollRepository,
		private readonly typeOrmPollVoteRepository: TypeOrmPollVoteRepository,
		private readonly hostPolicies: PollHostAccessRegistry,
		@Optional() private readonly eventBus?: EventBus
	) {}

	/**
	 * Adds a poll to a host record, in the record's organization, the caller as its author.
	 *
	 * @param input The host record, the question, the options and the answer rules.
	 * @param manager A transaction of the caller's to join (a host that stores its own record with the poll). No
	 *        `created` event is published then: that transaction may still roll back, and the host announces its record,
	 *        the poll with it, once it commits.
	 * @throws BadRequestException for a record type without a host policy, or options and rules that do not hold.
	 */
	async create(input: IPollCreateInput, manager?: EntityManager): Promise<IPollView> {
		const problem = pollCreationProblemOf(input, new Date());
		if (problem) {
			throw new BadRequestException(problem);
		}
		const host = await this.hostOrFail('create', input.entity, input.entityId);
		const tenantId = this.tenantIdOrFail();
		const poll = await this.inTransaction(manager, (transaction) =>
			this.insertPoll(transaction, input, host, tenantId)
		);
		if (!manager) {
			this.publish('created', poll, RequestContext.currentUserId());
		}
		return pollViewOf({ poll, options: poll.options ?? [], myOptionIds: [], now: new Date() });
	}

	/** One poll, with who chose each option when it shows who voted. */
	async findOne(id: ID): Promise<IPollView> {
		const poll = await this.readablePollOrFail(id);
		const [view] = await this.viewsOf([poll], true);
		return view;
	}

	/** The polls of one host record, oldest first, without their voters. */
	async findByHost(input: IPollHostFindInput): Promise<IPollView[]> {
		await this.hostOrFail('read', input.entity, input.entityId);
		const tenantId = this.tenantIdOrFail();
		const polls = await this.typeOrmPollRepository.find({
			where: { tenantId, entity: input.entity, entityId: input.entityId },
			relations: { options: true },
			order: { createdAt: 'ASC' }
		});
		return await this.viewsOf(polls, false);
	}

	/**
	 * Records the caller's ballot, replacing the one they cast before; no option withdraws it.
	 *
	 * @param id The poll.
	 * @param input The options chosen.
	 * @param guestKeyHash The key hash of a guest a host lets vote; the caller's user votes otherwise.
	 * @throws ConflictException when the poll is closed, or does not let a vote be changed.
	 */
	async vote(id: ID, input: IPollVoteInput, guestKeyHash?: string): Promise<IPollView> {
		const poll = await this.pollOrFail(id);
		await this.hostOrFail('vote', poll.entity, poll.entityId, poll);
		const optionIds = input.optionIds ?? [];
		const options = poll.options ?? [];
		const problem = ballotProblemOf(
			poll,
			optionIds,
			options.map((option) => option.id)
		);
		if (problem) {
			throw new BadRequestException(problem);
		}
		if (!isPollOpen(poll, new Date())) {
			throw new ConflictException(POLL_CLOSED);
		}
		const voter = this.voterOrFail(poll, guestKeyHash);
		await this.castBallot(poll, voter, optionIds);
		this.publish('changed', poll, this.actorOfBallot(poll));
		const counted = await this.pollOrFail(id);
		const [view] = await this.viewsOf([counted], true, guestKeyHash);
		return view;
	}

	/** Closes the poll: it takes no more votes. Closing a closed poll changes nothing. */
	async close(id: ID): Promise<IPollView> {
		const poll = await this.pollOrFail(id);
		await this.hostOrFail('close', poll.entity, poll.entityId, poll);
		const { affected } = await this.typeOrmPollRepository.update(
			{ id: poll.id, tenantId: poll.tenantId, status: PollStatusEnum.OPEN },
			{ status: PollStatusEnum.CLOSED }
		);
		if (affected) {
			this.publish('closed', poll, RequestContext.currentUserId());
		}
		return await this.findOne(id);
	}

	/** Withdraws the poll from its host: it is kept, and reads as missing. */
	async delete(id: ID): Promise<void> {
		const poll = await this.pollOrFail(id);
		await this.hostOrFail('delete', poll.entity, poll.entityId, poll);
		await this.typeOrmPollRepository.softDelete({ id: poll.id, tenantId: poll.tenantId });
		this.publish('deleted', poll, RequestContext.currentUserId());
	}

	/** The poll in the caller's tenant; its host's policy is asked by the caller of this. */
	private async pollOrFail(id: ID): Promise<Poll> {
		const tenantId = this.tenantIdOrFail();
		// With its options in one statement, so its number of voters and their counts are one snapshot: `find`, since
		// `findOne` with a joined relation reads the id first and the rows in a second statement.
		const [poll] = await this.typeOrmPollRepository.find({ where: { id, tenantId }, relations: { options: true } });
		if (!poll) {
			throw new NotFoundException(POLL_NOT_FOUND);
		}
		return poll;
	}

	private async readablePollOrFail(id: ID): Promise<Poll> {
		const poll = await this.pollOrFail(id);
		await this.hostOrFail('read', poll.entity, poll.entityId, poll);
		return poll;
	}

	/**
	 * The host record, when its policy lets the caller read its polls and then take `action` on them.
	 *
	 * @throws BadRequestException when a poll is added to a record type without a host policy.
	 * @throws NotFoundException when the caller cannot read the record, or its type has no policy any more.
	 * @throws ForbiddenException when the caller can read the record but not take `action`.
	 */
	private async hostOrFail(
		action: PollHostAction,
		entity: BaseEntityEnum,
		entityId: ID,
		poll?: Poll
	): Promise<IPollHost> {
		const policy = this.hostPolicies.policyFor(entity);
		if (!policy) {
			throw missingPolicyRefusal(action, entity);
		}
		const readable = await policy.findHost('read', entityId, poll);
		if (!readable) {
			throw new NotFoundException(notFoundMessageOf(poll));
		}
		if (action === 'read') {
			return readable;
		}
		const host = await policy.findHost(action, entityId, poll);
		if (!host) {
			throw new ForbiddenException(REFUSALS[action]);
		}
		return host;
	}

	private tenantIdOrFail(): ID {
		const tenantId = RequestContext.currentTenantId();
		if (!tenantId) {
			throw new ForbiddenException('Polls are read and written inside a tenant.');
		}
		return tenantId;
	}

	private async inTransaction<T>(
		manager: EntityManager | undefined,
		work: (transaction: EntityManager) => Promise<T>
	): Promise<T> {
		if (manager) {
			return await work(manager);
		}
		return await this.typeOrmPollRepository.manager.transaction(work);
	}

	private async insertPoll(
		manager: EntityManager,
		input: IPollCreateInput,
		host: IPollHost,
		tenantId: ID
	): Promise<Poll> {
		const polls = manager.getRepository(Poll);
		const options = manager.getRepository(PollOption);
		const poll = await polls.save(
			polls.create({
				tenantId,
				organizationId: host.organizationId,
				entity: input.entity,
				entityId: input.entityId,
				question: input.question.trim(),
				multiple: input.multiple ?? false,
				maxChoices: input.maxChoices ?? null,
				anonymous: input.anonymous ?? false,
				allowChange: input.allowChange ?? true,
				resultsAfterClose: input.resultsAfterClose ?? false,
				closesAt: input.closesAt ?? null,
				status: PollStatusEnum.OPEN,
				totalVotes: 0
			})
		);
		const rows = input.options.map((label, position) =>
			options.create({
				tenantId,
				organizationId: host.organizationId,
				pollId: poll.id,
				label: label.trim(),
				position,
				votes: 0
			})
		);
		poll.options = await options.save(rows);
		return poll;
	}

	private voterOrFail(poll: Poll, guestKeyHash?: string): IPollVoter {
		const voter = voterOf(poll, RequestContext.currentUserId(), guestKeyHash);
		if (!voter) {
			throw new ForbiddenException('Sign in to vote.');
		}
		return voter;
	}

	/** The ballot write, refused as a conflict when a unique key finds the voter counted already. */
	private async castBallot(poll: Poll, voter: IPollVoter, optionIds: ID[]): Promise<void> {
		try {
			await this.typeOrmPollRepository.manager.transaction((manager) =>
				replaceBallot(manager, poll, voter, optionIds)
			);
		} catch (error) {
			if (isUniqueViolation(error)) {
				throw new ConflictException('Your vote changed at the same moment. Read the poll and vote again.');
			}
			throw error;
		}
	}

	/** Who an event names for a ballot: nobody on an anonymous poll. */
	private actorOfBallot(poll: Poll): ID | null {
		if (poll.anonymous) {
			return null;
		}
		return RequestContext.currentUserId();
	}

	/** The choices of the reader (the caller's user, or the guest a host names) on each poll. */
	private async choicesOfReader(polls: Poll[], guestKeyHash?: string): Promise<PollVote[]> {
		const userId = RequestContext.currentUserId();
		const conditions: FindOptionsWhere<PollVote>[] = [];
		for (const poll of polls) {
			const voter = voterOf(poll, userId, guestKeyHash);
			if (voter) {
				conditions.push({ ...voter.ballot, tenantId: poll.tenantId, pollId: poll.id });
			}
		}
		if (conditions.length === 0) {
			return [];
		}
		return await this.typeOrmPollVoteRepository.find({ where: conditions, order: { choiceIndex: 'ASC' } });
	}

	/** Who chose each option, by option id, on the polls that show who voted. */
	private async votersOf(polls: Poll[]): Promise<Map<ID, ID[]>> {
		const voters = new Map<ID, ID[]>();
		const named = polls.filter((poll) => !poll.anonymous);
		if (named.length === 0) {
			return voters;
		}
		const votes = await this.typeOrmPollVoteRepository.find({
			where: {
				tenantId: named[0].tenantId,
				pollId: In(named.map((poll) => poll.id)),
				voterUserId: Not(IsNull())
			},
			order: { createdAt: 'ASC' }
		});
		for (const vote of votes) {
			const optionVoters = voters.get(vote.optionId) ?? [];
			optionVoters.push(vote.voterUserId);
			voters.set(vote.optionId, optionVoters);
		}
		return voters;
	}

	private async viewsOf(polls: Poll[], withVoters: boolean, guestKeyHash?: string): Promise<IPollView[]> {
		if (polls.length === 0) {
			return [];
		}
		const choices = await this.choicesOfReader(polls, guestKeyHash);
		let votersByOption: Map<ID, ID[]> | undefined;
		if (withVoters) {
			votersByOption = await this.votersOf(polls);
		}
		const now = new Date();
		return polls.map((poll) =>
			pollViewOf({
				poll,
				options: poll.options ?? [],
				myOptionIds: choices.filter((choice) => choice.pollId === poll.id).map((choice) => choice.optionId),
				votersByOption,
				now
			})
		);
	}

	private publish(type: PollEventType, poll: Poll, actorUserId: ID | null): void {
		const { id, entity, entityId, tenantId, organizationId } = poll;
		this.eventBus?.publish(new PollEvent(type, { id, entity, entityId, tenantId, organizationId }, actorUserId));
	}
}

/** The refusal for a record type no host policy names: nothing to add a poll to, or a poll that reads as missing. */
function missingPolicyRefusal(action: PollHostAction, entity: BaseEntityEnum): Error {
	if (action === 'create') {
		return new BadRequestException(`A ${entity} cannot carry polls.`);
	}
	return new NotFoundException(POLL_NOT_FOUND);
}

function notFoundMessageOf(poll?: Poll): string {
	if (poll) {
		return POLL_NOT_FOUND;
	}
	return 'The record the poll is for was not found.';
}

/**
 * The voter of a ballot on one poll: the guest a host names by its key hash, else the user, by their keyed hash on an
 * anonymous poll and by their id otherwise. `null` when there is neither.
 */
function voterOf(poll: Poll, userId: ID | null, guestKeyHash?: string): IPollVoter | null {
	if (guestKeyHash !== undefined) {
		return guestVoterOf(guestKeyHash);
	}
	if (!userId) {
		return null;
	}
	if (poll.anonymous) {
		const hashes = anonymousVoterHashes(poll.tenantId, poll.id, userId);
		return { stored: { voterUserId: null, voterKeyHash: hashes[0] }, ballot: { voterKeyHash: In(hashes) } };
	}
	return { stored: { voterUserId: userId, voterKeyHash: null }, ballot: { voterUserId: userId } };
}

function guestVoterOf(guestKeyHash: string): IPollVoter {
	if (!GUEST_KEY_HASH.test(guestKeyHash)) {
		throw new BadRequestException('A guest is named by the 64 hexadecimal characters of a hash.');
	}
	return { stored: { voterUserId: null, voterKeyHash: guestKeyHash }, ballot: { voterKeyHash: guestKeyHash } };
}

/**
 * Replaces a voter's ballot: takes the poll's row lock while it is still open, takes back each earlier choice and casts
 * each new one with its option's count, and moves the number of voters by one at most.
 */
async function replaceBallot(manager: EntityManager, poll: Poll, voter: IPollVoter, optionIds: ID[]): Promise<void> {
	await lockOpenPoll(manager, poll);
	const previous = await manager
		.getRepository(PollVote)
		.find({ where: { ...voter.ballot, tenantId: poll.tenantId, pollId: poll.id } });
	const hadBallot = previous.length > 0;
	if (hadBallot && !poll.allowChange) {
		throw new ConflictException('This poll does not let a vote be changed.');
	}
	for (const choice of previous) {
		await withdrawChoice(manager, choice);
	}
	for (const [choiceIndex, optionId] of optionIds.entries()) {
		await castChoice(manager, poll, voter, optionId, choiceIndex);
	}
	const delta = voterCountDelta(hadBallot, optionIds.length > 0);
	if (delta !== 0) {
		await moveVoterCount(manager, poll.id, delta);
	}
}

/**
 * Takes the row lock of an open poll for the rest of the transaction (one writer at a time on SQLite): a close, a
 * withdrawal, or another ballot on the poll, waits for it. A poll closed, withdrawn or past its closing time by the
 * time the lock is held is refused, whatever the checks before the transaction found.
 */
async function lockOpenPoll(manager: EntityManager, poll: Poll): Promise<void> {
	const totalVotes = manager.connection.driver.escape('totalVotes');
	const { affected } = await manager
		.createQueryBuilder()
		.update(Poll)
		.set({ totalVotes: () => totalVotes })
		.where({ id: poll.id, tenantId: poll.tenantId, status: PollStatusEnum.OPEN, deletedAt: IsNull() })
		.callListeners(false)
		.execute();
	if (!affected) {
		throw new ConflictException(POLL_CLOSED);
	}
	const locked = await manager.getRepository(Poll).findOne({ where: { id: poll.id, tenantId: poll.tenantId } });
	if (!locked) {
		throw new ConflictException(POLL_CLOSED);
	}
	if (!isPollOpen(locked, new Date())) {
		throw new ConflictException(POLL_CLOSED);
	}
}

/** Takes back one earlier choice, and its option's count when this transaction is the one that removed it. */
async function withdrawChoice(manager: EntityManager, choice: PollVote): Promise<void> {
	const { affected } = await manager
		.createQueryBuilder()
		.delete()
		.from(PollVote)
		.where({ id: choice.id })
		.callListeners(false)
		.execute();
	if (affected) {
		await moveOptionVotes(manager, choice.optionId, -1);
	}
}

async function castChoice(
	manager: EntityManager,
	poll: Poll,
	voter: IPollVoter,
	optionId: ID,
	choiceIndex: number
): Promise<void> {
	await manager
		.createQueryBuilder()
		.insert()
		.into(PollVote)
		.values({
			tenantId: poll.tenantId,
			organizationId: poll.organizationId,
			pollId: poll.id,
			optionId,
			choiceIndex,
			...voter.stored
		})
		.callListeners(false)
		.execute();
	await moveOptionVotes(manager, optionId, 1);
}

async function moveOptionVotes(manager: EntityManager, optionId: ID, delta: number): Promise<void> {
	const votes = manager.connection.driver.escape('votes');
	await manager
		.createQueryBuilder()
		.update(PollOption)
		.set({ votes: () => `${votes} + :delta` })
		.setParameter('delta', delta)
		.where({ id: optionId })
		.callListeners(false)
		.execute();
}

async function moveVoterCount(manager: EntityManager, pollId: ID, delta: number): Promise<void> {
	const totalVotes = manager.connection.driver.escape('totalVotes');
	await manager
		.createQueryBuilder()
		.update(Poll)
		.set({ totalVotes: () => `${totalVotes} + :delta` })
		.setParameter('delta', delta)
		.where({ id: pollId })
		.callListeners(false)
		.execute();
}

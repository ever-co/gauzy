import { BaseEntityEnum, IBasePerEntityType, IBasePerTenantAndOrganizationEntityModel, ID } from './base-entity.model';

/** Whether a poll still takes votes. A poll past its closing time reads as closed before anything rewrites its row. */
export enum PollStatusEnum {
	OPEN = 'OPEN',
	CLOSED = 'CLOSED'
}

/**
 * A question with options on a record: a discussion, a reply, a broadcast, a chat message, a meeting or a slide session.
 * The record type is its host, and a host type carries polls only when a host access policy is registered for it.
 */
export interface IPoll extends IBasePerEntityType {
	question: string;
	/** Whether a voter may choose several options. */
	multiple: boolean;
	/** On a multiple-answer poll, the most options one voter may choose; null for as many as there are. */
	maxChoices?: number | null;
	/** Whether nobody, the poll's author included, can see who voted. */
	anonymous: boolean;
	/** Whether a voter may change or withdraw their vote while the poll is open. */
	allowChange: boolean;
	/** Whether the counts stay hidden until the poll closes. */
	resultsAfterClose: boolean;
	closesAt?: Date | null;
	status: PollStatusEnum;
	/** How many people voted: each voter once, whatever the number of options they chose. */
	totalVotes: number;
	options?: IPollOption[];
}

/** One answer a poll offers. */
export interface IPollOption extends IBasePerTenantAndOrganizationEntityModel {
	pollId: ID;
	label: string;
	position: number;
	votes: number;
	poll?: IPoll;
}

/**
 * One option a voter chose. A voter is a user, or a key hash: the keyed hash of the user on an anonymous poll, or the
 * hash a host gives for a guest without an account.
 */
export interface IPollVote extends IBasePerTenantAndOrganizationEntityModel {
	pollId: ID;
	optionId: ID;
	/** Which of the voter's choices this is, from 0: a single-answer ballot only has 0. */
	choiceIndex: number;
	voterUserId?: ID | null;
	voterKeyHash?: string | null;
}

/** A new poll on a host record. */
export interface IPollCreateInput {
	entity: BaseEntityEnum;
	entityId: ID;
	question: string;
	/** The options' labels, in the order they are shown. */
	options: string[];
	multiple?: boolean;
	maxChoices?: number | null;
	anonymous?: boolean;
	allowChange?: boolean;
	resultsAfterClose?: boolean;
	closesAt?: Date | null;
}

/** A ballot: the options chosen. No option withdraws the vote. */
export interface IPollVoteInput {
	optionIds: ID[];
}

/** The polls of one host record. */
export interface IPollHostFindInput {
	entity: BaseEntityEnum;
	entityId: ID;
}

/** One option's result, as the reader may see it. */
export interface IPollOptionView {
	id: ID;
	label: string;
	position: number;
	/** Null while the counts are hidden until the poll closes. */
	votes: number | null;
	/** Share of the voters who chose it, from 0 to 100 with one decimal; null while the counts are hidden. */
	percentage: number | null;
	/** Who chose it, on a poll that is not anonymous, when the reader asked for one poll. */
	voterUserIds?: ID[];
}

/** A poll with its results, as the reader may see them. */
export interface IPollView {
	id: ID;
	entity: BaseEntityEnum;
	entityId: ID;
	organizationId?: ID | null;
	question: string;
	multiple: boolean;
	maxChoices: number | null;
	anonymous: boolean;
	allowChange: boolean;
	resultsAfterClose: boolean;
	closesAt: Date | null;
	status: PollStatusEnum;
	/** Null while the counts are hidden until the poll closes. */
	totalVotes: number | null;
	createdByUserId?: ID | null;
	createdAt?: Date;
	options: IPollOptionView[];
	/** The options the reader chose, on every poll, anonymous ones included. */
	myOptionIds: ID[];
}

/**
 * The platform's poll module, for a package that hosts polls on its own records. It applies the host access policy of
 * the record type to every call, as the `/api/polls` routes do.
 */
export interface ICorePolls {
	create(input: IPollCreateInput): Promise<IPollView>;
	findOne(id: ID): Promise<IPollView>;
	findByHost(input: IPollHostFindInput): Promise<IPollView[]>;
	/**
	 * Records the caller's ballot, replacing the one they cast before. A host that lets guests vote states the guest's
	 * key hash; the caller's user votes otherwise.
	 */
	vote(id: ID, input: IPollVoteInput, guestKeyHash?: string): Promise<IPollView>;
	close(id: ID): Promise<IPollView>;
}

/** Injection token of {@link ICorePolls}, provided by the platform's poll module. */
export const CORE_POLLS = 'CORE_POLLS';

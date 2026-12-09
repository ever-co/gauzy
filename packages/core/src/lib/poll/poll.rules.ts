import { ID, IPoll, IPollOption, IPollOptionView, IPollView, PollStatusEnum } from '@gauzy/contracts';

/** A poll offers at least this many options. */
export const MIN_POLL_OPTIONS = 2;
/** A poll offers at most this many options. */
export const MAX_POLL_OPTIONS = 20;

/** The answer rules and options of a new poll, as {@link pollCreationProblemOf} reads them. */
export interface IPollCreationRules {
	question: string;
	options: string[];
	multiple?: boolean;
	maxChoices?: number | null;
	closesAt?: Date | null;
}

/** What a reader sees of a poll: the poll, its options, and the options they chose. */
export interface IPollViewSource {
	poll: IPoll;
	options: IPollOption[];
	myOptionIds: ID[];
	/** Who chose each option, by option id, when the reader asked for one poll that shows who voted. */
	votersByOption?: ReadonlyMap<ID, ID[]>;
	now: Date;
}

/** Whether the poll takes votes at `now`: open, and its closing time, if any, still ahead. */
export function isPollOpen(poll: Pick<IPoll, 'status' | 'closesAt'>, now: Date): boolean {
	if (poll.status !== PollStatusEnum.OPEN) {
		return false;
	}
	if (!poll.closesAt) {
		return true;
	}
	return new Date(poll.closesAt).getTime() > now.getTime();
}

/** The status a reader sees: a poll past its closing time is closed, whatever its row still says. */
export function pollStatusAt(poll: Pick<IPoll, 'status' | 'closesAt'>, now: Date): PollStatusEnum {
	if (isPollOpen(poll, now)) {
		return PollStatusEnum.OPEN;
	}
	return PollStatusEnum.CLOSED;
}

/**
 * Why a new poll cannot be stored, or null when it can: a question, 2 to 20 distinct options, a maximum only on a
 * poll of several answers and within its options, and a closing time ahead.
 */
export function pollCreationProblemOf(input: IPollCreationRules, now: Date): string | null {
	if (input.question.trim() === '') {
		return 'A poll needs a question.';
	}
	const optionsProblem = optionsProblemOf(input.options);
	if (optionsProblem) {
		return optionsProblem;
	}
	const maximumProblem = maxChoicesProblemOf(input.multiple ?? false, input.maxChoices, input.options.length);
	if (maximumProblem) {
		return maximumProblem;
	}
	return closingTimeProblemOf(input.closesAt, now);
}

/** A closing time that is not a real instant (an invalid date from a caller of `CORE_POLLS`) is refused too. */
function closingTimeProblemOf(closesAt: Date | null | undefined, now: Date): string | null {
	if (!closesAt) {
		return null;
	}
	const closingTime = new Date(closesAt).getTime();
	if (!Number.isFinite(closingTime)) {
		return 'The closing time is not a valid date.';
	}
	if (closingTime <= now.getTime()) {
		return 'The closing time must be in the future.';
	}
	return null;
}

function optionsProblemOf(options: string[]): string | null {
	if (options.length < MIN_POLL_OPTIONS) {
		return `A poll offers at least ${MIN_POLL_OPTIONS} options.`;
	}
	if (options.length > MAX_POLL_OPTIONS) {
		return `A poll offers at most ${MAX_POLL_OPTIONS} options.`;
	}
	const labels = options.map((label) => label.trim());
	if (labels.includes('')) {
		return 'Every option needs a label.';
	}
	const distinct = new Set(labels.map((label) => label.toLocaleLowerCase()));
	if (distinct.size !== labels.length) {
		return 'Every option needs a label of its own.';
	}
	return null;
}

function maxChoicesProblemOf(
	multiple: boolean,
	maxChoices: number | null | undefined,
	optionCount: number
): string | null {
	const statesMaximum = maxChoices !== undefined && maxChoices !== null;
	if (!statesMaximum) {
		return null;
	}
	if (!multiple) {
		return 'Only a poll of several answers takes a maximum.';
	}
	if (!Number.isInteger(maxChoices)) {
		return 'The maximum is a whole number of answers.';
	}
	const belowOne = maxChoices < 1;
	const aboveOptions = maxChoices > optionCount;
	if (belowOne || aboveOptions) {
		return `The maximum is between 1 and ${optionCount}.`;
	}
	return null;
}

/** How many options one voter may choose. */
export function choiceLimitOf(poll: Pick<IPoll, 'multiple' | 'maxChoices'>, optionCount: number): number {
	if (!poll.multiple) {
		return 1;
	}
	if (poll.maxChoices) {
		return poll.maxChoices;
	}
	return optionCount;
}

/**
 * Why a ballot cannot be cast, or null when it can: each option once, every option one of the poll's, and no more
 * options than the poll takes. A ballot without options withdraws the vote.
 */
export function ballotProblemOf(
	poll: Pick<IPoll, 'multiple' | 'maxChoices'>,
	optionIds: ID[],
	pollOptionIds: ID[]
): string | null {
	if (new Set(optionIds).size !== optionIds.length) {
		return 'Every option is chosen once.';
	}
	const known = new Set(pollOptionIds);
	if (optionIds.some((optionId) => !known.has(optionId))) {
		return 'Every option must be one of this poll.';
	}
	const limit = choiceLimitOf(poll, pollOptionIds.length);
	if (optionIds.length <= limit) {
		return null;
	}
	if (limit === 1) {
		return 'This poll takes one answer.';
	}
	return `This poll takes at most ${limit} answers.`;
}

/**
 * By how much a ballot change moves the number of voters: one more for a first vote, one less for a withdrawn one,
 * none for a changed one.
 */
export function voterCountDelta(hadBallot: boolean, hasBallot: boolean): number {
	if (hasBallot === hadBallot) {
		return 0;
	}
	if (hasBallot) {
		return 1;
	}
	return -1;
}

/** The share of the voters who chose an option, from 0 to 100 with one decimal. */
export function percentageOf(votes: number, voters: number): number {
	if (voters <= 0) {
		return 0;
	}
	return Math.round((votes / voters) * 1000) / 10;
}

/** Whether a reader sees no count yet: the poll keeps its results until it closes, and it is open. */
function countsHidden(poll: IPoll, status: PollStatusEnum): boolean {
	const keepsResults = poll.resultsAfterClose === true;
	return keepsResults && status === PollStatusEnum.OPEN;
}

/**
 * A poll as its reader sees it: counts and percentages unless the poll keeps them until it closes, who chose each option
 * only on a poll that shows who voted and only when they were read, and always the options the reader chose.
 */
export function pollViewOf(source: IPollViewSource): IPollView {
	const { poll, now } = source;
	const status = pollStatusAt(poll, now);
	const hidden = countsHidden(poll, status);
	const showsVoters = !poll.anonymous && !hidden;
	const options = [...source.options]
		.sort((left, right) => left.position - right.position)
		.map((option) => optionViewOf(option, poll.totalVotes, hidden, voterListOf(source, option, showsVoters)));
	return {
		id: poll.id,
		entity: poll.entity,
		entityId: poll.entityId,
		organizationId: poll.organizationId ?? null,
		question: poll.question,
		multiple: poll.multiple,
		maxChoices: poll.maxChoices ?? null,
		anonymous: poll.anonymous,
		allowChange: poll.allowChange,
		resultsAfterClose: poll.resultsAfterClose,
		closesAt: poll.closesAt ?? null,
		status,
		totalVotes: visibleCount(poll.totalVotes, hidden),
		createdByUserId: poll.createdByUserId ?? null,
		createdAt: poll.createdAt,
		options,
		myOptionIds: [...source.myOptionIds]
	};
}

function voterListOf(source: IPollViewSource, option: IPollOption, showsVoters: boolean): ID[] | undefined {
	if (!showsVoters || !source.votersByOption) {
		return undefined;
	}
	return source.votersByOption.get(option.id) ?? [];
}

function visibleCount(count: number, hidden: boolean): number | null {
	if (hidden) {
		return null;
	}
	return count;
}

function optionViewOf(option: IPollOption, voters: number, hidden: boolean, voterUserIds?: ID[]): IPollOptionView {
	const view: IPollOptionView = {
		id: option.id,
		label: option.label,
		position: option.position,
		votes: visibleCount(option.votes, hidden),
		percentage: null
	};
	if (!hidden) {
		view.percentage = percentageOf(option.votes, voters);
	}
	if (voterUserIds) {
		view.voterUserIds = voterUserIds;
	}
	return view;
}

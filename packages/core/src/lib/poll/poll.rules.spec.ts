import { BaseEntityEnum, IPoll, IPollOption, PollStatusEnum } from '@gauzy/contracts';
import {
	ballotProblemOf,
	choiceLimitOf,
	isPollOpen,
	percentageOf,
	pollCreationProblemOf,
	pollStatusAt,
	pollViewOf,
	voterCountDelta
} from './poll.rules';

const NOW = new Date('2026-11-27T16:00:00Z');
const FRIDAY_FIVE_PM = new Date('2026-11-27T17:00:00Z');
const MARIE = 'user-marie';
const PAUL = 'user-paul';

function pollOf(changes: Partial<IPoll> = {}): IPoll {
	return {
		id: 'poll-offsite',
		entity: BaseEntityEnum.Comment,
		entityId: 'comment-1',
		question: 'Offsite date?',
		multiple: false,
		maxChoices: null,
		anonymous: false,
		allowChange: true,
		resultsAfterClose: false,
		closesAt: null,
		status: PollStatusEnum.OPEN,
		totalVotes: 4,
		...changes
	};
}

const OPTIONS: IPollOption[] = [
	{ id: 'monday', pollId: 'poll-offsite', label: 'Monday', position: 1, votes: 1 },
	{ id: 'friday', pollId: 'poll-offsite', label: 'Friday', position: 0, votes: 3 }
];

describe('poll rules', () => {
	describe('isPollOpen and pollStatusAt', () => {
		it('keeps a poll open until its closing time, and closed once closed', () => {
			expect(isPollOpen(pollOf(), NOW)).toBe(true);
			expect(isPollOpen(pollOf({ closesAt: FRIDAY_FIVE_PM }), NOW)).toBe(true);
			expect(isPollOpen(pollOf({ closesAt: FRIDAY_FIVE_PM }), FRIDAY_FIVE_PM)).toBe(false);
			expect(isPollOpen(pollOf({ status: PollStatusEnum.CLOSED }), NOW)).toBe(false);
		});

		it('reads a poll past its closing time as closed', () => {
			expect(pollStatusAt(pollOf({ closesAt: NOW }), FRIDAY_FIVE_PM)).toBe(PollStatusEnum.CLOSED);
		});
	});

	describe('pollCreationProblemOf', () => {
		const valid = { question: 'Offsite date?', options: ['Friday', 'Monday'] };

		it('accepts a question with two distinct options', () => {
			expect(pollCreationProblemOf(valid, NOW)).toBeNull();
		});

		it('refuses a blank question, one option, 21 options, a blank label and a repeated label', () => {
			const tooMany = Array.from({ length: 21 }, (_, index) => `Day ${index}`);
			expect(pollCreationProblemOf({ ...valid, question: '  ' }, NOW)).toBe('A poll needs a question.');
			expect(pollCreationProblemOf({ ...valid, options: ['Friday'] }, NOW)).toBe(
				'A poll offers at least 2 options.'
			);
			expect(pollCreationProblemOf({ ...valid, options: tooMany }, NOW)).toBe(
				'A poll offers at most 20 options.'
			);
			expect(pollCreationProblemOf({ ...valid, options: ['Friday', ' '] }, NOW)).toBe(
				'Every option needs a label.'
			);
			expect(pollCreationProblemOf({ ...valid, options: ['Friday', 'friday '] }, NOW)).toBe(
				'Every option needs a label of its own.'
			);
		});

		it('takes a maximum only on a poll of several answers, within its options', () => {
			expect(pollCreationProblemOf({ ...valid, maxChoices: 1 }, NOW)).toBe(
				'Only a poll of several answers takes a maximum.'
			);
			expect(pollCreationProblemOf({ ...valid, multiple: true, maxChoices: 3 }, NOW)).toBe(
				'The maximum is between 1 and 2.'
			);
			expect(pollCreationProblemOf({ ...valid, multiple: true, maxChoices: 2 }, NOW)).toBeNull();
		});

		it('refuses a closing time that has passed', () => {
			expect(pollCreationProblemOf({ ...valid, closesAt: NOW }, NOW)).toBe(
				'The closing time must be in the future.'
			);
			expect(pollCreationProblemOf({ ...valid, closesAt: FRIDAY_FIVE_PM }, NOW)).toBeNull();
		});

		it('refuses a closing time that is not a valid date, as a caller of the poll module may send', () => {
			expect(pollCreationProblemOf({ ...valid, closesAt: new Date('next Friday') }, NOW)).toBe(
				'The closing time is not a valid date.'
			);
		});

		it('refuses a maximum that is not a whole number of answers', () => {
			expect(pollCreationProblemOf({ ...valid, multiple: true, maxChoices: 1.5 }, NOW)).toBe(
				'The maximum is a whole number of answers.'
			);
		});
	});

	describe('ballotProblemOf', () => {
		const optionIds = ['friday', 'monday', 'tuesday'];

		it('takes one answer on a single-answer poll, and none to withdraw', () => {
			expect(ballotProblemOf(pollOf(), ['friday'], optionIds)).toBeNull();
			expect(ballotProblemOf(pollOf(), [], optionIds)).toBeNull();
			expect(ballotProblemOf(pollOf(), ['friday', 'monday'], optionIds)).toBe('This poll takes one answer.');
		});

		it('takes up to the maximum on a poll of several answers', () => {
			const poll = pollOf({ multiple: true, maxChoices: 2 });
			expect(ballotProblemOf(poll, ['friday', 'monday'], optionIds)).toBeNull();
			expect(ballotProblemOf(poll, optionIds, optionIds)).toBe('This poll takes at most 2 answers.');
			expect(choiceLimitOf(pollOf({ multiple: true }), 3)).toBe(3);
		});

		it('refuses an option twice and an option of another poll', () => {
			const poll = pollOf({ multiple: true });
			expect(ballotProblemOf(poll, ['friday', 'friday'], optionIds)).toBe('Every option is chosen once.');
			expect(ballotProblemOf(poll, ['sunday'], optionIds)).toBe('Every option must be one of this poll.');
		});
	});

	it('counts a voter once: one more on a first vote, one less on a withdrawal, none on a change', () => {
		expect(voterCountDelta(false, true)).toBe(1);
		expect(voterCountDelta(true, false)).toBe(-1);
		expect(voterCountDelta(true, true)).toBe(0);
		expect(voterCountDelta(false, false)).toBe(0);
	});

	it('gives each option its share of the voters, with one decimal', () => {
		expect(percentageOf(1, 3)).toBe(33.3);
		expect(percentageOf(2, 3)).toBe(66.7);
		expect(percentageOf(0, 0)).toBe(0);
	});

	describe('pollViewOf', () => {
		const votersByOption = new Map([
			['friday', [MARIE, PAUL]],
			['monday', [PAUL]]
		]);

		it('shows counts, percentages and voters in option order on a poll that shows who voted', () => {
			const view = pollViewOf({
				poll: pollOf(),
				options: OPTIONS,
				myOptionIds: ['friday'],
				votersByOption,
				now: NOW
			});

			expect(view.status).toBe(PollStatusEnum.OPEN);
			expect(view.totalVotes).toBe(4);
			expect(view.myOptionIds).toEqual(['friday']);
			expect(view.options).toEqual([
				{ id: 'friday', label: 'Friday', position: 0, votes: 3, percentage: 75, voterUserIds: [MARIE, PAUL] },
				{ id: 'monday', label: 'Monday', position: 1, votes: 1, percentage: 25, voterUserIds: [PAUL] }
			]);
		});

		it('never shows who voted on an anonymous poll, even when the voters were read', () => {
			const poll = pollOf({ anonymous: true });
			const view = pollViewOf({ poll, options: OPTIONS, myOptionIds: ['monday'], votersByOption, now: NOW });

			expect(view.options.every((option) => option.voterUserIds === undefined)).toBe(true);
			expect(view.options[0]).toMatchObject({ votes: 3, percentage: 75 });
			expect(view.myOptionIds).toEqual(['monday']);
		});

		it('hides every count until a poll that keeps its results closes, but not the reader’s own choice', () => {
			const poll = pollOf({ resultsAfterClose: true, closesAt: FRIDAY_FIVE_PM });

			const open = pollViewOf({ poll, options: OPTIONS, myOptionIds: ['friday'], votersByOption, now: NOW });
			expect(open.totalVotes).toBeNull();
			expect(open.options[0]).toEqual({
				id: 'friday',
				label: 'Friday',
				position: 0,
				votes: null,
				percentage: null
			});
			expect(open.myOptionIds).toEqual(['friday']);

			const closed = pollViewOf({ poll, options: OPTIONS, myOptionIds: [], now: FRIDAY_FIVE_PM });
			expect(closed.status).toBe(PollStatusEnum.CLOSED);
			expect(closed.totalVotes).toBe(4);
			expect(closed.options[0]).toMatchObject({ votes: 3, percentage: 75 });
		});
	});
});

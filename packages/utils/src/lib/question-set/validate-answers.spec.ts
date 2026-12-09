import {
	IQuestionSetAnswers,
	IQuestionSetAnswersVerdict,
	IQuestionSetDefinition,
	IQuestionSetQuestion,
	QuestionSetFaultCode
} from '@gauzy/contracts';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Context, createContext, runInContext } from 'node:vm';
import * as ts from 'typescript';
import { FormulaErrorCode } from '../formula';
import {
	QUESTION_LONG_TEXT_MAX_LENGTH,
	QUESTION_MAX_LIST_ITEMS,
	QUESTION_SET_MAX_OPTIONS,
	QUESTION_SET_MAX_QUESTIONS
} from './question-set.constants';
import { IValidateAnswersOptions, validateAnswers } from './validate-answers';

/**
 * @param overrides What the question changes from an optional short text question `note`.
 * @returns The question.
 */
function question(overrides: Record<string, unknown> = {}): IQuestionSetQuestion {
	return { key: 'note', type: 'SHORT_TEXT', labels: { en: 'Note' }, ...overrides } as IQuestionSetQuestion;
}

/**
 * @param questions The questions of one section.
 * @param version The version.
 * @returns The definition.
 */
function setOf(questions: IQuestionSetQuestion[], version = 1): IQuestionSetDefinition {
	return { version, sections: [{ key: 'main', questions }] };
}

/**
 * @param values Answers by question key.
 * @param questionSetVersion The version answered.
 * @returns The answers.
 */
function answersOf(values: Record<string, unknown>, questionSetVersion = 1): IQuestionSetAnswers {
	return { questionSetVersion, values } as IQuestionSetAnswers;
}

/**
 * @param verdict A verdict.
 * @returns The code and path of each fault, in order.
 */
function faultsOf(verdict: IQuestionSetAnswersVerdict): Array<[QuestionSetFaultCode, string]> {
	return verdict.faults.map((fault) => [fault.code, fault.path]);
}

/**
 * @param length How many options.
 * @returns Options `o0` to `o<length - 1>`.
 */
function optionsOf(length: number): Array<{ key: string; labels: { en: string } }> {
	return Array.from({ length }, (_, index) => ({ key: `o${index}`, labels: { en: `Option ${index}` } }));
}

/** The exit questionnaire Acme sends Marie, version 2. */
const EXIT_QUESTIONNAIRE: IQuestionSetDefinition = {
	version: 2,
	sections: [
		{
			key: 'departure',
			questions: [
				{
					key: 'reason',
					type: 'SINGLE_CHOICE',
					labels: { en: 'Main reason for leaving' },
					required: true,
					options: [
						{ key: 'pay', labels: { en: 'Pay' } },
						{ key: 'growth', labels: { en: 'Growth' } },
						{ key: 'other', labels: { en: 'Other' } }
					]
				},
				{
					key: 'reason_detail',
					type: 'LONG_TEXT',
					labels: { en: 'Tell us more' },
					required: true,
					bounds: { minLength: 10 },
					visibleWhen: 'reason = "other"'
				},
				{
					key: 'detail_follow_up',
					type: 'YES_NO',
					labels: { en: 'May we follow up on this?' },
					required: true,
					visibleWhen: 'not is_blank(reason_detail)'
				},
				{
					key: 'last_day',
					type: 'DATE',
					labels: { en: 'Last day' },
					required: true,
					bounds: { min: '2026-01-01', max: '2026-12-31' }
				},
				{
					key: 'satisfaction',
					type: 'RATING',
					labels: { en: 'Overall satisfaction' },
					required: true,
					ratingScale: { min: 1, max: 5 }
				}
			]
		},
		{
			key: 'follow_up',
			visibleWhen: 'satisfaction >= 4',
			questions: [
				{ key: 'rehire', type: 'YES_NO', labels: { en: 'Would you come back?' }, required: true },
				{
					key: 'topics',
					type: 'MULTIPLE_CHOICE',
					labels: { en: 'Topics to discuss' },
					options: [
						{ key: 'team', labels: { en: 'Team' } },
						{ key: 'tools', labels: { en: 'Tools' } },
						{ key: 'pay', labels: { en: 'Pay' } }
					],
					bounds: { minItems: 1, maxItems: 2 },
					visibleWhen: 'rehire'
				},
				{
					key: 'exit_meeting',
					type: 'DATE_TIME',
					labels: { en: 'Exit meeting' },
					bounds: { min: '2026-03-02T09:00:00+01:00' }
				},
				{
					key: 'handover_due',
					type: 'YES_NO',
					labels: { en: 'Is a handover still due?' },
					visibleWhen: 'last_day > today()'
				}
			]
		}
	]
};

/** Marie's answers, all valid. */
const MARIE: IQuestionSetAnswers = answersOf(
	{
		reason: 'growth',
		last_day: '2026-03-31',
		satisfaction: 4,
		rehire: true,
		topics: ['team', 'tools'],
		exit_meeting: '2026-03-02T08:00:00Z',
		handover_due: false
	},
	2
);

describe('validateAnswers', () => {
	it('accepts valid answers and says which questions were asked', () => {
		expect(validateAnswers(EXIT_QUESTIONNAIRE, MARIE, { today: '2026-03-01' })).toEqual({
			valid: true,
			faults: [],
			visibleQuestionKeys: [
				'reason',
				'last_day',
				'satisfaction',
				'rehire',
				'topics',
				'exit_meeting',
				'handover_due'
			],
			hiddenQuestionKeys: ['reason_detail', 'detail_follow_up']
		});
	});

	describe('a hidden required question', () => {
		it('is not required', () => {
			const verdict = validateAnswers(
				EXIT_QUESTIONNAIRE,
				answersOf({ reason: 'pay', last_day: '2026-03-31', satisfaction: 2 }, 2)
			);

			expect(verdict.valid).toBe(true);
			expect(verdict.hiddenQuestionKeys).toEqual([
				'reason_detail',
				'detail_follow_up',
				'rehire',
				'topics',
				'exit_meeting',
				'handover_due'
			]);
		});

		it('becomes required once its condition holds', () => {
			const verdict = validateAnswers(
				EXIT_QUESTIONNAIRE,
				answersOf({ reason: 'other', last_day: '2026-03-31', satisfaction: 2 }, 2)
			);

			expect(verdict.faults).toEqual([
				{
					code: 'REQUIRED',
					message: 'The question "reason_detail" needs an answer.',
					path: 'values.reason_detail',
					questionKey: 'reason_detail'
				}
			]);
		});

		it('is hidden with its section, whatever its own condition', () => {
			const verdict = validateAnswers(
				EXIT_QUESTIONNAIRE,
				answersOf({ reason: 'pay', last_day: '2026-03-31', satisfaction: 3 }, 2)
			);

			expect(verdict.valid).toBe(true);
			expect(verdict.visibleQuestionKeys).not.toContain('rehire');
		});

		it('keeps its answer without validating it, and later conditions read it as unanswered', () => {
			const verdict = validateAnswers(
				EXIT_QUESTIONNAIRE,
				answersOf({ reason: 'pay', reason_detail: 'short', last_day: '2026-03-31', satisfaction: 1 }, 2)
			);

			expect(verdict.valid).toBe(true);
			expect(verdict.hiddenQuestionKeys).toEqual(expect.arrayContaining(['reason_detail', 'detail_follow_up']));
		});

		it('still holds a value of the format, within the sizes every answer keeps', () => {
			const kept = (reasonDetail: unknown) =>
				faultsOf(
					validateAnswers(
						EXIT_QUESTIONNAIRE,
						answersOf(
							{ reason: 'pay', reason_detail: reasonDetail, last_day: '2026-03-31', satisfaction: 1 },
							2
						)
					)
				);

			expect(kept(42)).toEqual([]);
			expect(kept(['a', 'b'])).toEqual([]);
			expect(kept({ text: 'nested' })).toEqual([['INVALID_ANSWER', 'values.reason_detail']]);
			expect(kept(Number.NaN)).toEqual([['INVALID_ANSWER', 'values.reason_detail']]);
			expect(kept([1, 2])).toEqual([['INVALID_ANSWER', 'values.reason_detail']]);
			expect(kept('x'.repeat(QUESTION_LONG_TEXT_MAX_LENGTH + 1))).toEqual([
				['ANSWER_TOO_LONG', 'values.reason_detail']
			]);
			expect(kept(Array.from({ length: QUESTION_MAX_LIST_ITEMS + 1 }, () => 'a'))).toEqual([
				['TOO_MANY_ITEMS', 'values.reason_detail']
			]);
		});
	});

	describe('answers to an earlier version', () => {
		const versionOne = setOf(
			[question({ key: 'reason', labels: { en: 'Why are you leaving?' }, required: true })],
			1
		);
		const versionTwo = setOf(
			[
				question({
					key: 'reason',
					type: 'SINGLE_CHOICE',
					required: true,
					options: [{ key: 'pay', labels: { en: 'Pay' } }]
				}),
				question({ key: 'notice_weeks', type: 'WHOLE_NUMBER', required: true })
			],
			2
		);
		const versions = [versionOne, versionTwo];
		const answeredBeforeVersionTwo = answersOf({ reason: 'Moving abroad' }, 1);

		/**
		 * @param answers Answers.
		 * @returns The version they answer, as the owning feature finds it among the versions it keeps.
		 */
		function versionAnswered(answers: IQuestionSetAnswers): IQuestionSetDefinition {
			const found = versions.find((version) => version.version === answers.questionSetVersion);

			if (found === undefined) {
				throw new Error(`No version ${answers.questionSetVersion}.`);
			}

			return found;
		}

		it('validate against that version, after a newer one is published', () => {
			expect(validateAnswers(versionAnswered(answeredBeforeVersionTwo), answeredBeforeVersionTwo)).toMatchObject({
				valid: true,
				visibleQuestionKeys: ['reason']
			});
		});

		it('are refused against another version, which they never answered', () => {
			expect(validateAnswers(versionTwo, answeredBeforeVersionTwo).faults).toEqual([
				{
					code: 'VERSION_MISMATCH',
					message:
						'These answers are to version 1 of the question set, not version 2: answers are validated against the version they answer.',
					path: 'questionSetVersion'
				}
			]);
			expect(faultsOf(validateAnswers(versionOne, answersOf({ reason: 'pay', notice_weeks: 4 }, 2)))).toEqual([
				['VERSION_MISMATCH', 'questionSetVersion']
			]);
		});

		it('keep the rules of their own version: the newer version would refuse the same values', () => {
			expect(faultsOf(validateAnswers(versionTwo, answersOf({ reason: 'Moving abroad' }, 2)))).toEqual([
				['UNKNOWN_OPTION', 'values.reason'],
				['REQUIRED', 'values.notice_weeks']
			]);
		});
	});

	it('returns the definition faults when the definition does not pass its checks', () => {
		const broken = setOf([question({ key: 'and' })]);

		expect(validateAnswers(broken, answersOf({}))).toEqual({
			valid: false,
			faults: [expect.objectContaining({ code: 'INVALID_KEY', path: 'sections.0.questions.0.key' })],
			visibleQuestionKeys: [],
			hiddenQuestionKeys: []
		});
	});

	it('refuses what is not answers, without throwing', () => {
		const set = setOf([question()]);
		const refusal = (answers: unknown) => faultsOf(validateAnswers(set, answers));

		expect(refusal(null)).toEqual([['INVALID_ANSWERS', '']]);
		expect(refusal([])).toEqual([['INVALID_ANSWERS', '']]);
		expect(refusal({ values: {} })).toEqual([['INVALID_ANSWERS', 'questionSetVersion']]);
		expect(refusal({ questionSetVersion: '1', values: {} })).toEqual([['INVALID_ANSWERS', 'questionSetVersion']]);
		expect(refusal({ questionSetVersion: 1, values: ['note'] })).toEqual([['INVALID_ANSWERS', 'values']]);

		const hostile = {
			questionSetVersion: 1,
			get values(): Record<string, unknown> {
				throw new Error('not readable');
			}
		};

		expect(validateAnswers(set, hostile).faults).toEqual([
			{ code: 'INVALID_ANSWERS', message: 'The answers could not be read.', path: '' }
		]);
	});

	it('refuses an answer to a key the version has no question for', () => {
		const verdict = validateAnswers(
			setOf([question()]),
			answersOf({ note: 'Fine', extra: 'x', ['k'.repeat(65)]: 'y' })
		);

		expect(verdict.faults).toEqual([
			{
				code: 'UNKNOWN_QUESTION',
				message: 'Version 1 of the question set has no question of this key.',
				path: 'values.extra'
			},
			{
				code: 'UNKNOWN_QUESTION',
				message: 'Version 1 of the question set has no question of this key.',
				path: 'values'
			}
		]);
		expect(faultsOf(validateAnswers(setOf([question()]), answersOf({ constructor: 'x' })))).toEqual([
			['UNKNOWN_QUESTION', 'values.constructor']
		]);
	});

	it('counts a false and a zero as answers, and white space or an empty list as none', () => {
		const set = setOf([
			question({ key: 'agrees', type: 'YES_NO', required: true }),
			question({ key: 'children', type: 'WHOLE_NUMBER', required: true }),
			question({ key: 'comment', required: true }),
			question({ key: 'documents', type: 'FILES', required: true })
		]);

		expect(
			faultsOf(validateAnswers(set, answersOf({ agrees: false, children: 0, comment: '  ', documents: [] })))
		).toEqual([
			['REQUIRED', 'values.comment'],
			['REQUIRED', 'values.documents']
		]);
	});

	it('counts white space as no answer only where the answer is a text, and an empty list only where it is a list', () => {
		const set = setOf([
			question({ key: 'agrees', type: 'YES_NO' }),
			question({ key: 'consents', type: 'YES_NO' }),
			question({ key: 'topics', type: 'MULTIPLE_CHOICE', options: optionsOf(2) }),
			question({ key: 'documents', type: 'FILES' }),
			question({ key: 'comment' }),
			question({ key: 'children', type: 'WHOLE_NUMBER' }),
			question({ key: 'reason', type: 'SINGLE_CHOICE', options: optionsOf(2) })
		]);
		const wrongKinds = {
			agrees: [],
			consents: '   ',
			topics: '',
			documents: ' ',
			comment: [],
			children: [],
			reason: []
		};
		const noAnswers = { agrees: null, topics: [], documents: [], comment: '  ', children: '', reason: '' };

		expect(faultsOf(validateAnswers(set, answersOf(wrongKinds)))).toEqual([
			['INVALID_ANSWER', 'values.agrees'],
			['INVALID_ANSWER', 'values.consents'],
			['INVALID_ANSWER', 'values.topics'],
			['INVALID_ANSWER', 'values.documents'],
			['INVALID_ANSWER', 'values.comment'],
			['INVALID_ANSWER', 'values.children'],
			['INVALID_ANSWER', 'values.reason']
		]);
		expect(faultsOf(validateAnswers(set, answersOf(noAnswers)))).toEqual([]);
	});

	it.each<[string, Record<string, unknown>, unknown, QuestionSetFaultCode | null]>([
		['SHORT_TEXT', {}, 'Acme', null],
		['SHORT_TEXT', {}, 'x'.repeat(256), 'ANSWER_TOO_LONG'],
		['SHORT_TEXT', { bounds: { minLength: 5 } }, 'Acme', 'ANSWER_TOO_SHORT'],
		['SHORT_TEXT', {}, 12, 'INVALID_ANSWER'],
		['SHORT_TEXT', {}, 'first\nsecond', 'INVALID_ANSWER'],
		['SHORT_TEXT', {}, 'first\r\nsecond', 'INVALID_ANSWER'],
		['SHORT_TEXT', {}, 'first\u2028second', 'INVALID_ANSWER'],
		['SHORT_TEXT', {}, 'Acme, Lyon\tFrance', null],
		['LONG_TEXT', {}, 'first\nsecond', null],
		['LONG_TEXT', {}, 'x'.repeat(QUESTION_LONG_TEXT_MAX_LENGTH), null],
		['LONG_TEXT', {}, 'x'.repeat(QUESTION_LONG_TEXT_MAX_LENGTH + 1), 'ANSWER_TOO_LONG'],
		['EMAIL', {}, 'marie@example.com', null],
		['EMAIL', {}, 'marie@example', 'INVALID_ANSWER'],
		['EMAIL', {}, `${'m'.repeat(250)}@example.com`, 'ANSWER_TOO_LONG'],
		['PHONE', {}, '+1 (555) 010-2030', null],
		['PHONE', {}, 'call me', 'INVALID_ANSWER'],
		['URL', {}, 'https://acme.example.com/jobs?id=7', null],
		['URL', {}, 'ftp://acme.example.com', 'INVALID_ANSWER'],
		['EMAIL', { bounds: { maxLength: 5 } }, 'a@b.c', null],
		['URL', { bounds: { maxLength: 8 } }, 'http://a', null],
		['WHOLE_NUMBER', {}, '12', null],
		['WHOLE_NUMBER', {}, 12.0, null],
		['WHOLE_NUMBER', {}, '12.5', 'INVALID_ANSWER'],
		['WHOLE_NUMBER', { bounds: { min: 18 } }, 17, 'ANSWER_OUT_OF_RANGE'],
		['WHOLE_NUMBER', {}, '1'.repeat(20), 'INVALID_ANSWER'],
		['WHOLE_NUMBER', {}, '1e3', 'INVALID_ANSWER'],
		['DECIMAL', { precision: 2 }, '10.25', null],
		['DECIMAL', { precision: 2 }, '10.255', 'INVALID_ANSWER'],
		['DECIMAL', {}, '0.123456789', null],
		['DECIMAL', {}, 0.0000001, null],
		['DECIMAL', {}, -0.000000001, null],
		['DECIMAL', {}, 1.5e-10, 'INVALID_ANSWER'],
		['DECIMAL', {}, '1e-7', 'INVALID_ANSWER'],
		['WHOLE_NUMBER', {}, 1e18, null],
		['WHOLE_NUMBER', {}, 1e21, 'INVALID_ANSWER'],
		['WHOLE_NUMBER', {}, -1e21, 'INVALID_ANSWER'],
		['WHOLE_NUMBER', {}, Number.MAX_VALUE, 'INVALID_ANSWER'],
		['WHOLE_NUMBER', {}, `${'0'.repeat(1_000_000)}5`, 'INVALID_ANSWER'],
		['WHOLE_NUMBER', {}, `${'0'.repeat(29)}5`, null],
		['WHOLE_NUMBER', {}, `${'0'.repeat(30)}5`, 'INVALID_ANSWER'],
		['WHOLE_NUMBER', {}, `${' '.repeat(29)}5`, null],
		['WHOLE_NUMBER', {}, `${' '.repeat(30)}5`, 'INVALID_ANSWER'],
		['DECIMAL', {}, `-${'9'.repeat(19)}.${'9'.repeat(9)}`, null],
		['DECIMAL', {}, `5.${'0'.repeat(29)}`, 'INVALID_ANSWER'],
		['RATING', { ratingScale: { min: 1, max: 5 } }, `${'0'.repeat(29)}5`, null],
		['RATING', { ratingScale: { min: 1, max: 5 } }, `${'0'.repeat(30)}5`, 'INVALID_ANSWER'],
		['DECIMAL', { bounds: { min: 0.0000001 } }, '0.00000009', 'ANSWER_OUT_OF_RANGE'],
		['DECIMAL', { bounds: { min: '0.1', max: '0.3' } }, 0.30000000000000004, 'INVALID_ANSWER'],
		['DECIMAL', { bounds: { max: '0.3' } }, '0.30', null],
		['RATING', { ratingScale: { min: 1, max: 5 } }, 5, null],
		['RATING', { ratingScale: { min: 1, max: 5 } }, 6, 'ANSWER_OUT_OF_RANGE'],
		['RATING', { ratingScale: { min: 1, max: 5 } }, 2.5, 'INVALID_ANSWER'],
		['DATE', {}, '2026-02-28', null],
		['DATE', {}, '2026-02-29', 'INVALID_ANSWER'],
		['DATE', { bounds: { max: '2026-12-31' } }, '2027-01-01', 'ANSWER_OUT_OF_RANGE'],
		['DATE_TIME', {}, '2026-03-02T09:30:00+01:00', null],
		['DATE_TIME', {}, '2026-03-02T09:30:00', 'INVALID_ANSWER'],
		['DATE_TIME', { bounds: { min: '2026-03-02T09:00:00+01:00' } }, '2026-03-02T07:59:59Z', 'ANSWER_OUT_OF_RANGE'],
		['TIME_OF_DAY', {}, '23:59:59', null],
		['TIME_OF_DAY', {}, '9:30', 'INVALID_ANSWER'],
		['TIME_OF_DAY', { bounds: { min: '09:00', max: '17:30' } }, '17:30:01', 'ANSWER_OUT_OF_RANGE'],
		['YES_NO', {}, true, null],
		['YES_NO', {}, 'true', 'INVALID_ANSWER'],
		['SINGLE_CHOICE', { options: optionsOf(2) }, 'o1', null],
		['SINGLE_CHOICE', { options: optionsOf(2) }, 'O1', 'UNKNOWN_OPTION'],
		['SINGLE_CHOICE', { options: optionsOf(2) }, ['o1'], 'INVALID_ANSWER'],
		['MULTIPLE_CHOICE', { options: optionsOf(3) }, ['o0', 'o2'], null],
		['MULTIPLE_CHOICE', { options: optionsOf(3) }, ['o0', 'o0'], 'INVALID_ANSWER'],
		['MULTIPLE_CHOICE', { options: optionsOf(3) }, ['o0', 'o9'], 'UNKNOWN_OPTION'],
		['MULTIPLE_CHOICE', { options: optionsOf(3), bounds: { minItems: 2 } }, ['o0'], 'TOO_FEW_ITEMS'],
		['MULTIPLE_CHOICE', { options: optionsOf(3), bounds: { maxItems: 1 } }, ['o0', 'o1'], 'TOO_MANY_ITEMS'],
		['MULTIPLE_CHOICE', { options: optionsOf(3) }, 'o0', 'INVALID_ANSWER'],
		['FILE', {}, '6f1c7a52-2b0e-4f0b-9f0e-2d1b6c9a4e11', null],
		['FILE', {}, 'two words', 'INVALID_ANSWER'],
		['FILES', {}, ['a1', 'b2'], null],
		['FILES', {}, ['a1', 7], 'INVALID_ANSWER'],
		['FILES', {}, Array.from({ length: QUESTION_MAX_LIST_ITEMS + 1 }, (_, index) => `f${index}`), 'TOO_MANY_ITEMS']
	])('validates a %s answer %#', (type, extra, answer, expected) => {
		const verdict = validateAnswers(setOf([question({ type, ...extra })]), answersOf({ note: answer }));
		const codes = verdict.faults.map((fault) => fault.code);

		if (expected === null) {
			expect(codes).toEqual([]);
		} else {
			expect(codes).toEqual([expected]);
		}
	});

	describe('a condition that faults', () => {
		it('hides its question and refuses the answers, with the formula error', () => {
			const set = setOf([
				question({ key: 'hours', type: 'WHOLE_NUMBER' }),
				question({ key: 'overtime', type: 'YES_NO', required: true, visibleWhen: '40 / hours < 1' })
			]);
			const verdict = validateAnswers(set, answersOf({ hours: 0 }));

			expect(verdict).toEqual({
				valid: false,
				faults: [
					{
						code: 'CONDITION_FAILED',
						message: 'The condition could not be decided on these answers: The formula divides by zero.',
						path: 'sections.0.questions.1.visibleWhen',
						questionKey: 'overtime',
						conditionError: expect.objectContaining({ code: FormulaErrorCode.DIVISION_BY_ZERO })
					}
				],
				visibleQuestionKeys: ['hours'],
				hiddenQuestionKeys: ['overtime']
			});
			expect(validateAnswers(set, answersOf({ hours: 50, overtime: true })).valid).toBe(true);
		});

		it('stops a text the condition would make longer than a formula holds', () => {
			const set = setOf([
				question({ key: 'story', type: 'LONG_TEXT' }),
				question({ key: 'summary', visibleWhen: 'len(story & story) > 10' })
			]);
			const verdict = validateAnswers(set, answersOf({ story: 'x'.repeat(QUESTION_LONG_TEXT_MAX_LENGTH) }));

			expect(verdict.faults.map((fault) => fault.conditionError?.code)).toEqual([FormulaErrorCode.TEXT_TOO_LONG]);
		});

		it('shares one step budget with every condition of the set, so a large set is bounded as a whole', () => {
			const topics = question({
				key: 'topics',
				type: 'MULTIPLE_CHOICE',
				options: optionsOf(QUESTION_SET_MAX_OPTIONS)
			});
			const followers = Array.from({ length: QUESTION_SET_MAX_QUESTIONS - 1 }, (_, index) =>
				question({
					key: `q${index}`,
					type: 'YES_NO',
					visibleWhen: `contains(topics, "o${QUESTION_MAX_LIST_ITEMS - 1}")`
				})
			);
			const mostTopics = optionsOf(QUESTION_MAX_LIST_ITEMS).map((option) => option.key);
			const verdict = validateAnswers(setOf([topics, ...followers]), answersOf({ topics: mostTopics }));
			const failedCodes = new Set(verdict.faults.map((fault) => fault.conditionError?.code));

			expect(verdict.valid).toBe(false);
			expect([...failedCodes]).toEqual([FormulaErrorCode.STEP_BUDGET_EXCEEDED]);
			expect(verdict.visibleQuestionKeys.length).toBeGreaterThan(1);
			expect(verdict.hiddenQuestionKeys.length).toBe(verdict.faults.length);
		});
	});

	describe('bounds', () => {
		it(`validates ${QUESTION_SET_MAX_QUESTIONS} questions, each shown by the answer before it`, () => {
			const first = question({ key: 'q0', type: 'WHOLE_NUMBER' });
			const chain = Array.from({ length: QUESTION_SET_MAX_QUESTIONS - 1 }, (_, index) =>
				question({
					key: `q${index + 1}`,
					type: 'WHOLE_NUMBER',
					required: true,
					visibleWhen: `q${index} = ${index}`
				})
			);
			const values = Object.fromEntries(
				Array.from({ length: QUESTION_SET_MAX_QUESTIONS }, (_, index) => [`q${index}`, index])
			);
			const verdict = validateAnswers(setOf([first, ...chain]), answersOf(values));

			expect(verdict.valid).toBe(true);
			expect(verdict.visibleQuestionKeys).toHaveLength(QUESTION_SET_MAX_QUESTIONS);
		});

		it(`refuses more than ${QUESTION_SET_MAX_QUESTIONS} answers before reading any`, () => {
			const values = Object.fromEntries(Array.from({ length: 10_000 }, (_, index) => [`extra${index}`, index]));

			expect(faultsOf(validateAnswers(setOf([question()]), answersOf(values)))).toEqual([
				['TOO_MANY_ANSWERS', 'values']
			]);
		});

		it('refuses a 501st value of a list answer, whatever options the question offers', () => {
			const set = setOf([
				question({ key: 'documents', type: 'FILES' }),
				question({ key: 'topics', type: 'MULTIPLE_CHOICE', options: optionsOf(600) })
			]);
			const fileIds = (length: number) => Array.from({ length }, (_, index) => `f${index}`);
			const optionKeys = (length: number) => optionsOf(length).map((option) => option.key);

			expect(
				faultsOf(validateAnswers(set, answersOf({ documents: fileIds(500), topics: optionKeys(500) })))
			).toEqual([]);
			expect(
				faultsOf(validateAnswers(set, answersOf({ documents: fileIds(501), topics: optionKeys(501) })))
			).toEqual([
				['TOO_MANY_ITEMS', 'values.documents'],
				['TOO_MANY_ITEMS', 'values.topics']
			]);
		});

		it('refuses a very long answer as too long, white space included, without reading it as unanswered', () => {
			const set = setOf([question({ required: true })]);
			const huge = ' '.repeat(10 * QUESTION_LONG_TEXT_MAX_LENGTH);

			expect(faultsOf(validateAnswers(set, answersOf({ note: huge })))).toEqual([
				['ANSWER_TOO_LONG', 'values.note']
			]);
		});
	});

	describe('answers read from live objects', () => {
		/**
		 * @param list A list answer.
		 * @param value What its first slot holds.
		 * @param appended What reading the first slot appends to the list.
		 */
		function appendOnRead(list: unknown[], value: string, appended: string): void {
			Object.defineProperty(list, '0', {
				enumerable: true,
				get(): string {
					list.push(appended);

					return value;
				}
			});
		}

		it('refuses a list answer that grows while it is read, instead of reading past its checked length', () => {
			const files: unknown[] = ['placeholder'];

			appendOnRead(files, 'a1', 'b2');

			const set = setOf([question({ type: 'FILES', bounds: { maxItems: 1 } })]);

			expect(validateAnswers(set, answersOf({ note: files })).faults).toEqual([
				{
					code: 'INVALID_ANSWER',
					message: 'The answer to "note" changed while it was read.',
					path: 'values.note',
					questionKey: 'note'
				}
			]);
		});

		it('refuses a hidden list answer that grows past the size every answer keeps while it is read', () => {
			const kept: unknown[] = Array.from({ length: QUESTION_MAX_LIST_ITEMS }, () => 'a');

			appendOnRead(kept, 'a', 'b');

			const set = setOf([question({ key: 'shown', type: 'YES_NO' }), question({ visibleWhen: 'shown' })]);

			expect(faultsOf(validateAnswers(set, answersOf({ shown: false, note: kept })))).toEqual([
				['INVALID_ANSWER', 'values.note']
			]);
		});

		it('lets later conditions read the list answer that was validated, whatever changes the list afterwards', () => {
			const topics = ['team'];
			const values = {
				topics,
				get trigger(): string {
					topics[0] = 'unchecked';

					return 'Fine';
				}
			};
			const set = setOf([
				question({
					key: 'topics',
					type: 'MULTIPLE_CHOICE',
					options: [{ key: 'team', labels: { en: 'Team' } }]
				}),
				question({ key: 'trigger' }),
				question({
					key: 'follow_up',
					type: 'YES_NO',
					required: true,
					visibleWhen: 'contains(topics, "unchecked")'
				})
			]);

			expect(validateAnswers(set, answersOf(values))).toMatchObject({
				valid: true,
				hiddenQuestionKeys: ['follow_up']
			});
		});

		it('reads only the own names of the answers, never those of their prototype', () => {
			const visited: string[] = [];
			const prototype = new Proxy(
				{},
				{
					ownKeys(target): ArrayLike<string | symbol> {
						visited.push('ownKeys');

						return Reflect.ownKeys(target);
					}
				}
			);
			const values = Object.create(prototype) as Record<string, unknown>;

			values.note = 'Fine';

			expect(validateAnswers(setOf([question()]), answersOf(values)).valid).toBe(true);
			expect(visited).toEqual([]);
		});

		it('checks the version before it reads the values', () => {
			const answers = {
				questionSetVersion: 1,
				get values(): Record<string, unknown> {
					throw new Error('not readable');
				}
			};

			expect(faultsOf(validateAnswers(setOf([question()], 2), answers))).toEqual([
				['VERSION_MISMATCH', 'questionSetVersion']
			]);
		});
	});

	it('reads a number answer written with an exponent exactly, in its checks and in the conditions after it', () => {
		const set = setOf([
			question({ key: 'share', type: 'DECIMAL' }),
			question({ key: 'reason', visibleWhen: 'share > 0 and share < 0.000001' })
		]);

		expect(validateAnswers(set, answersOf({ share: 0.0000001 }))).toEqual({
			valid: true,
			faults: [],
			visibleQuestionKeys: ['share', 'reason'],
			hiddenQuestionKeys: []
		});
	});

	it('reads the current day once per validation when the caller gives none, so every condition sees the same day', () => {
		const set = setOf([
			question({ key: 'due', type: 'DATE' }),
			question({ key: 'first', type: 'YES_NO', visibleWhen: 'due = today()' }),
			question({ key: 'second', type: 'YES_NO', visibleWhen: 'due = today()' })
		]);
		const clock = jest
			.spyOn(Date, 'now')
			.mockReturnValueOnce(Date.UTC(2026, 2, 31, 23, 59, 59, 999))
			.mockReturnValue(Date.UTC(2026, 3, 1));

		try {
			expect(validateAnswers(set, answersOf({ due: '2026-03-31' })).visibleQuestionKeys).toEqual([
				'due',
				'first',
				'second'
			]);
		} finally {
			clock.mockRestore();
		}
	});

	it('reads today for a condition only from the caller, so the browser and the server pass the same day', () => {
		const onTheDay = validateAnswers(EXIT_QUESTIONNAIRE, MARIE, { today: '2026-03-31' });
		const theDayBefore = validateAnswers(EXIT_QUESTIONNAIRE, MARIE, { today: '2026-03-30' });

		expect(onTheDay.hiddenQuestionKeys).toContain('handover_due');
		expect(theDayBefore.visibleQuestionKeys).toContain('handover_due');
	});
});

/** The cases a browser and a server must decide alike: each a definition, answers and options. */
const SHARED_CASES: ReadonlyArray<[string, unknown, unknown, IValidateAnswersOptions]> = [
	['valid answers', EXIT_QUESTIONNAIRE, MARIE, { today: '2026-03-01' }],
	[
		'a hidden required question',
		EXIT_QUESTIONNAIRE,
		answersOf({ reason: 'pay', last_day: '2026-03-31', satisfaction: 2 }, 2),
		{}
	],
	[
		'a required question shown',
		EXIT_QUESTIONNAIRE,
		answersOf({ reason: 'other', last_day: '2026-03-31', satisfaction: 5 }, 2),
		{ today: '2026-03-01' }
	],
	[
		'answers of the wrong types',
		EXIT_QUESTIONNAIRE,
		answersOf({ reason: 'Other', last_day: '31/03/2026', satisfaction: 4.5, rehire: 'yes', extra: 1 }, 2),
		{}
	],
	[
		'a date and time one second before its limit',
		EXIT_QUESTIONNAIRE,
		answersOf({ ...MARIE.values, exit_meeting: '2026-03-02T02:59:59-05:00' }, 2),
		{ today: '2026-03-01' }
	],
	['a condition on today', EXIT_QUESTIONNAIRE, MARIE, { today: '2026-12-31' }],
	['answers to another version', EXIT_QUESTIONNAIRE, answersOf({}, 1), {}],
	['what is not answers', EXIT_QUESTIONNAIRE, ['reason'], {}],
	[
		'a definition at fault',
		setOf([question({ visibleWhen: 'later = 1' }), question({ key: 'later' })]),
		answersOf({}),
		{}
	],
	[
		'a condition that faults',
		setOf([question({ key: 'hours', type: 'WHOLE_NUMBER' }), question({ visibleWhen: '40 / hours < 1' })]),
		answersOf({ hours: '0' }),
		{}
	],
	[
		'a number written with an exponent',
		setOf([question({ key: 'share', type: 'DECIMAL' }), question({ visibleWhen: 'share < 0.000001' })]),
		answersOf({ share: 0.0000001 }),
		{}
	],
	[
		'exact decimals',
		setOf([question({ key: 'share', type: 'DECIMAL', bounds: { max: '0.3' } })]),
		answersOf({ share: '0.30000000000000000001' }),
		{}
	],
	[
		'a whole number one above its limit, past the integers a double holds exactly',
		setOf([question({ key: 'count', type: 'WHOLE_NUMBER', bounds: { max: '9007199254740992' } })]),
		answersOf({ count: '9007199254740993' }),
		{}
	]
];

/** The folder of the formula module and of the pattern screen it uses, next to this one. */
const LIBRARY = join(__dirname, '..');

/**
 * @returns The sources a browser bundle of the question set holds, compiled to CommonJS, by module id (`formula/index`,
 * `pattern-safety`): the question-set and formula folders and the shared pattern files, specs left out.
 */
function browserSources(): Record<string, string> {
	const sources: Record<string, string> = {};
	const files: string[] = ['pattern-safety.ts', 'pattern-screen.ts'];

	for (const folder of ['question-set', 'formula']) {
		for (const file of readdirSync(join(LIBRARY, folder))) {
			if (file.endsWith('.ts') && !file.endsWith('.spec.ts')) {
				files.push(`${folder}/${file}`);
			}
		}
	}

	for (const file of files) {
		const compiled = ts.transpileModule(readFileSync(join(LIBRARY, file), 'utf8'), {
			compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
		});

		sources[file.replace(/\.ts$/, '')] = compiled.outputText;
	}

	return sources;
}

/**
 * Loads modules by id from the sources it is given and nothing else, as a bundle does: an import of anything outside
 * them, a package or a module of Node included, stops the load.
 */
const SANDBOX_LOADER = `
(function (sources, entry) {
	const loaded = {};
	function resolve(from, specifier) {
		const parts = from.split('/').slice(0, -1);
		for (const segment of specifier.split('/')) {
			if (segment === '..') { parts.pop(); } else if (segment !== '.') { parts.push(segment); }
		}
		const id = parts.join('/');
		if (sources[id] !== undefined) { return id; }
		if (sources[id + '/index'] !== undefined) { return id + '/index'; }
		throw new Error('A browser bundle has no module "' + specifier + '".');
	}
	function load(id) {
		if (loaded[id] !== undefined) { return loaded[id].exports; }
		const module = { exports: {} };
		loaded[id] = module;
		new Function('exports', 'require', 'module', sources[id])(module.exports, (specifier) => load(resolve(id, specifier)), module);
		return module.exports;
	}
	const questionSet = load(entry);
	return function (definition, answers, options) {
		return JSON.stringify(questionSet.validateAnswers(JSON.parse(definition), JSON.parse(answers), JSON.parse(options)));
	};
})
`;

/**
 * @param realm A realm of its own that holds the language's built-ins alone: no `process`, no `Buffer`, no `require`,
 * no `window` and no `document`, as neither a browser nor Node is.
 * @param sources The compiled sources, by module id.
 * @returns `validateAnswers` running in that realm, taking and giving JSON.
 */
function sandboxedValidateAnswers(
	realm: Context,
	sources: Record<string, string>
): (definition: string, answers: string, options: string) => string {
	const loader = runInContext(SANDBOX_LOADER, realm);

	return loader(sources, 'question-set/index');
}

/** The host globals a module bound to Node or to a browser would reach for. */
const HOST_GLOBALS = ['process', 'Buffer', 'require', 'module', 'setTimeout', 'window', 'document', 'navigator'];

/**
 * @param definition A definition.
 * @param answers Answers.
 * @param options Options.
 * @returns The verdict of this process, as JSON.
 */
function serverVerdict(definition: unknown, answers: unknown, options: IValidateAnswersOptions): string {
	return JSON.stringify(validateAnswers(definition as IQuestionSetDefinition, answers, options));
}

/**
 * Validates every shared case in a separate Node process set to another time zone, loading the question set compiled to
 * plain JavaScript. Jest gives a spec file its own copy of `process.env`, which the engine never reads, so the zone is
 * set on the process.
 */
const ZONE_PROBE = `
const { validateAnswers } = require(process.env.QUESTION_SET);
const cases = JSON.parse(require('node:fs').readFileSync(process.env.QUESTION_SET_CASES, 'utf8'));
process.stdout.write(JSON.stringify(cases.map(([definition, answers, options]) => JSON.stringify(validateAnswers(definition, answers, options)))));
`;

describe('the same answers in the browser and on the server', () => {
	const sources = browserSources();
	const realm = createContext({});
	const browserVerdict = sandboxedValidateAnswers(realm, sources);

	it('run in a realm that has none of the globals of Node or of a browser', () => {
		const kinds = HOST_GLOBALS.map((name) => runInContext(`typeof ${name}`, realm));

		expect(kinds).toEqual(HOST_GLOBALS.map(() => 'undefined'));
	});

	it.each(SHARED_CASES)('get the same verdict: %s', (_title, definition, answers, options) => {
		const onServer = serverVerdict(definition, answers, options);
		const inBrowser = browserVerdict(JSON.stringify(definition), JSON.stringify(answers), JSON.stringify(options));

		expect(inBrowser).toBe(onServer);
	});

	it('cover a valid verdict, refusals and faults alike', () => {
		const verdicts = SHARED_CASES.map(([, definition, answers, options]) =>
			JSON.parse(serverVerdict(definition, answers, options))
		);
		const codes = new Set(
			verdicts.flatMap((verdict: IQuestionSetAnswersVerdict) => verdict.faults.map((fault) => fault.code))
		);

		expect(verdicts.some((verdict: IQuestionSetAnswersVerdict) => verdict.valid)).toBe(true);
		expect([...codes].sort()).toEqual(
			[
				'ANSWER_OUT_OF_RANGE',
				'CONDITION_FAILED',
				'INVALID_ANSWER',
				'INVALID_ANSWERS',
				'INVALID_CONDITION',
				'REQUIRED',
				'UNKNOWN_OPTION',
				'UNKNOWN_QUESTION',
				'VERSION_MISMATCH'
			].sort()
		);
	});

	it('compare a whole number past the integers a double holds exactly, refusing one above its limit', () => {
		const [, definition, answers, options] = SHARED_CASES[SHARED_CASES.length - 1];
		const onServer = JSON.parse(serverVerdict(definition, answers, options));
		const inBrowser = JSON.parse(
			browserVerdict(JSON.stringify(definition), JSON.stringify(answers), JSON.stringify(options))
		);

		for (const verdict of [onServer, inBrowser]) {
			expect(verdict.faults.map((fault: { code: string }) => fault.code)).toEqual(['ANSWER_OUT_OF_RANGE']);
		}
	});

	describe('on a device in another time zone', () => {
		let directory: string;

		beforeAll(() => {
			directory = mkdtempSync(join(tmpdir(), 'question-set-'));

			for (const [id, source] of Object.entries(sources)) {
				const target = join(directory, `${id}.js`);

				mkdirSync(dirname(target), { recursive: true });
				writeFileSync(target, source);
			}

			const cases = SHARED_CASES.map(([, definition, answers, options]) => [definition, answers, options]);

			writeFileSync(join(directory, 'cases.json'), JSON.stringify(cases));
		});

		afterAll(() => {
			rmSync(directory, { recursive: true, force: true });
		});

		it.each(['Asia/Tokyo', 'America/Los_Angeles'])('gets the same verdicts in %s', (zone) => {
			const probe = spawnSync(process.execPath, ['-e', ZONE_PROBE], {
				encoding: 'utf8',
				env: {
					...process.env,
					NODE_OPTIONS: '',
					TZ: zone,
					QUESTION_SET: join(directory, 'question-set', 'index.js'),
					QUESTION_SET_CASES: join(directory, 'cases.json')
				}
			});
			const onServer = SHARED_CASES.map(([, definition, answers, options]) =>
				serverVerdict(definition, answers, options)
			);

			expect(probe.stderr).toBe('');
			expect(JSON.parse(probe.stdout)).toEqual(onServer);
		});
	});

	it('come from modules that import nothing a browser lacks', () => {
		const folder = __dirname;
		const files = readdirSync(folder).filter((file) => file.endsWith('.ts') && !file.endsWith('.spec.ts'));
		const allowed = /^(\.\/[\w.-]+|\.\.\/formula)$/;

		for (const file of files) {
			const text = readFileSync(join(folder, file), 'utf8');
			const valueImports = ts
				.preProcessFile(text.replace(/^import type [^;]+;$/gm, ''), true, true)
				.importedFiles.map((imported) => imported.fileName)
				.filter((specifier) => !allowed.test(specifier));

			expect([file, valueImports]).toEqual([file, []]);
			expect([file, /\b(process|Buffer|window|document|globalThis)\b|\brequire\(/.test(text)]).toEqual([
				file,
				false
			]);
		}
	});
});

// cspell:ignore Votre départ
import { IQuestionSetDefinition, IQuestionSetQuestion, IQuestionSetSection, QuestionType } from '@gauzy/contracts';
import { FormulaErrorCode } from '../formula';
import {
	QUESTION_SET_MAX_OPTIONS,
	QUESTION_SET_MAX_QUESTIONS,
	QUESTION_SET_MAX_SECTIONS
} from './question-set.constants';
import { checkQuestionSetDefinition, compileQuestionSet } from './question-set-definition';
import { QUESTION_TYPE_RULES } from './question-types';

/**
 * @param overrides What the question changes from a short text question `reason`.
 * @returns The question.
 */
function question(overrides: Record<string, unknown> = {}): IQuestionSetQuestion {
	return {
		key: 'reason',
		type: 'SHORT_TEXT',
		labels: { en: 'Why are you leaving?' },
		...overrides
	} as IQuestionSetQuestion;
}

/**
 * @param questions The questions of one section `main`.
 * @param overrides What the definition changes from version 1.
 * @returns The definition.
 */
function definitionOf(questions: unknown[], overrides: Record<string, unknown> = {}): IQuestionSetDefinition {
	return { version: 1, sections: [{ key: 'main', questions }], ...overrides } as IQuestionSetDefinition;
}

/**
 * @param definition A definition.
 * @returns The codes of its faults, in order.
 */
function faultCodes(definition: unknown): string[] {
	return checkQuestionSetDefinition(definition).faults.map((fault) => fault.code);
}

/** An exit questionnaire of Acme, with every family of question. */
const EXIT_QUESTIONNAIRE: IQuestionSetDefinition = {
	version: 3,
	sections: [
		{
			key: 'departure',
			labels: { en: 'Your departure', fr: 'Votre départ' },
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
					bounds: { minLength: 10, maxLength: 2000 },
					visibleWhen: 'reason = "other"'
				},
				{ key: 'last_day', type: 'DATE', labels: { en: 'Last day' }, bounds: { min: '2026-01-01' } },
				{
					key: 'satisfaction',
					type: 'RATING',
					labels: { en: 'Overall satisfaction' },
					ratingScale: { min: 1, max: 5, minLabels: { en: 'Poor' }, maxLabels: { en: 'Excellent' } }
				}
			]
		},
		{
			key: 'follow_up',
			visibleWhen: 'satisfaction >= 4',
			questions: [
				{ key: 'rehire', type: 'YES_NO', labels: { en: 'Would you come back?' } },
				{ key: 'contact', type: 'EMAIL', labels: { en: 'Personal email' }, help: { en: 'Optional.' } },
				{
					key: 'notice_weeks',
					type: 'WHOLE_NUMBER',
					labels: { en: 'Notice given' },
					bounds: { min: 0, max: 26 }
				},
				{ key: 'bonus_share', type: 'DECIMAL', labels: { en: 'Bonus share' }, precision: 2 },
				{
					key: 'topics',
					type: 'MULTIPLE_CHOICE',
					labels: { en: 'Topics to discuss' },
					options: [
						{ key: 'team', labels: { en: 'Team' } },
						{ key: 'tools', labels: { en: 'Tools' } }
					],
					bounds: { maxItems: 2 },
					visibleWhen: 'rehire'
				},
				{ key: 'meeting_at', type: 'DATE_TIME', labels: { en: 'Exit meeting' } },
				{
					key: 'meeting_time',
					type: 'TIME_OF_DAY',
					labels: { en: 'Preferred time' },
					bounds: { min: '09:00' }
				},
				{ key: 'phone', type: 'PHONE', labels: { en: 'Phone' } },
				{ key: 'portfolio', type: 'URL', labels: { en: 'Portfolio' } },
				{ key: 'handover', type: 'FILE', labels: { en: 'Handover notes' } },
				{ key: 'certificates', type: 'FILES', labels: { en: 'Certificates' }, bounds: { maxItems: 5 } }
			]
		}
	]
};

describe('checkQuestionSetDefinition', () => {
	it('accepts a definition using every type, limit and condition of the format', () => {
		expect(checkQuestionSetDefinition(EXIT_QUESTIONNAIRE)).toEqual({ valid: true, faults: [] });
	});

	it('knows every question type of the contracts, and no other', () => {
		expect(Object.keys(QUESTION_TYPE_RULES).sort()).toEqual(Object.values(QuestionType).sort());
	});

	it('refuses what is not a definition, without throwing', () => {
		for (const value of [null, undefined, 42, 'questions', [], true]) {
			expect(faultCodes(value)).toEqual(['INVALID_DEFINITION']);
		}

		expect(faultCodes({ version: 1 })).toEqual(['INVALID_DEFINITION']);
		expect(faultCodes(definitionOf([null, 'question']))).toEqual(['INVALID_DEFINITION', 'INVALID_DEFINITION']);
		expect(faultCodes({ version: 1, sections: [{ key: 'main' }] })).toEqual(['INVALID_DEFINITION']);
	});

	it('returns a fault for a definition that throws while it is read', () => {
		const hostile = {
			version: 1,
			get sections(): IQuestionSetSection[] {
				throw new Error('not readable');
			}
		};

		expect(checkQuestionSetDefinition(hostile)).toEqual({
			valid: false,
			faults: [
				{ code: 'INVALID_DEFINITION', message: 'The question set definition could not be read.', path: '' }
			]
		});
	});

	it.each([0, -1, 1.5, '1', null, Number.MAX_SAFE_INTEGER + 1])('refuses the version %p', (version) => {
		expect(checkQuestionSetDefinition(definitionOf([question()], { version })).faults).toEqual([
			{ code: 'INVALID_VERSION', message: 'A question set version is a whole number from 1.', path: 'version' }
		]);
	});

	it('refuses a question key used twice, whatever its letter case, across sections', () => {
		const verdict = checkQuestionSetDefinition({
			version: 1,
			sections: [
				{ key: 'first', questions: [question()] },
				{ key: 'second', questions: [question({ key: 'Reason' })] }
			]
		});

		expect(verdict.faults).toEqual([
			{
				code: 'DUPLICATE_KEY',
				message: 'The question key "Reason" is already used in this set, whatever its letter case.',
				path: 'sections.1.questions.0.key',
				questionKey: 'Reason'
			}
		]);
	});

	it('refuses a section key used twice, and lets a question share a key with a section', () => {
		const sections = [
			{ key: 'main', questions: [question({ key: 'main' })] },
			{ key: 'MAIN', questions: [] }
		];

		expect(checkQuestionSetDefinition({ version: 1, sections }).faults).toEqual([
			expect.objectContaining({ code: 'DUPLICATE_KEY', path: 'sections.1.key' })
		]);
	});

	it.each(['1st', '_hidden', 'with space', 'and', 'NULL', 'k'.repeat(65), '', 7])(
		'refuses the question key %p',
		(key) => {
			expect(faultCodes(definitionOf([question({ key })]))).toEqual(['INVALID_KEY']);
		}
	);

	it('accepts a key of letters, digits and underscores up to 64 characters', () => {
		expect(faultCodes(definitionOf([question({ key: `a${'b_1'.repeat(21)}` })]))).toEqual([]);
	});

	it.each(['SIGNATURE', 'short_text', 'constructor', 'toString', 42])('refuses the question type %p', (type) => {
		expect(checkQuestionSetDefinition(definitionOf([question({ type })])).faults).toEqual([
			{
				code: 'UNKNOWN_TYPE',
				message: 'The question type is not one this version of the platform knows.',
				path: 'sections.0.questions.0.type',
				questionKey: 'reason'
			}
		]);
	});

	it('needs a label in at least one language, written by language code', () => {
		const labelFault = (labels: unknown) => checkQuestionSetDefinition(definitionOf([question({ labels })])).faults;

		expect(labelFault(undefined)).toEqual([
			expect.objectContaining({
				code: 'INVALID_LABEL',
				message: 'A question has a label in at least one language.'
			})
		]);
		expect(labelFault({ en: '  ' })).toEqual([
			expect.objectContaining({
				code: 'INVALID_LABEL',
				message: 'A question has a label in at least one language.'
			})
		]);
		expect(labelFault('Why?')).toEqual([
			expect.objectContaining({ code: 'INVALID_LABEL', path: 'sections.0.questions.0.labels' })
		]);
		expect(labelFault({ english: 'Why?', 'pt-BR': 'Por quê?' })).toEqual([
			expect.objectContaining({ code: 'INVALID_LABEL' })
		]);
		expect(labelFault({ en: 'x'.repeat(1001) })).toEqual([
			expect.objectContaining({ code: 'INVALID_LABEL', path: 'sections.0.questions.0.labels.en' })
		]);
		expect(labelFault({ en: 'Why?', fr: 3 })).toEqual([expect.objectContaining({ code: 'INVALID_LABEL' })]);
		expect(labelFault({ 'pt-BR': 'Por quê?', zh_Hant: '為什麼?' })).toEqual([]);
	});

	it('reads at most 50 languages of a text', () => {
		const labels = Object.fromEntries(
			Array.from({ length: 51 }, (_, index) => [`l${'a'.repeat(index % 7)}x${index}`, 'Why?'])
		);

		expect(faultCodes(definitionOf([question({ labels })]))).toEqual(['INVALID_LABEL']);
	});

	it('needs options on a choice question and refuses them on any other', () => {
		expect(faultCodes(definitionOf([question({ type: 'SINGLE_CHOICE' })]))).toEqual(['INVALID_OPTIONS']);
		expect(faultCodes(definitionOf([question({ type: 'MULTIPLE_CHOICE', options: [] })]))).toEqual([
			'INVALID_OPTIONS'
		]);
		expect(faultCodes(definitionOf([question({ options: [{ key: 'a', labels: { en: 'A' } }] })]))).toEqual([
			'INVALID_OPTIONS'
		]);
	});

	it('refuses an option without a valid key, a key used twice or an option without a label', () => {
		const options = [
			{ key: 'pay', labels: { en: 'Pay' } },
			{ key: 'pay', labels: { en: 'Pay again' } },
			{ key: 'with space', labels: { en: 'Space' } },
			{ key: 'growth' },
			'other'
		];
		const verdict = checkQuestionSetDefinition(definitionOf([question({ type: 'SINGLE_CHOICE', options })]));

		expect(verdict.faults.map((fault) => [fault.code, fault.path])).toEqual([
			['DUPLICATE_KEY', 'sections.0.questions.0.options.1.key'],
			['INVALID_KEY', 'sections.0.questions.0.options.2.key'],
			['INVALID_LABEL', 'sections.0.questions.0.options.3.labels'],
			['INVALID_DEFINITION', 'sections.0.questions.0.options.4']
		]);
	});

	it(`offers at most ${QUESTION_SET_MAX_OPTIONS} options, refused before any is read`, () => {
		const options = Array.from({ length: QUESTION_SET_MAX_OPTIONS + 1 }, () => ({ key: 'same' }));

		expect(faultCodes(definitionOf([question({ type: 'SINGLE_CHOICE', options })]))).toEqual(['TOO_MANY_OPTIONS']);
		expect(
			faultCodes(
				definitionOf([
					question({
						type: 'MULTIPLE_CHOICE',
						options: Array.from({ length: QUESTION_SET_MAX_OPTIONS }, (_, index) => ({
							key: `o${index}`,
							labels: { en: `Option ${index}` }
						}))
					})
				])
			)
		).toEqual([]);
	});

	it('needs a rating scale of whole numbers from 0 to 100, its lowest below its highest', () => {
		const rating = (ratingScale: unknown) => faultCodes(definitionOf([question({ type: 'RATING', ratingScale })]));

		expect(rating(undefined)).toEqual(['INVALID_RATING_SCALE']);
		expect(rating({ min: 5, max: 5 })).toEqual(['INVALID_RATING_SCALE']);
		expect(rating({ min: 1, max: 101 })).toEqual(['INVALID_RATING_SCALE']);
		expect(rating({ min: 0.5, max: 5 })).toEqual(['INVALID_RATING_SCALE']);
		expect(rating({ min: 1, max: 5, minLabels: 'Poor' })).toEqual(['INVALID_LABEL']);
		expect(rating({ min: 0, max: 10 })).toEqual([]);
		expect(faultCodes(definitionOf([question({ ratingScale: { min: 1, max: 5 } })]))).toEqual([
			'INVALID_RATING_SCALE'
		]);
	});

	it('takes a precision from 0 to 9 on a decimal question only', () => {
		expect(faultCodes(definitionOf([question({ type: 'DECIMAL', precision: 10 })]))).toEqual(['INVALID_PRECISION']);
		expect(faultCodes(definitionOf([question({ type: 'WHOLE_NUMBER', precision: 2 })]))).toEqual([
			'INVALID_PRECISION'
		]);
		expect(faultCodes(definitionOf([question({ type: 'DECIMAL', precision: 0 })]))).toEqual([]);
	});

	it('refuses a limit the type does not take, cannot read, or whose ends cross', () => {
		const bounded = (type: string, bounds: unknown, extra: Record<string, unknown> = {}) =>
			checkQuestionSetDefinition(definitionOf([question({ type, bounds, ...extra })])).faults.map((fault) => [
				fault.code,
				fault.path
			]);
		const at = 'sections.0.questions.0.bounds';

		expect(bounded('WHOLE_NUMBER', { minLength: 2 })).toEqual([['INVALID_BOUNDS', `${at}.minLength`]]);
		expect(bounded('SHORT_TEXT', { pattern: 'x' })).toEqual([['INVALID_BOUNDS', at]]);
		expect(bounded('SHORT_TEXT', { maxLength: 256 })).toEqual([['INVALID_BOUNDS', `${at}.maxLength`]]);
		expect(bounded('SHORT_TEXT', { minLength: 20, maxLength: 10 })).toEqual([['INVALID_BOUNDS', at]]);
		expect(bounded('DATE', { min: '2026-02-30' })).toEqual([['INVALID_BOUNDS', `${at}.min`]]);
		expect(bounded('DATE', { min: '2026-03-01', max: '2026-02-28' })).toEqual([['INVALID_BOUNDS', at]]);
		expect(bounded('DATE_TIME', { min: '2026-03-01T09:00:00' })).toEqual([['INVALID_BOUNDS', `${at}.min`]]);
		expect(bounded('TIME_OF_DAY', { max: '24:00' })).toEqual([['INVALID_BOUNDS', `${at}.max`]]);
		expect(bounded('DECIMAL', { min: '10.5', max: 10.25 })).toEqual([['INVALID_BOUNDS', at]]);
		expect(bounded('RATING', { min: 1 }, { ratingScale: { min: 1, max: 5 } })).toEqual([
			['INVALID_BOUNDS', `${at}.min`]
		]);
		expect(bounded('YES_NO', 'none')).toEqual([['INVALID_BOUNDS', at]]);
		expect(
			bounded('SHORT_TEXT', { minLength: 1, maxLength: 2, min: 1, max: 2, minItems: 1, maxItems: 2, x: 1 })
		).toEqual([['INVALID_BOUNDS', at]]);
		expect(
			bounded(
				'MULTIPLE_CHOICE',
				{ maxItems: 3 },
				{
					options: [
						{ key: 'a', labels: { en: 'A' } },
						{ key: 'b', labels: { en: 'B' } }
					]
				}
			)
		).toEqual([['INVALID_BOUNDS', `${at}.maxItems`]]);
		expect(bounded('FILES', { minItems: 1, maxItems: 20 })).toEqual([]);
	});

	it('takes a list limit of at most 500 values, whatever options a multiple choice offers', () => {
		const bounded = (type: string, bounds: unknown, extra: Record<string, unknown> = {}) =>
			checkQuestionSetDefinition(definitionOf([question({ type, bounds, ...extra })])).faults.map((fault) => [
				fault.code,
				fault.path
			]);
		const at = 'sections.0.questions.0.bounds';
		const options = Array.from({ length: 600 }, (_, index) => ({
			key: `o${index}`,
			labels: { en: `Option ${index}` }
		}));

		expect(bounded('FILES', { maxItems: 500 })).toEqual([]);
		expect(bounded('FILES', { maxItems: 501 })).toEqual([['INVALID_BOUNDS', `${at}.maxItems`]]);
		expect(bounded('MULTIPLE_CHOICE', { minItems: 500, maxItems: 500 }, { options })).toEqual([]);
		expect(bounded('MULTIPLE_CHOICE', { maxItems: 501 }, { options })).toEqual([
			['INVALID_BOUNDS', `${at}.maxItems`]
		]);
		expect(bounded('MULTIPLE_CHOICE', { minItems: 501 }, { options })).toEqual([
			['INVALID_BOUNDS', `${at}.minItems`]
		]);
	});

	it('refuses a number limit with more digits after the point than the answers carry, so a limit is always an answer', () => {
		const bounded = (type: string, bounds: unknown, extra: Record<string, unknown> = {}) =>
			checkQuestionSetDefinition(definitionOf([question({ type, bounds, required: true, ...extra })])).faults;
		const at = 'sections.0.questions.0.bounds';

		expect(bounded('WHOLE_NUMBER', { min: 0.1, max: 0.9 })).toEqual([
			{
				code: 'INVALID_BOUNDS',
				message: 'The limit "min" carries at most 0 digits after the point, as the answers of the question do.',
				path: `${at}.min`,
				questionKey: 'reason'
			},
			expect.objectContaining({ code: 'INVALID_BOUNDS', path: `${at}.max` })
		]);
		expect(bounded('DECIMAL', { min: '0.25' }, { precision: 1 })).toEqual([
			expect.objectContaining({ code: 'INVALID_BOUNDS', path: `${at}.min` })
		]);
		expect(bounded('DECIMAL', { min: '0.25', max: '0.30' }, { precision: 2 })).toEqual([]);
		expect(bounded('WHOLE_NUMBER', { min: '1.0', max: 5 })).toEqual([]);
		expect(bounded('DATE', { min: '2026-01-01', max: '2026-01-01' })).toEqual([]);
	});

	it('refuses a number limit written with more characters than any answer, before it is read', () => {
		const bounded = (bounds: unknown) => faultCodes(definitionOf([question({ type: 'WHOLE_NUMBER', bounds })]));

		expect(bounded({ max: `${'0'.repeat(100_000)}5` })).toEqual(['INVALID_BOUNDS']);
		expect(bounded({ max: `${'0'.repeat(30)}5` })).toEqual(['INVALID_BOUNDS']);
		expect(bounded({ max: `${'0'.repeat(29)}5` })).toEqual([]);
	});

	it('refuses a highest limit of 0 on a required text or list question, which no answer could meet', () => {
		const zeroLimit = (
			type: string,
			bounds: Record<string, unknown>,
			required: boolean,
			extra: Record<string, unknown> = {}
		) => checkQuestionSetDefinition(definitionOf([question({ type, bounds, required, ...extra })])).faults;
		const oneOption = { options: [{ key: 'a', labels: { en: 'A' } }] };

		expect(zeroLimit('SHORT_TEXT', { maxLength: 0 }, true)).toEqual([
			{
				code: 'INVALID_BOUNDS',
				message: 'A required question leaves room for an answer: its highest limit is above 0.',
				path: 'sections.0.questions.0.bounds',
				questionKey: 'reason'
			}
		]);
		expect(zeroLimit('FILES', { maxItems: 0 }, true)).toEqual([
			expect.objectContaining({ code: 'INVALID_BOUNDS', path: 'sections.0.questions.0.bounds' })
		]);
		expect(zeroLimit('MULTIPLE_CHOICE', { maxItems: 0 }, true, oneOption)).toEqual([
			expect.objectContaining({ code: 'INVALID_BOUNDS', path: 'sections.0.questions.0.bounds' })
		]);
		expect(zeroLimit('SHORT_TEXT', { maxLength: 0 }, false)).toEqual([]);
		expect(zeroLimit('FILES', { maxItems: 0 }, false)).toEqual([]);
		expect(zeroLimit('SHORT_TEXT', { maxLength: 1 }, true)).toEqual([]);
	});

	it('refuses a required email or web address question whose highest length no address fits', () => {
		const limited = (type: string, maxLength: number, required: boolean) =>
			checkQuestionSetDefinition(definitionOf([question({ type, bounds: { maxLength }, required })])).faults;

		expect(limited('EMAIL', 4, true)).toEqual([
			{
				code: 'INVALID_BOUNDS',
				message: 'A required question leaves room for an answer: an email address holds at least 5 characters.',
				path: 'sections.0.questions.0.bounds',
				questionKey: 'reason'
			}
		]);
		expect(limited('URL', 7, true)).toEqual([
			expect.objectContaining({ code: 'INVALID_BOUNDS', path: 'sections.0.questions.0.bounds' })
		]);
		expect(limited('EMAIL', 0, true)).toHaveLength(1);
		expect(limited('EMAIL', 5, true)).toEqual([]);
		expect(limited('URL', 8, true)).toEqual([]);
		expect(limited('EMAIL', 4, false)).toEqual([]);
		expect(limited('PHONE', 1, true)).toEqual([]);
	});

	it('says a question is not asked before a condition only when it is not, whatever path the condition reads', () => {
		const verdict = checkQuestionSetDefinition(
			definitionOf([question({ key: 'age', type: 'WHOLE_NUMBER' }), question({ visibleWhen: 'age.missing = 1' })])
		);

		expect(verdict.faults).toEqual([
			expect.objectContaining({
				code: 'INVALID_CONDITION',
				message: 'The condition is refused: The field "age.missing" does not exist.',
				conditionError: expect.objectContaining({ code: FormulaErrorCode.UNKNOWN_FIELD, path: 'age.missing' })
			})
		]);
	});

	it('type-checks a condition against the questions asked before it', () => {
		const age = question({ key: 'age', type: 'WHOLE_NUMBER', labels: { en: 'Age' } });
		const guardian = question({ key: 'guardian', labels: { en: 'Guardian' }, visibleWhen: 'age < 18' });

		expect(faultCodes(definitionOf([age, guardian]))).toEqual([]);

		const verdict = checkQuestionSetDefinition(definitionOf([guardian, age]));

		expect(verdict.faults).toEqual([
			{
				code: 'INVALID_CONDITION',
				message:
					'The condition reads "age", which is not asked before it: a condition reads only the questions asked before it.',
				path: 'sections.0.questions.0.visibleWhen',
				questionKey: 'guardian',
				conditionError: {
					code: FormulaErrorCode.UNKNOWN_FIELD,
					message: 'The field "age" does not exist.',
					position: { start: 0, end: 3 },
					path: 'age'
				}
			}
		]);
	});

	it('refuses a condition on its own question, on an unknown question, of the wrong kind or that does not parse', () => {
		const conditionFaults = (visibleWhen: unknown) =>
			checkQuestionSetDefinition(
				definitionOf([question({ key: 'age', type: 'WHOLE_NUMBER' }), question({ visibleWhen })])
			).faults.map((fault) => [fault.code, fault.conditionError?.code, fault.message]);

		expect(conditionFaults('reason = "x"')).toEqual([
			[
				'INVALID_CONDITION',
				FormulaErrorCode.UNKNOWN_FIELD,
				'The condition reads "reason", which is not asked before it: a condition reads only the questions asked before it.'
			]
		]);
		expect(conditionFaults('salary > 10')).toEqual([
			[
				'INVALID_CONDITION',
				FormulaErrorCode.UNKNOWN_FIELD,
				'The condition is refused: The field "salary" does not exist.'
			]
		]);
		expect(conditionFaults('age + 1')).toEqual([
			[
				'INVALID_CONDITION',
				FormulaErrorCode.TYPE_MISMATCH,
				'The condition is refused: A condition must be a yes-or-no value, not a number.'
			]
		]);
		expect(conditionFaults('age >')[0].slice(0, 2)).toEqual([
			'INVALID_CONDITION',
			FormulaErrorCode.UNEXPECTED_TOKEN
		]);
		expect(conditionFaults('x'.repeat(2001))[0].slice(0, 2)).toEqual([
			'INVALID_CONDITION',
			FormulaErrorCode.FORMULA_TOO_LONG
		]);
		expect(conditionFaults(true)).toEqual([
			['INVALID_CONDITION', undefined, 'A condition is a formula written as a text.']
		]);
		expect(conditionFaults(null)).toEqual([]);
	});

	it('checks a section condition against the questions of the sections before it', () => {
		const sections = (visibleWhen: string) => ({
			version: 1,
			sections: [
				{ key: 'first', questions: [question({ key: 'consent', type: 'YES_NO' })] },
				{ key: 'second', visibleWhen, questions: [question({ key: 'detail' })] }
			]
		});

		expect(faultCodes(sections('consent'))).toEqual([]);
		expect(checkQuestionSetDefinition(sections('detail = "x"')).faults).toEqual([
			expect.objectContaining({ code: 'INVALID_CONDITION', path: 'sections.1.visibleWhen' })
		]);
	});

	it('reads a multiple choice as a list in a condition', () => {
		const topics = question({
			key: 'topics',
			type: 'MULTIPLE_CHOICE',
			options: [{ key: 'pay', labels: { en: 'Pay' } }]
		});

		expect(faultCodes(definitionOf([topics, question({ visibleWhen: 'contains(topics, "pay")' })]))).toEqual([]);
		expect(faultCodes(definitionOf([topics, question({ visibleWhen: 'topics = "pay"' })]))).toEqual([
			'INVALID_CONDITION'
		]);
	});

	it(`holds at most ${QUESTION_SET_MAX_SECTIONS} sections and ${QUESTION_SET_MAX_QUESTIONS} questions, measured before any is read`, () => {
		const unreadable = { key: '1 bad key', type: 'NOPE' };
		const sections = Array.from({ length: QUESTION_SET_MAX_SECTIONS + 1 }, (_, index) => ({
			key: `s${index}`,
			questions: [unreadable]
		}));
		const crowded = Array.from({ length: QUESTION_SET_MAX_QUESTIONS + 1 }, () => unreadable);

		expect(faultCodes({ version: 1, sections })).toEqual(['TOO_MANY_SECTIONS']);
		expect(faultCodes(definitionOf(crowded))).toEqual(['TOO_MANY_QUESTIONS']);

		const first = question({ key: 'q0' });
		const following = Array.from({ length: QUESTION_SET_MAX_QUESTIONS - 1 }, (_, index) =>
			question({ key: `q${index + 1}`, visibleWhen: `is_blank(q${index})` })
		);
		const many = [first, ...following];

		expect(faultCodes(definitionOf(many))).toEqual([]);
	});

	it('refuses a list of options that grows while it is read, instead of reading past its checked length', () => {
		const options: unknown[] = [{ key: 'pay', labels: { en: 'Pay' } }];
		const growing = {
			get key(): string {
				options.push({ key: 'extra', labels: { en: 'Extra' } });

				return 'growth';
			},
			labels: { en: 'Growth' }
		};

		options.push(growing);

		const verdict = checkQuestionSetDefinition(definitionOf([question({ type: 'SINGLE_CHOICE', options })]));

		expect(verdict.faults).toEqual([
			{
				code: 'INVALID_DEFINITION',
				message: 'The list changed while it was read.',
				path: 'sections.0.questions.0.options',
				questionKey: 'reason'
			}
		]);
	});

	it('reads the questions of a section once, so the question limit bounds what is checked', () => {
		let reads = 0;
		const crowded = Array.from({ length: QUESTION_SET_MAX_QUESTIONS + 1 }, (_, index) =>
			question({ key: `q${index}` })
		);
		const section = {
			key: 'main',
			get questions(): IQuestionSetQuestion[] {
				reads += 1;

				if (reads === 1) {
					return [];
				}

				return crowded;
			}
		};
		const compiled = compileQuestionSet({ version: 1, sections: [section] });

		expect(reads).toBe(1);
		expect(compiled).toMatchObject({ ok: true });
	});

	it('refuses a list of sections that grows while its sections are read', () => {
		const sections: unknown[] = [];
		const growing = {
			get key(): string {
				sections.push({ key: 'late', questions: [] });

				return 'first';
			},
			questions: []
		};

		sections.push(growing);

		expect(checkQuestionSetDefinition({ version: 1, sections }).faults).toEqual([
			{ code: 'INVALID_DEFINITION', message: 'The list changed while it was read.', path: 'sections' }
		]);
	});

	it('gives the checked questions in order, with their conditions ready to evaluate', () => {
		const compiled = compileQuestionSet(EXIT_QUESTIONNAIRE);

		if (compiled.ok === false) {
			throw new Error(JSON.stringify(compiled.faults));
		}

		const keys = compiled.value.sections.flatMap((section) => section.questions.map((entry) => entry.key));

		expect(compiled.value.version).toBe(3);
		expect(keys.slice(0, 4)).toEqual(['reason', 'reason_detail', 'last_day', 'satisfaction']);
		expect(compiled.value.questions.get('reason_detail')?.condition).toMatchObject({
			kind: 'binary',
			operator: '='
		});
		expect(compiled.value.sections[1].condition).toMatchObject({ kind: 'binary', operator: '>=' });
		expect(Object.keys(compiled.value.schema.fields)).toEqual(keys);
	});
});

// cspell:ignore cccx
import {
	IRule,
	RuleEvaluationContext,
	RuleOperand,
	RuleOperator,
	RuleOwnerType,
	RuleScope,
	RuleValueType
} from '@gauzy/contracts';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { RULE_MAX_MATCH_INPUT } from '../pattern-safety';
import {
	CONDITION_OPERATORS,
	CONDITION_VALUE_TYPES,
	conditionSetMatches,
	evaluateConditionSet,
	evaluateFormulaCondition,
	matchesCondition,
	resolveConditionPath
} from './condition-evaluator';
import { FormulaTypes } from './formula-type';
import { compileFormula } from './type-checker';

/**
 * The condition evaluator a browser runs, held to the verdicts of the server's rule evaluator.
 *
 * Every case below is a case of `packages/core/src/lib/rule/rule.evaluator.spec.ts`, replayed on the shared
 * evaluator with the same rows, the same contexts and the same expected answers, so a form and the server cannot
 * disagree on a rule. The server tells an operator about a refused pattern through its logger; the shared evaluator
 * tells the caller through `onRefusedPattern`, and the cases about it check that callback instead.
 *
 * When a case is added to the rule evaluator's suite, it is added here too.
 */

const rule = (overrides: Partial<IRule> = {}): IRule => ({
	ownerType: RuleOwnerType.PROMOTION,
	ownerId: 'owner-1',
	scope: RuleScope.ORDER,
	attribute: 'x',
	operator: RuleOperator.EQ,
	value: 'y',
	valueType: RuleValueType.STRING,
	isNegated: false,
	groupIndex: 0,
	priority: 0,
	...overrides
});

/** The rule evaluator's suite, whose cases this file replays. */
const RULE_EVALUATOR_SUITE = join(
	__dirname,
	'..',
	'..',
	'..',
	'..',
	'core',
	'src',
	'lib',
	'rule',
	'rule.evaluator.spec.ts'
);

/** Cases replayed under another title, because the shared evaluator tells a caller rather than a logger. */
const REPLAYED_AS: ReadonlyMap<string, string> = new Map([
	['tells an operator once per pattern, naming the reason', 'tells the caller once per pattern, naming the reason']
]);

/**
 * @param source The source of a spec file.
 * @returns The title of every case it declares with `it` or `it.each`.
 */
function caseTitles(source: string): string[] {
	return [...source.matchAll(/(?:\bit|\]\))\(\s*'((?:[^'\\]|\\.)*)'/g)].map((match) => match[1]);
}

/** The quotes a text opens with in a spec file. */
const QUOTES: readonly string[] = ["'", '"', '`'];

/** The brackets that nest the rows of a table. */
const OPENING: readonly string[] = ['[', '{', '('];
const CLOSING: readonly string[] = [']', '}', ')'];

/**
 * @param source The source of a spec file.
 * @param start The index of the quote that opens a text.
 * @returns The index after the quote that closes it.
 */
function textEnd(source: string, start: number): number {
	const quote = source[start];
	let index = start + 1;

	while (index < source.length && source[index] !== quote) {
		if (source[index] === '\\') {
			index += 1;
		}

		index += 1;
	}

	return index + 1;
}

/**
 * @param source The source of a spec file.
 * @param start The index of a slash.
 * @returns The index after the comment the slash opens, or the start when it opens none.
 */
function commentEnd(source: string, start: number): number {
	const next = source[start + 1];
	let closing = '';

	if (next === '/') {
		closing = '\n';
	}

	if (next === '*') {
		closing = '*/';
	}

	if (source[start] !== '/' || closing.length === 0) {
		return start;
	}

	const closed = source.indexOf(closing, start + 2);

	if (closed === -1) {
		return source.length;
	}

	return closed + closing.length;
}

/**
 * @param source The source of a spec file.
 * @param open The index of the `[` that opens an `it.each` table.
 * @returns Each row of the table, written without the white space and comments outside its texts, so that a row
 * reads the same however it is wrapped, and the index after the table.
 */
function tableRows(source: string, open: number): { rows: string[]; end: number } {
	const rows: string[] = [];
	let row = '';
	let depth = 0;
	let index = open;

	while (index < source.length) {
		const character = source[index];

		if (QUOTES.includes(character)) {
			const end = textEnd(source, index);

			row += source.slice(index, end);
			index = end;
			continue;
		}

		const afterComment = commentEnd(source, index);

		if (afterComment > index) {
			index = afterComment;
			continue;
		}

		index += 1;

		if (/\s/.test(character)) {
			continue;
		}

		if (OPENING.includes(character)) {
			depth += 1;
		}

		if (CLOSING.includes(character)) {
			depth -= 1;
			row = row.replace(/,$/, '');
		}

		if (depth === 0) {
			rows.push(row);

			return { rows: rows.filter((written) => written.length > 0), end: index };
		}

		const opensTable = depth === 1 && OPENING.includes(character);
		const betweenRows = depth === 1 && character === ',';

		if (betweenRows) {
			rows.push(row);
			row = '';
		}

		if (!opensTable && !betweenRows) {
			row += character;
		}
	}

	return { rows: [], end: index };
}

/**
 * @param source The source of a spec file.
 * @returns Every case its `it.each` tables declare: the title of the table, then the row the case runs.
 */
function tableCases(source: string): string[] {
	const cases: string[] = [];

	for (const match of source.matchAll(/\bit\.each\(\s*\[/g)) {
		const open = (match.index ?? 0) + match[0].length - 1;
		const table = tableRows(source, open);
		const title = /^\s*\)\(\s*'((?:[^'\\]|\\.)*)'/.exec(source.slice(table.end));

		if (title === null) {
			continue;
		}

		for (const row of table.rows) {
			cases.push(`${title[1]} ${row}`);
		}
	}

	return cases;
}

/**
 * @param ruleSource The source of the rule evaluator's suite.
 * @param replaySource The source of the suite that replays it.
 * @returns The cases of the rule evaluator's suite, each row of a table counting as a case, that the other suite
 * does not replay.
 */
function casesNotReplayed(ruleSource: string, replaySource: string): string[] {
	const replayed = new Set([...caseTitles(replaySource), ...tableCases(replaySource)]);
	const ruleCases = [...caseTitles(ruleSource), ...tableCases(ruleSource)];

	return ruleCases.filter((title) => !replayed.has(REPLAYED_AS.get(title) ?? title));
}

describe('the condition evaluator, against the rule evaluator', () => {
	it('replays every case of the rule evaluator suite, so a case added there fails here until it is replayed', () => {
		const ruleSource = readFileSync(RULE_EVALUATOR_SUITE, 'utf8');

		expect(caseTitles(ruleSource).length).toBeGreaterThan(30);
		expect(tableCases(ruleSource).length).toBeGreaterThanOrEqual(3);
		expect(casesNotReplayed(ruleSource, readFileSync(__filename, 'utf8'))).toEqual([]);
	});

	it('reads the rule evaluator suite as an input of the utils tests, so a change there runs this file again', () => {
		const workspaceRoot = join(__dirname, '..', '..', '..', '..', '..');
		const project = JSON.parse(readFileSync(join(workspaceRoot, 'packages', 'utils', 'project.json'), 'utf8')) as {
			targets: { test: { inputs?: string[] } };
		};
		const workspace = JSON.parse(readFileSync(join(workspaceRoot, 'nx.json'), 'utf8')) as {
			targetDefaults: Record<string, { inputs?: string[] }>;
		};
		const defaults = workspace.targetDefaults['@nx/jest:jest'].inputs ?? [];

		expect(defaults.length).toBeGreaterThan(0);
		expect(project.targets.test.inputs).toEqual([
			...defaults,
			'{workspaceRoot}/packages/core/src/lib/rule/rule.evaluator.spec.ts'
		]);
	});

	it('counts each row of a table as a case, however its rows are wrapped', () => {
		const ruleSource = [
			'it.each([',
			"\t['a modifier group', '(?-i:c|c)+', 'MODIFIER'], // the first shape",
			"\t['a new shape', 'a])(b', 'NEW']",
			"])('refuses %s, as the write path does: %s', () => undefined);"
		].join('\n');
		const replaySource = [
			'it.each([',
			'\t[',
			"\t\t'a modifier group',",
			"\t\t'(?-i:c|c)+',",
			"\t\t'MODIFIER'",
			'\t]',
			"])('refuses %s, as the write path does: %s', () => undefined);"
		].join('\n');

		expect(casesNotReplayed(ruleSource, replaySource)).toEqual([
			"refuses %s, as the write path does: %s ['a new shape','a])(b','NEW']"
		]);
		expect(casesNotReplayed(replaySource, ruleSource)).toEqual([]);
	});

	it('knows every operator and value type of the rule contracts, and no other', () => {
		expect([...CONDITION_OPERATORS].sort()).toEqual(Object.values(RuleOperator).sort());
		expect([...CONDITION_VALUE_TYPES].sort()).toEqual(Object.values(RuleValueType).sort());
	});

	describe('resolveConditionPath', () => {
		it('walks an own-property path and reports a value that is present but null', () => {
			expect(
				resolveConditionPath({ customer: { groups: { code: 'WHOLESALE' } } }, 'customer.groups.code')
			).toEqual({
				resolved: true,
				value: 'WHOLESALE'
			});
			expect(resolveConditionPath({ a: null }, 'a')).toEqual({ resolved: true, value: null });
		});

		it('reports a missing path rather than throwing', () => {
			expect(resolveConditionPath({ customer: {} }, 'customer.groups')).toEqual({ resolved: false });
			expect(resolveConditionPath({ customer: null }, 'customer.groups.id')).toEqual({ resolved: false });
			expect(resolveConditionPath(undefined, 'a')).toEqual({ resolved: false });
			expect(resolveConditionPath({ a: 'text' }, 'a.b')).toEqual({ resolved: false });
			expect(resolveConditionPath({ a: 1 }, '')).toEqual({ resolved: false });
		});

		it('never reads the prototype chain, because a path is authored and a context is live', () => {
			expect(resolveConditionPath({}, 'constructor.name')).toEqual({ resolved: false });
			expect(resolveConditionPath({}, 'toString')).toEqual({ resolved: false });
			expect(resolveConditionPath({ customer: {} }, 'customer.constructor')).toEqual({ resolved: false });
		});
	});

	describe('matchesCondition', () => {
		it('reads a condition against the context it is given', () => {
			expect(matchesCondition(rule({ attribute: 'sku', value: 'WIDGET-A' }), { sku: 'WIDGET-A' })).toBe(true);
			expect(matchesCondition(rule({ attribute: 'sku', value: 'WIDGET-A' }), { sku: 'WIDGET-B' })).toBe(false);
		});

		it('treats an unknown field as no match, and names it instead of answering silently', () => {
			expect(
				matchesCondition(rule({ attribute: 'customer.groups.code', value: 'WHOLESALE' }), {
					customer: { groups: { code: 'WHOLESALE' } }
				})
			).toBe(true);

			const trace = { unresolvedAttributes: [] as string[], coercionFailures: [] as string[] };

			expect(
				matchesCondition(
					rule({ attribute: 'customer.groups.code', value: 'WHOLESALE' }),
					{ customer: {} },
					trace
				)
			).toBe(false);
			expect(trace.unresolvedAttributes).toEqual(['customer.groups.code']);
		});

		it('does not let a negation turn an unknown field into a match', () => {
			expect(
				matchesCondition(
					rule({ attribute: 'customer.id', operator: RuleOperator.IS_NULL, value: null, isNegated: true }),
					{}
				)
			).toBe(false);
			expect(matchesCondition(rule({ attribute: 'code', value: 'A', isNegated: true }), { code: 'B' })).toBe(
				true
			);
			expect(matchesCondition(rule({ attribute: 'code', value: 'A', isNegated: true }), {})).toBe(false);
		});

		it('coerces the attribute and the operand to the type the rule compares in', () => {
			expect(
				matchesCondition(
					rule({
						attribute: 'quantity',
						operator: RuleOperator.GTE,
						value: 6,
						valueType: RuleValueType.NUMBER
					}),
					{ quantity: '6' }
				)
			).toBe(true);
			expect(
				matchesCondition(rule({ attribute: 'exempt', value: true, valueType: RuleValueType.BOOLEAN }), {
					exempt: 'true'
				})
			).toBe(true);
			expect(
				matchesCondition(rule({ attribute: 'exempt', value: false, valueType: RuleValueType.BOOLEAN }), {
					exempt: 0
				})
			).toBe(true);
			expect(
				matchesCondition(rule({ attribute: 'country', value: 'us', valueType: RuleValueType.ENUM }), {
					country: 'US'
				})
			).toBe(true);
			expect(
				matchesCondition(
					rule({
						attribute: 'placed_at',
						operator: RuleOperator.GT,
						value: '2026-01-01T00:00:00Z',
						valueType: RuleValueType.DATE
					}),
					{ placed_at: '2026-01-02T00:00:00Z' }
				)
			).toBe(true);
		});

		it('compares money as an exact decimal, never through a double', () => {
			expect(
				matchesCondition(rule({ attribute: 'total', value: '100.000000', valueType: RuleValueType.DECIMAL }), {
					total: '100'
				})
			).toBe(true);
			expect(
				matchesCondition(
					rule({
						attribute: 'total',
						operator: RuleOperator.GT,
						value: '99999999999999.999998',
						valueType: RuleValueType.DECIMAL
					}),
					{ total: '99999999999999.999999' }
				)
			).toBe(true);
			expect(
				matchesCondition(
					rule({
						attribute: 'total',
						operator: RuleOperator.GT,
						value: '0.3',
						valueType: RuleValueType.DECIMAL
					}),
					{ total: '0.1' }
				)
			).toBe(false);
		});

		it('refuses a value that cannot be coerced rather than widening the rule set', () => {
			const trace = { unresolvedAttributes: [] as string[], coercionFailures: [] as string[] };

			expect(
				matchesCondition(
					rule({
						attribute: 'total',
						operator: RuleOperator.GT,
						value: '10',
						valueType: RuleValueType.DECIMAL
					}),
					{ total: 'not-a-number' },
					trace
				)
			).toBe(false);
			expect(trace.coercionFailures).toEqual(['total']);
			expect(
				matchesCondition(
					rule({
						attribute: 'total',
						operator: RuleOperator.GT,
						value: '10',
						valueType: RuleValueType.DECIMAL,
						isNegated: true
					}),
					{ total: 'nope' }
				)
			).toBe(false);
		});

		it('reports an operator this build does not know instead of ignoring it', () => {
			const trace = { unresolvedAttributes: [] as string[], coercionFailures: [] as string[] };

			expect(
				matchesCondition(
					rule({ attribute: 'a', operator: 'WHAT' as RuleOperator, value: 'a' }),
					{ a: 'a' },
					trace
				)
			).toBe(false);
			expect(trace.coercionFailures).toEqual(['a']);
		});

		it('treats IS_NULL as "nothing is there", not as "the column is null"', () => {
			const isNull = rule({ attribute: 'a', operator: RuleOperator.IS_NULL, value: null });

			expect(matchesCondition(isNull, { a: null })).toBe(true);
			expect(matchesCondition(isNull, { a: '' })).toBe(true);
			expect(matchesCondition(isNull, { a: [] })).toBe(true);
			expect(matchesCondition(isNull, { a: false })).toBe(false);
			expect(matchesCondition(isNull, { a: 0 })).toBe(false);
			expect(matchesCondition(isNull, {})).toBe(false);
		});

		it('anchors MATCHES, because a rule states that the attribute matches the pattern', () => {
			const postal = rule({
				attribute: 'postal_code',
				operator: RuleOperator.MATCHES,
				value: '[MK][0-9][A-Z] ?[0-9][A-Z][0-9]'
			});

			expect(matchesCondition(postal, { postal_code: 'M5V 2T6' })).toBe(true);
			expect(matchesCondition(postal, { postal_code: 'XM5V 2T6' })).toBe(false);
			expect(matchesCondition(postal, { postal_code: 'M5V 2T6X' })).toBe(false);
		});

		it('makes an unusable pattern a reported failure rather than a thrown exception', () => {
			const trace = { unresolvedAttributes: [] as string[], coercionFailures: [] as string[] };
			const told = jest.fn();

			expect(
				matchesCondition(
					rule({ attribute: 'code', operator: RuleOperator.MATCHES, value: '(' }),
					{ code: 'A' },
					trace,
					{
						onRefusedPattern: told
					}
				)
			).toBe(false);
			expect(trace.coercionFailures).toEqual(['code']);
			expect(told).toHaveBeenCalledTimes(1);
		});

		describe('a stored pattern the write path would have refused', () => {
			let told: jest.Mock;
			let runs: jest.SpyInstance;

			beforeEach(() => {
				told = jest.fn();
				runs = jest.spyOn(RegExp.prototype, 'test');
			});

			afterEach(() => {
				runs.mockRestore();
			});

			/** @returns The compiled patterns the evaluator ran, by their source. */
			const patternsRun = (): string[] => runs.mock.contexts.map((context) => (context as RegExp).source);

			it('does not match, records why, and never runs the pattern', () => {
				const pattern = '(a|a)+';
				const hostile = rule({ attribute: 'sku', operator: RuleOperator.MATCHES, value: pattern });
				const trace = { unresolvedAttributes: [] as string[], coercionFailures: [] as string[] };

				expect(new RegExp(`^(?:${pattern})$`).test('aaaa')).toBe(true);
				runs.mockClear();

				expect(matchesCondition(hostile, { sku: 'aaaa' }, trace, { onRefusedPattern: told })).toBe(false);
				expect(trace.coercionFailures).toEqual(['sku']);
				expect(patternsRun()).not.toContain(`^(?:${pattern})$`);
				expect(matchesCondition({ ...hostile, isNegated: true }, { sku: 'aaaa' })).toBe(false);
			});

			it('tells the caller once per pattern, naming the reason', () => {
				const hostile = rule({ attribute: 'sku', operator: RuleOperator.MATCHES, value: '((b+))+' });

				matchesCondition(hostile, { sku: 'bbb' }, undefined, { onRefusedPattern: told });
				matchesCondition(hostile, { sku: 'bbbb' }, undefined, { onRefusedPattern: told });
				conditionSetMatches([hostile], { sku: 'b' }, { onRefusedPattern: told });

				expect(told).toHaveBeenCalledTimes(1);
				expect(told.mock.calls[0][1].reason).toBe('STAR_HEIGHT');
				expect(told.mock.calls[0][0]).toBe('((b+))+');
			});

			it('still runs a pattern the analysis accepts', () => {
				const postal = rule({
					attribute: 'postal_code',
					operator: RuleOperator.MATCHES,
					value: '\\d{5}(?:-\\d{4})?'
				});

				expect(
					matchesCondition(postal, { postal_code: '90210-1234' }, undefined, { onRefusedPattern: told })
				).toBe(true);
				expect(
					matchesCondition(postal, { postal_code: '90210-12' }, undefined, { onRefusedPattern: told })
				).toBe(false);
				expect(patternsRun()).toContain('^(?:\\d{5}(?:-\\d{4})?)$');
				expect(told).not.toHaveBeenCalled();
			});

			it.each([
				['a modifier group', '(?-i:c|c)+', 'cccc', 'MODIFIER'],
				['an exact repetition behind a sliding pair', '.*.*c{3}x', 'cccx', 'SLIDING_REPETITION'],
				[
					'a lookaround a loop runs again on every repetition',
					'(?:(?=[^!]{3})[^!])*!',
					'!',
					'SCANNING_LOOKAROUND'
				]
			])('refuses %s, as the write path does: %s', (_shape, pattern, subject, reason) => {
				const hostile = rule({ attribute: 'sku', operator: RuleOperator.MATCHES, value: pattern });

				expect(new RegExp(`^(?:${pattern})$`).test(subject)).toBe(true);
				runs.mockClear();

				expect(matchesCondition(hostile, { sku: subject }, undefined, { onRefusedPattern: told })).toBe(false);
				expect(patternsRun()).not.toContain(`^(?:${pattern})$`);
				expect(told).toHaveBeenCalledTimes(1);
				expect(told.mock.calls[0][1].reason).toBe(reason);
			});

			it('reads the pattern as the rule engine compiles it, without the `i` flag', () => {
				const cased = rule({ attribute: 'code', operator: RuleOperator.MATCHES, value: '(?:a|A)+' });

				expect(matchesCondition(cased, { code: 'aAa' }, undefined, { onRefusedPattern: told })).toBe(true);
				expect(told).not.toHaveBeenCalled();
			});
		});

		it('does not run MATCHES over a subject longer than the cap, and says it could not', () => {
			const word = rule({ attribute: 'note', operator: RuleOperator.MATCHES, value: '[a-z]+' });
			const trace = { unresolvedAttributes: [] as string[], coercionFailures: [] as string[] };

			expect(matchesCondition(word, { note: 'a'.repeat(RULE_MAX_MATCH_INPUT) })).toBe(true);
			expect(matchesCondition(word, { note: 'a'.repeat(RULE_MAX_MATCH_INPUT + 1) }, trace)).toBe(false);
			expect(trace.coercionFailures).toEqual(['note']);
			expect(matchesCondition({ ...word, isNegated: true }, { note: 'a'.repeat(RULE_MAX_MATCH_INPUT + 1) })).toBe(
				false
			);
		});

		it('reads CONTAINS over a string, a collection and a JSON attribute', () => {
			const contains = (attribute: string, value: RuleOperand) =>
				rule({ attribute, operator: RuleOperator.CONTAINS, value });

			expect(matchesCondition(contains('email', '+wholesale'), { email: 'buyer+wholesale@example.test' })).toBe(
				true
			);
			expect(matchesCondition(contains('tags', 'sale'), { tags: ['new', 'sale'] })).toBe(true);
			expect(matchesCondition(contains('flags', 'vip'), { flags: { tier: 'vip' } })).toBe(true);
			expect(matchesCondition(contains('tags', 'clearance'), { tags: ['new', 'sale'] })).toBe(false);
		});

		it('treats a scalar attribute as a member of the operand set, and an array as an intersection', () => {
			expect(
				matchesCondition(rule({ attribute: 'code', operator: RuleOperator.IN, value: ['A', 'B'] }), {
					code: 'B'
				})
			).toBe(true);
			expect(
				matchesCondition(rule({ attribute: 'codes', operator: RuleOperator.IN, value: ['Z', 'B'] }), {
					codes: ['A', 'B']
				})
			).toBe(true);
			expect(
				matchesCondition(rule({ attribute: 'codes', operator: RuleOperator.NOT_IN, value: ['Z'] }), {
					codes: ['A', 'B']
				})
			).toBe(true);
			expect(
				matchesCondition(rule({ attribute: 'code', operator: RuleOperator.IN, value: [] }), { code: 'A' })
			).toBe(false);
		});

		it('makes NEQ the negation of EQ rather than a second implementation of it', () => {
			const context: RuleEvaluationContext = { code: 'B' };

			expect(matchesCondition(rule({ attribute: 'code', operator: RuleOperator.NEQ, value: 'A' }), context)).toBe(
				matchesCondition(
					rule({ attribute: 'code', operator: RuleOperator.EQ, value: 'A', isNegated: true }),
					context
				)
			);
			expect(
				matchesCondition(rule({ attribute: 'code', operator: RuleOperator.NOT_IN, value: ['A'] }), context)
			).toBe(
				matchesCondition(
					rule({ attribute: 'code', operator: RuleOperator.IN, value: ['A'], isNegated: true }),
					context
				)
			);
		});

		it('keeps BETWEEN inclusive on both ends', () => {
			const between = rule({
				attribute: 'quantity',
				operator: RuleOperator.BETWEEN,
				value: [6, 11],
				valueType: RuleValueType.NUMBER
			});

			expect(matchesCondition(between, { quantity: 6 })).toBe(true);
			expect(matchesCondition(between, { quantity: 11 })).toBe(true);
			expect(matchesCondition(between, { quantity: 12 })).toBe(false);
			expect(matchesCondition(between, { quantity: 5 })).toBe(false);
			expect(
				matchesCondition(
					rule({
						attribute: 'quantity',
						operator: RuleOperator.BETWEEN,
						value: [6],
						valueType: RuleValueType.NUMBER
					}),
					{ quantity: 6 }
				)
			).toBe(false);
		});
	});

	describe('evaluateConditionSet', () => {
		/** The worked example the pricing specification states in words: two AND-ed conditions OR a third. */
		const workedExample = [
			rule({ id: 'r1', groupIndex: 0, attribute: 'customer.groups.code', value: 'WHOLESALE' }),
			rule({ id: 'r2', groupIndex: 0, attribute: 'shipping_address.country_code', value: 'CA' }),
			rule({
				id: 'r3',
				groupIndex: 1,
				attribute: 'customer.total_spent',
				operator: RuleOperator.GTE,
				value: '5000.000000',
				valueType: RuleValueType.DECIMAL
			})
		];

		it('treats an empty condition set as no restriction at all', () => {
			expect(evaluateConditionSet([], {})).toEqual({
				matched: true,
				matchedRules: [],
				failedRules: [],
				unresolvedAttributes: [],
				coercionFailures: []
			});
			expect(conditionSetMatches(undefined, {})).toBe(true);
			expect(conditionSetMatches(null, {})).toBe(true);
		});

		it('ANDs the rules of one group and ORs the groups', () => {
			expect(
				conditionSetMatches(workedExample, {
					customer: { groups: { code: 'WHOLESALE' } },
					shipping_address: { country_code: 'CA' }
				})
			).toBe(true);
			expect(
				conditionSetMatches(workedExample, {
					customer: { groups: { code: 'WHOLESALE' } },
					shipping_address: { country_code: 'US' }
				})
			).toBe(false);
			expect(conditionSetMatches(workedExample, { customer: { total_spent: '5000' } })).toBe(true);
			expect(conditionSetMatches(workedExample, { customer: { total_spent: '4999.999999' } })).toBe(false);
			expect(conditionSetMatches(workedExample, {})).toBe(false);
		});

		it('does not require group indices to be contiguous or to start at zero', () => {
			expect(
				conditionSetMatches(
					[
						rule({ attribute: 'a', value: 'no' }),
						rule({ groupIndex: 7, attribute: 'b', operator: RuleOperator.IS_NULL, value: null })
					],
					{ b: null }
				)
			).toBe(true);
		});

		it('ignores a deactivated rule, because a disabled rule must not restrict anything', () => {
			expect(conditionSetMatches([rule({ attribute: 'code', value: 'A', isActive: false })], {})).toBe(true);
			expect(
				conditionSetMatches(
					[rule({ attribute: 'code', value: 'A', isActive: false })],
					{},
					{ includeInactive: true }
				)
			).toBe(false);
		});

		it('records what matched and what did not, in group then priority order', () => {
			const trace = evaluateConditionSet(
				[
					rule({ id: 'b', groupIndex: 0, priority: 2, attribute: 'b', value: 'yes' }),
					rule({ id: 'a', groupIndex: 0, priority: 1, attribute: 'a', value: 'yes' }),
					rule({ id: 'c', groupIndex: 1, attribute: 'c', value: 'no' })
				],
				{ a: 'yes', b: 'no', c: 'no' }
			);

			expect(trace.matchedRules).toEqual(['a', 'c']);
			expect(trace.failedRules).toEqual(['b']);
			expect(trace.matched).toBe(true);
		});

		it('lets priority order the trace without changing the verdict, because AND is commutative', () => {
			const context = { a: 'no', b: 'no' };
			const first = evaluateConditionSet(
				[
					rule({ id: 'b', priority: 2, attribute: 'b', value: 'yes' }),
					rule({ id: 'a', priority: 1, attribute: 'a', value: 'yes' })
				],
				context
			);
			const swapped = evaluateConditionSet(
				[
					rule({ id: 'b', priority: 1, attribute: 'b', value: 'yes' }),
					rule({ id: 'a', priority: 2, attribute: 'a', value: 'yes' })
				],
				context
			);

			expect(first.failedRules).toEqual(['a', 'b']);
			expect(swapped.failedRules).toEqual(['b', 'a']);
			expect(first.matched).toBe(false);
			expect(swapped.matched).toBe(false);
		});

		it('keeps evaluating the remaining groups after one has already matched', () => {
			const trace = evaluateConditionSet(
				[
					rule({ id: 'hit', groupIndex: 0, attribute: 'code', value: 'A' }),
					rule({ id: 'later', groupIndex: 1, attribute: 'missing.path', value: 'A' })
				],
				{ code: 'A' }
			);

			expect(trace.matched).toBe(true);
			expect(trace.matchedRules).toEqual(['hit']);
			expect(trace.failedRules).toEqual(['later']);
			expect(trace.unresolvedAttributes).toEqual(['missing.path']);
		});

		it('names a rule by its id when it has one and by its attribute otherwise', () => {
			const trace = evaluateConditionSet(
				[
					rule({ id: 'r1', attribute: 'a', value: 'yes' }),
					rule({ id: undefined, attribute: 'b', value: 'yes' })
				],
				{ a: 'yes', b: 'no' }
			);

			expect(trace.matchedRules).toEqual(['r1']);
			expect(trace.failedRules).toEqual(['b']);
		});

		it('treats an incomplete rule row as a failure rather than as absent', () => {
			expect(conditionSetMatches([undefined as unknown as IRule], {})).toBe(true);
			expect(conditionSetMatches([rule({ attribute: '', value: 'A' })], {})).toBe(false);
		});
	});

	// Rule rows trim a text before they compare it and a formula compares it as it is, so the formula trims too.
	describe('a yes-or-no formula written for the same condition', () => {
		const schema = FormulaTypes.record({
			customer: FormulaTypes.record({
				groups: FormulaTypes.record({ code: FormulaTypes.text }),
				total_spent: FormulaTypes.number
			}),
			shipping_address: FormulaTypes.record({ country_code: FormulaTypes.text })
		});
		const compiled = compileFormula(
			'(trim(customer.groups.code) = "WHOLESALE" and trim(shipping_address.country_code) = "CA") or customer.total_spent >= 5000',
			{ schema }
		);
		const workedExample = [
			rule({ groupIndex: 0, attribute: 'customer.groups.code', value: 'WHOLESALE' }),
			rule({ groupIndex: 0, attribute: 'shipping_address.country_code', value: 'CA' }),
			rule({
				groupIndex: 1,
				attribute: 'customer.total_spent',
				operator: RuleOperator.GTE,
				value: '5000.000000',
				valueType: RuleValueType.DECIMAL
			})
		];

		it.each([
			[{ customer: { groups: { code: 'WHOLESALE' } }, shipping_address: { country_code: 'CA' } }],
			[{ customer: { groups: { code: 'WHOLESALE' } }, shipping_address: { country_code: 'US' } }],
			[{ customer: { total_spent: '5000' } }],
			[{ customer: { total_spent: '4999.999999' } }],
			[
				{
					customer: { groups: { code: ' WHOLESALE ' }, total_spent: '0' },
					shipping_address: { country_code: 'CA ' }
				}
			],
			[{}]
		])('reaches the verdict of the rule rows on %j', (context: Record<string, unknown>) => {
			if (compiled.ok === false) {
				throw new Error(JSON.stringify(compiled.errors));
			}

			const formula = evaluateFormulaCondition(compiled.value.ast, context, { schema });

			expect(formula.matched).toBe(conditionSetMatches(workedExample, context));
		});
	});
});

import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as ts from 'typescript';
import { PatternRejection } from '../pattern-safety';
import {
	ConditionTrace,
	IConditionRow,
	conditionSetMatches,
	evaluateConditionSet,
	evaluateFormulaCondition,
	matchesCondition
} from './condition-evaluator';
import { FormulaErrorCode } from './formula-error';
import { FormulaTypes } from './formula-type';
import { compileFormula } from './type-checker';
import { FormulaNode } from './formula-ast';

/**
 * @param overrides What the row changes from an `EQ` text row on `x`.
 * @returns The row.
 */
function row(overrides: Partial<IConditionRow> = {}): IConditionRow {
	return { attribute: 'x', operator: 'EQ', value: 'y', valueType: 'STRING', ...overrides };
}

/** @returns An empty trace. */
function emptyTrace(): ConditionTrace {
	return { unresolvedAttributes: [], coercionFailures: [] };
}

describe('matchesCondition', () => {
	it('orders numbers exactly, at both ends of each operator', () => {
		const at = (operator: string, value: unknown) =>
			matchesCondition(row({ attribute: 'total', operator, value, valueType: 'DECIMAL' }), { total: '10.50' });

		expect([at('GT', '10.5'), at('GTE', '10.5'), at('LT', '10.5'), at('LTE', '10.5')]).toEqual([
			false,
			true,
			false,
			true
		]);
		expect([at('GT', 10.49), at('LT', '10.51')]).toEqual([true, true]);
	});

	it('compares dates as instants, with BETWEEN inclusive', () => {
		const placed = row({
			attribute: 'placed_at',
			operator: 'BETWEEN',
			value: ['2026-11-01', '2026-11-30T23:59:59Z'],
			valueType: 'DATE'
		});

		expect(matchesCondition(placed, { placed_at: new Date('2026-11-01T00:00:00Z') })).toBe(true);
		expect(matchesCondition(placed, { placed_at: Date.UTC(2026, 11, 1) })).toBe(false);
		expect(matchesCondition(placed, { placed_at: 'not a date' })).toBe(false);
	});

	it('reads enum values whatever their letter case, and texts trimmed but in their case', () => {
		expect(
			matchesCondition(row({ attribute: 'country', operator: 'IN', value: ['ca', 'us'], valueType: 'ENUM' }), {
				country: ' US '
			})
		).toBe(true);
		expect(matchesCondition(row({ attribute: 'name', value: 'Acme' }), { name: ' Acme ' })).toBe(true);
		expect(matchesCondition(row({ attribute: 'name', value: 'acme' }), { name: 'Acme' })).toBe(false);
	});

	it('reads a row without a value type as text, and an unknown value type as text too', () => {
		expect(matchesCondition({ attribute: 'code', operator: 'EQ', value: 7 }, { code: '7' })).toBe(true);
		expect(matchesCondition(row({ attribute: 'code', value: 7, valueType: 'LATER' }), { code: '7' })).toBe(true);
	});

	it('finds a decimal operand as its text in a text attribute, as the rule evaluator does', () => {
		expect(
			matchesCondition(row({ attribute: 'note', operator: 'CONTAINS', value: '5.0', valueType: 'DECIMAL' }), {
				note: 'order 5 units'
			})
		).toBe(true);
	});

	it('refuses an operand list where a single operand is expected', () => {
		const trace = emptyTrace();

		expect(
			matchesCondition(row({ attribute: 'n', operator: 'GT', value: [1], valueType: 'NUMBER' }), { n: 2 }, trace)
		).toBe(false);
		expect(matchesCondition(row({ attribute: 'n', operator: 'CONTAINS', value: ['a'] }), { n: 'a' }, trace)).toBe(
			false
		);
		expect(trace.coercionFailures).toEqual(['n', 'n']);
	});

	it('tests ENDS_WITH as written and refuses a value that is not a text', () => {
		expect(
			matchesCondition(row({ attribute: 'email', operator: 'ENDS_WITH', value: '@example.com' }), {
				email: 'marie@example.com'
			})
		).toBe(true);
		expect(
			matchesCondition(row({ attribute: 'email', operator: 'ENDS_WITH', value: '@EXAMPLE.COM' }), {
				email: 'marie@example.com'
			})
		).toBe(false);
		expect(matchesCondition(row({ attribute: 'email', operator: 'STARTS_WITH', value: 1 }), { email: '1a' })).toBe(
			false
		);
	});

	it('keeps a refusal for the first caller that asks about it', () => {
		const told = jest.fn();
		const unclosed = row({ attribute: 'code', operator: 'MATCHES', value: '((' });

		expect(matchesCondition(unclosed, { code: 'a' })).toBe(false);
		expect(matchesCondition(unclosed, { code: 'a' }, undefined, { onRefusedPattern: told })).toBe(false);
		expect(matchesCondition(unclosed, { code: 'a' }, undefined, { onRefusedPattern: told })).toBe(false);
		expect(told).toHaveBeenCalledTimes(1);
		expect(told.mock.calls[0]).toEqual([
			'((',
			expect.objectContaining({ safe: false, reason: PatternRejection.SYNTAX })
		]);
	});

	it('tells who asks about a refused pattern once, with the reason, and never runs it', () => {
		const told = jest.fn();
		const runs = jest.spyOn(RegExp.prototype, 'test');

		try {
			const hostile = row({ attribute: 'sku', operator: 'MATCHES', value: '(c|c)+x' });

			expect(matchesCondition(hostile, { sku: 'ccx' }, undefined, { onRefusedPattern: told })).toBe(false);
			expect(matchesCondition(hostile, { sku: 'cx' }, undefined, { onRefusedPattern: told })).toBe(false);
			expect(told).toHaveBeenCalledTimes(1);
			expect(told.mock.calls[0][0]).toBe('(c|c)+x');
			expect(told.mock.calls[0][1]).toMatchObject({
				safe: false,
				reason: PatternRejection.AMBIGUOUS_ALTERNATION
			});
			expect(runs.mock.contexts.map((context) => (context as RegExp).source)).not.toContain('^(?:(c|c)+x)$');
		} finally {
			runs.mockRestore();
		}
	});
});

/**
 * What a Node process in a given time zone decides about a date and time written without an offset. Jest gives a
 * spec file its own copy of `process.env`, which the engine never reads, so the zone is set on a separate process
 * that loads the evaluator compiled to plain JavaScript.
 */
const ZONE_PROBE = `
const { matchesCondition } = require(process.env.FORMULA_CONDITIONS);
const nine = { attribute: 'at', operator: 'EQ', value: '2026-01-15T09:00:00Z', valueType: 'DATE' };
const midnight = { attribute: 'on', operator: 'EQ', value: '2026-01-15', valueType: 'DATE' };
process.stdout.write(JSON.stringify({
	zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
	native: Date.parse('2026-01-15T09:00:00'),
	withoutOffset: matchesCondition(nine, { at: '2026-01-15T09:00:00' }),
	withFraction: matchesCondition(nine, { at: '2026-01-15T09:00:00.000' }),
	withOffset: matchesCondition(nine, { at: '2026-01-15T04:00:00-05:00' }),
	dateOnly: matchesCondition(midnight, { on: '2026-01-15T00:00:00Z' })
}));
`;

/**
 * @param directory Where to write the module.
 * @returns The path of the condition evaluator, compiled with the files it imports.
 */
function compileForNode(directory: string): string {
	const sources = readdirSync(__dirname)
		.filter((file) => file.endsWith('.ts') && !file.endsWith('.spec.ts'))
		.map((file): [string, string] => [join(__dirname, file), join(directory, 'formula', file)]);

	for (const shared of ['pattern-safety.ts', 'pattern-screen.ts']) {
		sources.push([join(__dirname, '..', shared), join(directory, shared)]);
	}

	mkdirSync(join(directory, 'formula'));

	for (const [source, target] of sources) {
		const compiled = ts.transpileModule(readFileSync(source, 'utf8'), {
			compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
		});

		writeFileSync(target.replace(/\.ts$/, '.js'), compiled.outputText);
	}

	return join(directory, 'formula', 'condition-evaluator.js');
}

describe('a date and time written without an offset', () => {
	let directory: string;
	let conditions: string;

	beforeAll(() => {
		directory = mkdtempSync(join(tmpdir(), 'formula-conditions-'));
		conditions = compileForNode(directory);
	});

	afterAll(() => {
		rmSync(directory, { recursive: true, force: true });
	});

	it.each([
		['America/New_York', Date.UTC(2026, 0, 15, 14)],
		['Asia/Tokyo', Date.UTC(2026, 0, 15, 0)],
		['UTC', Date.UTC(2026, 0, 15, 9)]
	])('is read in UTC on a device in %s, where the engine reads it in local time', (zone, localNine) => {
		const probe = spawnSync(process.execPath, ['-e', ZONE_PROBE], {
			encoding: 'utf8',
			env: { ...process.env, NODE_OPTIONS: '', TZ: zone, FORMULA_CONDITIONS: conditions }
		});

		expect(probe.stderr).toBe('');
		expect(JSON.parse(probe.stdout)).toEqual({
			zone,
			native: localNine,
			withoutOffset: true,
			withFraction: true,
			withOffset: true,
			dateOnly: true
		});
	});
});

describe('evaluateConditionSet', () => {
	it('counts a group index that is not a number as group 0', () => {
		const rows = [
			row({ id: 'a', attribute: 'a', value: 'yes', groupIndex: '1' as unknown as number }),
			row({ id: 'b', attribute: 'b', value: 'yes' })
		];

		expect(evaluateConditionSet(rows, { a: 'yes', b: 'no' }).matched).toBe(false);
	});

	it('evaluates deactivated rows only when asked', () => {
		const inactive = [row({ attribute: 'code', value: 'A', isActive: false })];

		expect(conditionSetMatches(inactive, { code: 'B' })).toBe(true);
		expect(conditionSetMatches(inactive, { code: 'B' }, { includeInactive: true })).toBe(false);
	});
});

describe('evaluateFormulaCondition', () => {
	const schema = FormulaTypes.record({ discount: FormulaTypes.number, reason: FormulaTypes.text });

	/**
	 * @param source A formula.
	 * @returns Its tree.
	 */
	function ast(source: string): FormulaNode {
		const compiled = compileFormula(source, { schema });

		if (compiled.ok === false) {
			throw new Error(JSON.stringify(compiled.errors));
		}

		return compiled.value.ast;
	}

	it('matches only when the formula is true', () => {
		const required = ast('discount > 10% and is_blank(reason)');

		expect(evaluateFormulaCondition(required, { discount: '0.12' }, { schema })).toEqual({ matched: true });
		expect(evaluateFormulaCondition(required, { discount: '0.12', reason: 'Loyal customer' }, { schema })).toEqual({
			matched: false
		});
	});

	it('does not match an empty result, so an empty field never satisfies a condition by accident', () => {
		expect(evaluateFormulaCondition(ast('not (discount > 0.1)'), {}, { schema })).toEqual({ matched: false });
	});

	it('does not match a formula that stops, and says why', () => {
		const outcome = evaluateFormulaCondition(ast('1 / discount > 1'), { discount: 0 }, { schema });

		expect(outcome.matched).toBe(false);
		expect(outcome.error).toMatchObject({ code: FormulaErrorCode.DIVISION_BY_ZERO });
	});

	it('does not match a formula that is not yes or no', () => {
		expect(evaluateFormulaCondition(ast('discount'), { discount: 1 }, { schema })).toEqual({
			matched: false,
			error: {
				code: FormulaErrorCode.TYPE_MISMATCH,
				message: 'A condition must be a yes-or-no value, not a number.',
				position: { start: 0, end: 8 }
			}
		});
	});
});

describe('the formula module', () => {
	/**
	 * @param text The source of a file.
	 * @returns Every module it loads, as the compiler reads them: imports, side-effect imports, re-exports,
	 * `require` calls and dynamic imports.
	 */
	function moduleSpecifiers(text: string): string[] {
		return ts.preProcessFile(text, true, true).importedFiles.map((file) => file.fileName);
	}

	/**
	 * @param text A TypeScript source.
	 * @returns The JavaScript it runs as: an import of types alone is gone, as it is from a bundle.
	 */
	function withoutTypes(text: string): string {
		return ts.transpileModule(text, {
			compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
		}).outputText;
	}

	it('finds a side-effect import and a require as well as an import with names', () => {
		const source = "import 'node:fs';\nimport { a } from './a';\nexport * from \"./b\";\nconst c = require('c');";

		expect(moduleSpecifiers(source)).toEqual(['node:fs', './a', './b', 'c']);
	});

	it('counts no import of types, which a bundle never loads', () => {
		const source = "import type { A } from 'types';\nexport type { B } from 'types';\nexport * from './b';";

		expect(moduleSpecifiers(withoutTypes(source))).toEqual(['./b']);
	});

	it('imports nothing a browser lacks: only its own files and the shared pattern screen', () => {
		const sources = readdirSync(__dirname).filter((file) => file.endsWith('.ts') && !file.endsWith('.spec.ts'));
		const allowed = /^(\.\/[\w.-]+|\.\.\/pattern-safety|\.\.\/pattern-screen)$/;

		for (const file of sources) {
			const text = readFileSync(join(__dirname, file), 'utf8');
			const loaded = moduleSpecifiers(withoutTypes(text)).filter((specifier) => !allowed.test(specifier));

			expect([file, loaded]).toEqual([file, []]);
			expect([file, /\bprocess\.|\bBuffer\b/.test(text)]).toEqual([file, false]);
		}

		for (const shared of ['pattern-safety.ts', 'pattern-screen.ts']) {
			const text = readFileSync(join(__dirname, '..', shared), 'utf8');
			const loaded = moduleSpecifiers(text).filter((specifier) => !specifier.startsWith('./'));

			expect([shared, loaded]).toEqual([shared, []]);
		}
	});
});

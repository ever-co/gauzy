import * as contracts from '../index';
import {
	FORMULA_FUNCTION_FAMILIES,
	FormulaErrorCode,
	FormulaFunctionName,
	FormulaNode,
	FormulaOutcome,
	FormulaPlainValue,
	FormulaType
} from './formula.model';

describe('formula contracts', () => {
	it('is exported by the package', () => {
		expect(contracts.FormulaErrorCode).toBe(FormulaErrorCode);
		expect(contracts.FORMULA_FUNCTION_FAMILIES).toBe(FORMULA_FUNCTION_FAMILIES);
	});

	it('names each error by its own code', () => {
		const codes = Object.entries(FormulaErrorCode);

		expect(codes.every(([key, value]) => key === value)).toBe(true);
	});

	it('lists each function once, in lower case, the way the language matches names', () => {
		const names: FormulaFunctionName[] = Object.values(FORMULA_FUNCTION_FAMILIES).flat();

		expect(new Set(names).size).toBe(names.length);
		for (const name of names) {
			expect(name).toMatch(/^[a-z][a-z_]*$/);
		}
		// @ts-expect-error the catalogue holds no such function
		const unknown: FormulaFunctionName = 'fetch';

		expect(names).not.toContain(unknown);
	});

	it('types a parsed formula, its type and its result as data that survives JSON', () => {
		const ast: FormulaNode = {
			kind: 'binary',
			operator: '*',
			position: { start: 0, end: 14 },
			left: { kind: 'path', segments: ['amount'], position: { start: 0, end: 6 } },
			right: { kind: 'number', digits: '1.19', percent: false, position: { start: 9, end: 13 } }
		};
		const type: FormulaType = { kind: 'record', fields: { amount: { kind: 'number' } } };
		const computed: FormulaOutcome<FormulaPlainValue> = { ok: true, value: '119.00' };
		const failed: FormulaOutcome<FormulaPlainValue> = {
			ok: false,
			errors: [
				{
					code: FormulaErrorCode.UNKNOWN_FIELD,
					message: 'There is no field "total"',
					position: { start: 0, end: 5 },
					path: 'total'
				}
			]
		};

		for (const document of [ast, type, computed, failed]) {
			expect(JSON.parse(JSON.stringify(document))).toEqual(document);
		}
	});
});

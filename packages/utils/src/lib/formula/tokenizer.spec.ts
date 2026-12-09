import { FORMULA_MAX_LENGTH } from './formula.constants';
import { FormulaErrorCode, FormulaOutcome, IFormulaError } from './formula-error';
import { FormulaTokenKind, IFormulaToken, tokenizeFormula } from './tokenizer';

/**
 * @param outcome A tokenizer outcome expected to succeed.
 * @returns The kind and text of each token.
 */
function tokensOf(outcome: FormulaOutcome<IFormulaToken[]>): Array<[FormulaTokenKind, string]> {
	if (outcome.ok === false) {
		throw new Error(`Expected tokens, got ${JSON.stringify(outcome.errors)}`);
	}

	return outcome.value.map((token) => [token.kind, token.text]);
}

/**
 * @param outcome A tokenizer outcome expected to fail.
 * @returns Its one error.
 */
function errorOf(outcome: FormulaOutcome<IFormulaToken[]>): IFormulaError {
	if (outcome.ok === true) {
		throw new Error('Expected an error, got tokens');
	}

	return outcome.errors[0];
}

describe('tokenizeFormula', () => {
	it('reads numbers, percents, words, texts and punctuation, ending with END', () => {
		expect(tokensOf(tokenizeFormula('round(total * 10%, 0.05) & "x"'))).toEqual([
			[FormulaTokenKind.WORD, 'round'],
			[FormulaTokenKind.OPEN_PAREN, '('],
			[FormulaTokenKind.WORD, 'total'],
			[FormulaTokenKind.OPERATOR, '*'],
			[FormulaTokenKind.PERCENT, '10'],
			[FormulaTokenKind.COMMA, ','],
			[FormulaTokenKind.NUMBER, '0.05'],
			[FormulaTokenKind.CLOSE_PAREN, ')'],
			[FormulaTokenKind.OPERATOR, '&'],
			[FormulaTokenKind.TEXT, 'x'],
			[FormulaTokenKind.END, '']
		]);
	});

	it('reads every operator, the two-character ones before their first character', () => {
		expect(tokensOf(tokenizeFormula('+ - * / & = != < <= > >='))).toEqual([
			...['+', '-', '*', '/', '&', '=', '!=', '<', '<=', '>', '>='].map(
				(operator): [FormulaTokenKind, string] => [FormulaTokenKind.OPERATOR, operator]
			),
			[FormulaTokenKind.END, '']
		]);
	});

	it('reads a dotted path as words and dots, and a dot no digit follows as a dot', () => {
		expect(tokensOf(tokenizeFormula('customer.region_2'))).toEqual([
			[FormulaTokenKind.WORD, 'customer'],
			[FormulaTokenKind.DOT, '.'],
			[FormulaTokenKind.WORD, 'region_2'],
			[FormulaTokenKind.END, '']
		]);
		expect(tokensOf(tokenizeFormula('1.'))).toEqual([
			[FormulaTokenKind.NUMBER, '1'],
			[FormulaTokenKind.DOT, '.'],
			[FormulaTokenKind.END, '']
		]);
	});

	it('records where each token is, end exclusive', () => {
		const outcome = tokenizeFormula('  a <= 10');

		expect(outcome.ok && outcome.value.map((token) => token.position)).toEqual([
			{ start: 2, end: 3 },
			{ start: 4, end: 6 },
			{ start: 7, end: 9 },
			{ start: 9, end: 9 }
		]);
	});

	it('resolves the escapes of a text and keeps everything else as written', () => {
		expect(tokensOf(tokenizeFormula('"say \\"hi\\"\\n\\tback\\\\ slash"'))).toEqual([
			[FormulaTokenKind.TEXT, 'say "hi"\n\tback\\ slash'],
			[FormulaTokenKind.END, '']
		]);
		expect(tokensOf(tokenizeFormula('""'))).toEqual([
			[FormulaTokenKind.TEXT, ''],
			[FormulaTokenKind.END, '']
		]);
	});

	it('reads an empty formula as END alone', () => {
		expect(tokensOf(tokenizeFormula(' \n\t '))).toEqual([[FormulaTokenKind.END, '']]);
	});

	it('refuses a text that is never closed, from its opening quote', () => {
		expect(errorOf(tokenizeFormula('a & "open'))).toEqual({
			code: FormulaErrorCode.UNTERMINATED_TEXT,
			message: 'A text is opened with " and never closed.',
			position: { start: 4, end: 9 }
		});
	});

	it('refuses an escape that means nothing', () => {
		expect(errorOf(tokenizeFormula('"a\\qb"'))).toMatchObject({
			code: FormulaErrorCode.INVALID_ESCAPE,
			position: { start: 2, end: 4 }
		});
		expect(errorOf(tokenizeFormula('"a\\'))).toMatchObject({ code: FormulaErrorCode.INVALID_ESCAPE });
	});

	it('refuses a character the language does not use, saying what to write instead', () => {
		expect(errorOf(tokenizeFormula("region = 'North'"))).toEqual({
			code: FormulaErrorCode.UNEXPECTED_CHARACTER,
			message: 'Text is written between double quotes, like "North".',
			position: { start: 9, end: 10 }
		});
		expect(errorOf(tokenizeFormula('!done')).message).toBe(
			'Write "not" to negate a condition, or "!=" to compare.'
		);
		expect(errorOf(tokenizeFormula('a # b'))).toMatchObject({
			code: FormulaErrorCode.UNEXPECTED_CHARACTER,
			message: 'The character "#" cannot be used in a formula.',
			position: { start: 2, end: 3 }
		});
	});

	it('refuses a formula longer than the limit and accepts one at the limit', () => {
		expect(tokenizeFormula('1'.repeat(FORMULA_MAX_LENGTH)).ok).toBe(true);
		expect(errorOf(tokenizeFormula('1'.repeat(FORMULA_MAX_LENGTH + 1)))).toEqual({
			code: FormulaErrorCode.FORMULA_TOO_LONG,
			message: 'A formula has at most 2000 characters; this one has 2001.',
			position: { start: 2000, end: 2001 }
		});
	});
});

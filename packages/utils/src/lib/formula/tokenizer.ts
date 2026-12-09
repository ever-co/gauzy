import { FORMULA_MAX_LENGTH } from './formula.constants';
import {
	FormulaErrorCode,
	FormulaOutcome,
	IFormulaPosition,
	formulaError,
	formulaFailure,
	formulaSuccess
} from './formula-error';

/**
 * The kinds of token a formula is read into.
 */
export enum FormulaTokenKind {
	/** Digits, with an optional fraction: `12`, `12.50`. */
	NUMBER = 'NUMBER',
	/** A number written with a percent sign: `10%`. The token text is the number without the sign. */
	PERCENT = 'PERCENT',
	/** A text between double quotes. The token text is the text with its escapes resolved. */
	TEXT = 'TEXT',
	/** A name: a field, a function or a keyword such as `and`. */
	WORD = 'WORD',
	/** `+ - * / & = != < <= > >=` */
	OPERATOR = 'OPERATOR',
	OPEN_PAREN = 'OPEN_PAREN',
	CLOSE_PAREN = 'CLOSE_PAREN',
	COMMA = 'COMMA',
	DOT = 'DOT',
	/** Always the last token, placed at the end of the text. */
	END = 'END'
}

/**
 * One token of a formula.
 */
export interface IFormulaToken {
	kind: FormulaTokenKind;

	/** What the token stands for; see {@link FormulaTokenKind} for numbers and texts. */
	text: string;

	position: IFormulaPosition;
}

/** A token read from the text, or a stretch of white space that yields none, and where reading goes on. */
interface IScannedToken {
	token?: IFormulaToken;
	next: number;
}

/** Operators of two characters, tried before the single-character ones. */
const TWO_CHARACTER_OPERATORS: readonly string[] = ['!=', '<=', '>='];

/** Operators of one character. */
const ONE_CHARACTER_OPERATORS: readonly string[] = ['+', '-', '*', '/', '&', '=', '<', '>'];

/** Punctuation that is a token of its own. */
const PUNCTUATION: Readonly<Record<string, FormulaTokenKind>> = {
	'(': FormulaTokenKind.OPEN_PAREN,
	')': FormulaTokenKind.CLOSE_PAREN,
	',': FormulaTokenKind.COMMA,
	'.': FormulaTokenKind.DOT
};

/** The characters that separate tokens. */
const WHITESPACE: readonly string[] = [' ', '\t', '\n', '\r'];

/** What a backslash inside a text stands for, by the character after it. */
const TEXT_ESCAPES: Readonly<Record<string, string>> = {
	'"': '"',
	'\\': '\\',
	n: '\n',
	t: '\t'
};

/**
 * @param character One character.
 * @returns True for a decimal digit.
 */
function isDigit(character: string): boolean {
	return character >= '0' && character <= '9';
}

/**
 * @param character One character.
 * @returns True for a character a name may start with: an ASCII letter or an underscore.
 */
function isWordStart(character: string): boolean {
	const lowerCase = character >= 'a' && character <= 'z';
	const upperCase = character >= 'A' && character <= 'Z';
	const underscore = character === '_';

	return lowerCase || upperCase || underscore;
}

/**
 * @param character One character.
 * @returns True for a character a name may continue with.
 */
function isWordPart(character: string): boolean {
	return isWordStart(character) || isDigit(character);
}

/**
 * @param character One character.
 * @returns True for white space between tokens.
 */
function isWhitespace(character: string): boolean {
	return WHITESPACE.includes(character);
}

/**
 * @param source The formula.
 * @param offset Where a run of characters starts.
 * @param belongs Whether a character belongs to the run.
 * @returns Where the run ends.
 */
function endOfRun(source: string, offset: number, belongs: (character: string) => boolean): number {
	let end = offset;

	while (end < source.length && belongs(source[end])) {
		end += 1;
	}

	return end;
}

/**
 * @param source The formula.
 * @param start Where the number starts.
 * @returns The number or percent token. A dot that no digit follows is left for the next token.
 */
function scanNumber(source: string, start: number): IScannedToken {
	let end = endOfRun(source, start, isDigit);
	const hasFraction = source[end] === '.' && isDigit(source[end + 1] ?? '');

	if (hasFraction) {
		end = endOfRun(source, end + 1, isDigit);
	}

	const text = source.slice(start, end);

	if (source[end] === '%') {
		return { token: { kind: FormulaTokenKind.PERCENT, text, position: { start, end: end + 1 } }, next: end + 1 };
	}

	return { token: { kind: FormulaTokenKind.NUMBER, text, position: { start, end } }, next: end };
}

/**
 * @param source The formula.
 * @param start Where the name starts.
 * @returns The word token.
 */
function scanWord(source: string, start: number): IScannedToken {
	const end = endOfRun(source, start, isWordPart);

	return {
		token: { kind: FormulaTokenKind.WORD, text: source.slice(start, end), position: { start, end } },
		next: end
	};
}

/**
 * @param source The formula.
 * @param start Where the opening double quote is.
 * @returns The text token, or why the text cannot be read.
 */
function scanText(source: string, start: number): FormulaOutcome<IScannedToken> {
	let text = '';
	let offset = start + 1;

	while (offset < source.length) {
		const character = source[offset];

		if (character === '"') {
			const position = { start, end: offset + 1 };

			return formulaSuccess({ token: { kind: FormulaTokenKind.TEXT, text, position }, next: offset + 1 });
		}

		if (character === '\\') {
			const escaped = source[offset + 1] ?? '';

			if (!Object.prototype.hasOwnProperty.call(TEXT_ESCAPES, escaped)) {
				return formulaFailure(
					formulaError(
						FormulaErrorCode.INVALID_ESCAPE,
						'A backslash in a text can only be followed by ", \\, n or t.',
						{ start: offset, end: offset + 1 + escaped.length }
					)
				);
			}

			text += TEXT_ESCAPES[escaped];
			offset += 2;
			continue;
		}

		text += character;
		offset += 1;
	}

	return formulaFailure(
		formulaError(FormulaErrorCode.UNTERMINATED_TEXT, 'A text is opened with " and never closed.', {
			start,
			end: source.length
		})
	);
}

/**
 * @param character The character that cannot be read.
 * @returns The sentence that tells the author what to write instead.
 */
function describeUnexpectedCharacter(character: string): string {
	if (character === "'") {
		return 'Text is written between double quotes, like "North".';
	}

	if (character === '!') {
		return 'Write "not" to negate a condition, or "!=" to compare.';
	}

	return `The character "${character}" cannot be used in a formula.`;
}

/**
 * @param source The formula.
 * @param start Where the symbol starts.
 * @returns The operator or punctuation token, or why the character cannot be read.
 */
function scanSymbol(source: string, start: number): FormulaOutcome<IScannedToken> {
	const pair = source.slice(start, start + 2);

	if (TWO_CHARACTER_OPERATORS.includes(pair)) {
		const position = { start, end: start + 2 };

		return formulaSuccess({ token: { kind: FormulaTokenKind.OPERATOR, text: pair, position }, next: start + 2 });
	}

	const character = source[start];
	const position = { start, end: start + 1 };

	if (ONE_CHARACTER_OPERATORS.includes(character)) {
		return formulaSuccess({
			token: { kind: FormulaTokenKind.OPERATOR, text: character, position },
			next: start + 1
		});
	}

	if (Object.prototype.hasOwnProperty.call(PUNCTUATION, character)) {
		return formulaSuccess({ token: { kind: PUNCTUATION[character], text: character, position }, next: start + 1 });
	}

	return formulaFailure(
		formulaError(FormulaErrorCode.UNEXPECTED_CHARACTER, describeUnexpectedCharacter(character), position)
	);
}

/**
 * @param source The formula.
 * @param offset Where the next token, or white space, starts.
 * @returns What was read there, or why it cannot be read.
 */
function scanToken(source: string, offset: number): FormulaOutcome<IScannedToken> {
	const character = source[offset];

	if (isWhitespace(character)) {
		return formulaSuccess({ next: endOfRun(source, offset, isWhitespace) });
	}

	if (isDigit(character)) {
		return formulaSuccess(scanNumber(source, offset));
	}

	if (isWordStart(character)) {
		return formulaSuccess(scanWord(source, offset));
	}

	if (character === '"') {
		return scanText(source, offset);
	}

	return scanSymbol(source, offset);
}

/**
 * Reads a formula into tokens.
 *
 * @param source The formula as its author wrote it.
 * @returns The tokens, ending with an `END` token, or the first error: a formula longer than
 * {@link FORMULA_MAX_LENGTH}, a character the language does not use, or a text that is not closed.
 */
export function tokenizeFormula(source: string): FormulaOutcome<IFormulaToken[]> {
	if (source.length > FORMULA_MAX_LENGTH) {
		return formulaFailure(
			formulaError(
				FormulaErrorCode.FORMULA_TOO_LONG,
				`A formula has at most ${FORMULA_MAX_LENGTH} characters; this one has ${source.length}.`,
				{ start: FORMULA_MAX_LENGTH, end: source.length }
			)
		);
	}

	const tokens: IFormulaToken[] = [];
	let offset = 0;

	while (offset < source.length) {
		const scanned = scanToken(source, offset);

		if (scanned.ok === false) {
			return scanned;
		}

		if (scanned.value.token) {
			tokens.push(scanned.value.token);
		}

		offset = scanned.value.next;
	}

	tokens.push({ kind: FormulaTokenKind.END, text: '', position: { start: source.length, end: source.length } });

	return formulaSuccess(tokens);
}

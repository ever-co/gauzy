import type {
	FormulaErrorCode as FormulaContractErrorCode,
	IFormulaError,
	IFormulaFailure,
	IFormulaFault,
	IFormulaPosition,
	IFormulaSuccess
} from '@gauzy/contracts';

/** What a step of the language returns, declared in `@gauzy/contracts`: an API answer or an SDK names it there. */
export type { IFormulaError, IFormulaFailure, IFormulaFault, IFormulaPosition, IFormulaSuccess };
export type { FormulaOutcome } from '@gauzy/contracts';

/** The codes the contracts document, stated here as well: the language loads nothing but its own files. */
export const FormulaErrorCode = {
	FORMULA_TOO_LONG: 'FORMULA_TOO_LONG',
	UNEXPECTED_CHARACTER: 'UNEXPECTED_CHARACTER',
	UNTERMINATED_TEXT: 'UNTERMINATED_TEXT',
	INVALID_ESCAPE: 'INVALID_ESCAPE',
	EMPTY_FORMULA: 'EMPTY_FORMULA',
	UNEXPECTED_TOKEN: 'UNEXPECTED_TOKEN',
	FORMULA_TOO_DEEP: 'FORMULA_TOO_DEEP',
	CHAINED_COMPARISON: 'CHAINED_COMPARISON',
	NUMBER_OUT_OF_RANGE: 'NUMBER_OUT_OF_RANGE',
	UNKNOWN_FIELD: 'UNKNOWN_FIELD',
	UNKNOWN_FUNCTION: 'UNKNOWN_FUNCTION',
	ARGUMENT_COUNT: 'ARGUMENT_COUNT',
	TYPE_MISMATCH: 'TYPE_MISMATCH',
	DIVISION_BY_ZERO: 'DIVISION_BY_ZERO',
	NUMBER_OVERFLOW: 'NUMBER_OVERFLOW',
	TEXT_TOO_LONG: 'TEXT_TOO_LONG',
	INVALID_FIELD_VALUE: 'INVALID_FIELD_VALUE',
	INVALID_DATE: 'INVALID_DATE',
	INVALID_ARGUMENT: 'INVALID_ARGUMENT',
	STEP_BUDGET_EXCEEDED: 'STEP_BUDGET_EXCEEDED',
	FUNCTION_FAILED: 'FUNCTION_FAILED'
} as const satisfies { readonly [Code in FormulaContractErrorCode]: Code };

/** Why a formula was refused or could not be computed. */
export type FormulaErrorCode = FormulaContractErrorCode;

/**
 * @param value The value the step produced.
 * @returns The successful outcome.
 */
export function formulaSuccess<T>(value: T): IFormulaSuccess<T> {
	return { ok: true, value };
}

/**
 * @param error The reason the step stopped.
 * @returns The failed outcome carrying that one reason.
 */
export function formulaFailure(error: IFormulaError): IFormulaFailure {
	return { ok: false, errors: [error] };
}

/**
 * @param code Why the step stopped.
 * @param message A plain sentence saying what is wrong.
 * @param position The part of the formula the error is about.
 * @returns The error.
 */
export function formulaError(code: FormulaErrorCode, message: string, position: IFormulaPosition): IFormulaError {
	return { code, message, position };
}

/**
 * @param code Why the value could not be computed.
 * @param message A plain sentence saying what is wrong.
 * @returns The fault.
 */
export function formulaFault(code: FormulaErrorCode, message: string): IFormulaFault {
	return { code, message };
}

/** Every code a fault may carry. */
const FORMULA_ERROR_CODES: ReadonlySet<string> = new Set(Object.values(FormulaErrorCode));

/**
 * @param value A computed value, or the fault that took its place.
 * @returns True for the fault: a code of {@link FormulaErrorCode} and a message, read as properties so that a fault
 * built by a class, with getters, is one too. No value of the language carries a `code`.
 */
export function isFormulaFault(value: unknown): value is IFormulaFault {
	if (value === null || typeof value !== 'object') {
		return false;
	}

	const candidate = value as Partial<Record<keyof IFormulaFault, unknown>>;
	const knownCode = typeof candidate.code === 'string' && FORMULA_ERROR_CODES.has(candidate.code);

	return knownCode && typeof candidate.message === 'string';
}

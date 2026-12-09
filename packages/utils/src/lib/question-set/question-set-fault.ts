import type { IQuestionSetConditionError, IQuestionSetFault, QuestionSetFaultCode } from '@gauzy/contracts';
import { IFormulaError } from '../formula';

/**
 * @param code Why the definition or the answers were refused.
 * @param message A plain sentence saying what is wrong.
 * @param path Where, as a dotted path.
 * @param questionKey The question the fault is about, when it is about one.
 * @returns The fault.
 */
export function questionSetFault(
	code: QuestionSetFaultCode,
	message: string,
	path: string,
	questionKey?: string
): IQuestionSetFault {
	if (questionKey === undefined) {
		return { code, message, path };
	}

	return { code, message, path, questionKey };
}

/**
 * @param error An error of the formula language.
 * @returns The error as plain data, which a response carries as it is.
 */
function conditionErrorOf(error: IFormulaError): IQuestionSetConditionError {
	const position = { start: error.position.start, end: error.position.end };

	if (error.path === undefined) {
		return { code: error.code, message: error.message, position };
	}

	return { code: error.code, message: error.message, position, path: error.path };
}

/**
 * @param code `INVALID_CONDITION` or `CONDITION_FAILED`.
 * @param message A plain sentence saying what is wrong.
 * @param path Where the condition is, as a dotted path.
 * @param error Why the formula language refused the condition or could not decide it.
 * @param questionKey The question the condition belongs to, when it belongs to one.
 * @returns The fault, carrying the formula language's error.
 */
export function conditionFault(
	code: QuestionSetFaultCode,
	message: string,
	path: string,
	error: IFormulaError,
	questionKey?: string
): IQuestionSetFault {
	return { ...questionSetFault(code, message, path, questionKey), conditionError: conditionErrorOf(error) };
}

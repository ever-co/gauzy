import { IFormulaFault } from './formula-error';
import { FormulaType } from './formula-type';
import { FormulaValue } from './formula-value';

/**
 * Why the arguments of a call do not fit its function.
 */
export interface IFormulaArgumentMismatch {
	/** The index of the argument at fault, or null when the arguments do not fit together and the call is at fault. */
	argument: number | null;

	/** A plain sentence saying what the function needs there. */
	message: string;
}

/**
 * What the type checker knows of a function: how many arguments it takes and the type of its result.
 */
export interface IFormulaFunctionSignature {
	/** The name a formula calls it by, in lower case. */
	name: string;

	minArguments: number;
	maxArguments: number;

	/**
	 * @param argumentTypes The types of the arguments of one call, their count already checked.
	 * @returns The type of the result, or why the arguments do not fit.
	 */
	resultType(argumentTypes: readonly FormulaType[]): FormulaType | IFormulaArgumentMismatch;
}

/** Functions by name. */
export type FormulaFunctionSignatures = ReadonlyMap<string, IFormulaFunctionSignature>;

/**
 * What a function may use besides its arguments.
 */
export interface IFormulaCallContext {
	/** Today, as days since 1970-01-01. */
	readonly today: number;

	/**
	 * Takes steps from the evaluation's budget. A function that walks a list spends one step per row, and one that
	 * reads or writes text one step per `FORMULA_TEXT_CHARACTERS_PER_STEP` characters (`spendTextSteps`), so neither
	 * a list nor a text can make a formula run longer than its budget.
	 *
	 * @param steps The steps to take.
	 * @returns The fault once the budget is spent, otherwise null.
	 */
	spend(steps: number): IFormulaFault | null;
}

/**
 * A function whose arguments are computed before it is called.
 */
export interface IFormulaEagerFunction extends IFormulaFunctionSignature {
	lazy?: false;

	/**
	 * True when the function reads empty arguments itself. Otherwise an empty argument makes the result empty and the
	 * function is not called: an empty value leaves a calculation empty rather than counting as zero.
	 */
	acceptsEmpty?: boolean;

	/**
	 * @param values The computed arguments, of the types the signature accepted.
	 * @param context Today and the step budget.
	 * @returns The result, or why it cannot be computed. A function never throws for a value it cannot use; if it
	 * throws all the same, the evaluator stops with a `FUNCTION_FAILED` error at the call rather than letting the
	 * exception reach its caller.
	 */
	evaluate(values: readonly FormulaValue[], context: IFormulaCallContext): FormulaValue | IFormulaFault;
}

/** One argument of a lazy function, computed when the function asks for it. */
export type FormulaArgument = () => FormulaValue | IFormulaFault;

/**
 * A function that decides which of its arguments to compute, as `if` computes only the branch it takes.
 */
export interface IFormulaLazyFunction extends IFormulaFunctionSignature {
	lazy: true;

	/**
	 * @param args The arguments, each computed when called. A fault an argument returns is returned as it is.
	 * @param context Today and the step budget.
	 * @returns The result, or why it cannot be computed. As for an eager function, an exception it throws becomes a
	 * `FUNCTION_FAILED` error at the call.
	 */
	evaluate(args: readonly FormulaArgument[], context: IFormulaCallContext): FormulaValue | IFormulaFault;
}

/** A function of the catalogue. */
export type FormulaFunction = IFormulaEagerFunction | IFormulaLazyFunction;

/** The functions a formula may call, by lower-case name; a catalogue reads its functions and never changes them. */
export type FormulaFunctions = ReadonlyMap<string, Readonly<FormulaFunction>>;

/**
 * @param signature A function.
 * @returns How many arguments it takes, said plainly: "2", "at least 2", "1 to 2".
 */
export function describeFormulaArity(signature: IFormulaFunctionSignature): string {
	if (signature.minArguments === signature.maxArguments) {
		return `${signature.minArguments}`;
	}

	if (signature.maxArguments === Number.POSITIVE_INFINITY) {
		return `at least ${signature.minArguments}`;
	}

	return `${signature.minArguments} to ${signature.maxArguments}`;
}

/**
 * @param signature A function.
 * @returns "value" when the count a message names is exactly one, as in "takes 1 value" or "at least 1 value".
 */
function valuesWord(signature: IFormulaFunctionSignature): string {
	const fromOne = signature.minArguments === 1;
	const noRange = signature.maxArguments === 1 || signature.maxArguments === Number.POSITIVE_INFINITY;

	if (fromOne && noRange) {
		return 'value';
	}

	return 'values';
}

/**
 * @param signature A function.
 * @param count The number of arguments of a call.
 * @returns The sentence refusing the call, or null when the function takes that many.
 */
export function formulaArityMismatch(signature: IFormulaFunctionSignature, count: number): string | null {
	const tooFew = count < signature.minArguments;
	const tooMany = count > signature.maxArguments;

	if (tooFew || tooMany) {
		return `${signature.name} takes ${describeFormulaArity(signature)} ${valuesWord(signature)}; here it is given ${count}.`;
	}

	return null;
}

/**
 * @param result What a signature returned.
 * @returns True when it is a mismatch rather than a type, its `argument` read as a property so that a mismatch built
 * by a class, with getters, is one too. No type carries an `argument`.
 */
export function isFormulaArgumentMismatch(
	result: FormulaType | IFormulaArgumentMismatch
): result is IFormulaArgumentMismatch {
	return 'argument' in result;
}

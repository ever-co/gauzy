import { IFormulaPosition } from './formula-error';

/**
 * The parsed form of a formula.
 *
 * Every node is plain data, so a parsed formula can be stored, sent to the browser and compared as JSON.
 */

/** Operators written between two values, from the loosest to the tightest binding. */
export type FormulaBinaryOperator = 'or' | 'and' | '=' | '!=' | '<' | '<=' | '>' | '>=' | '&' | '+' | '-' | '*' | '/';

/** Operators written before one value. */
export type FormulaUnaryOperator = '-' | 'not';

/** What every node carries. */
interface IFormulaNodeBase {
	/** The part of the formula the node was read from. */
	position: IFormulaPosition;

	/**
	 * The part of the formula from the opening to the closing parenthesis, when the node was written between some. An
	 * error about the node itself points at `position`; a node around it spans the parentheses too.
	 */
	group?: IFormulaPosition;
}

/** A number as written: `12.50`, or `10%` with `percent` set. */
export interface IFormulaNumberNode extends IFormulaNodeBase {
	kind: 'number';

	/** The digits as written, without the percent sign. */
	digits: string;

	/** True when the number was written with a percent sign and stands for a hundredth of its digits. */
	percent: boolean;
}

/** A text between double quotes. */
export interface IFormulaTextNode extends IFormulaNodeBase {
	kind: 'text';
	value: string;
}

/** `true` or `false`. */
export interface IFormulaBooleanNode extends IFormulaNodeBase {
	kind: 'boolean';
	value: boolean;
}

/** `null`, the empty value. */
export interface IFormulaNullNode extends IFormulaNodeBase {
	kind: 'null';
}

/** A field, or a field of a referenced record or of a list's rows: `customer.region`. */
export interface IFormulaPathNode extends IFormulaNodeBase {
	kind: 'path';
	segments: string[];
}

/** A function call: `round(total, 0.05)`. */
export interface IFormulaCallNode extends IFormulaNodeBase {
	kind: 'call';

	/** The function name in lower case: names are matched whatever their letter case. */
	name: string;

	args: FormulaNode[];
}

/** An operator before one value: `-amount`, `not done`. */
export interface IFormulaUnaryNode extends IFormulaNodeBase {
	kind: 'unary';
	operator: FormulaUnaryOperator;
	operand: FormulaNode;
}

/** An operator between two values. */
export interface IFormulaBinaryNode extends IFormulaNodeBase {
	kind: 'binary';
	operator: FormulaBinaryOperator;
	left: FormulaNode;
	right: FormulaNode;
}

/** One node of a parsed formula. */
export type FormulaNode =
	| IFormulaNumberNode
	| IFormulaTextNode
	| IFormulaBooleanNode
	| IFormulaNullNode
	| IFormulaPathNode
	| IFormulaCallNode
	| IFormulaUnaryNode
	| IFormulaBinaryNode;

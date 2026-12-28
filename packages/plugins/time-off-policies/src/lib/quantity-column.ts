import { ColumnNumericTransformerPipe } from '@gauzy/core';

/** Days or hours, read as a number and rounded to two decimals before they are stored, which SQLite does not do. */
export const QUANTITY_COLUMN = {
	type: 'numeric' as const,
	precision: 10,
	scale: 2,
	transformer: new ColumnNumericTransformerPipe(2)
};

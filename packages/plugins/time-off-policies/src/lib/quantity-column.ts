import { ColumnNumericTransformerPipe } from '@gauzy/core';

/** Days or hours with two decimals, read as a number, like the columns of the core balance. */
export const QUANTITY_COLUMN = {
	type: 'numeric' as const,
	precision: 10,
	scale: 2,
	transformer: new ColumnNumericTransformerPipe()
};

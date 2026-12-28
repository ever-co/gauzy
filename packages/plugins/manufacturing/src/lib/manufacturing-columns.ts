import { ColumnDecimalStringTransformerPipe } from '@gauzy/core';

/** The options of a decimal column that is read and written digit for digit, as a decimal string. */
function decimalColumn(precision: number, scale: number) {
	return {
		type: 'numeric' as const,
		precision,
		scale,
		transformer: new ColumnDecimalStringTransformerPipe(precision, scale)
	};
}

/** A quantity, an amount of money or minutes. */
export const AMOUNT_COLUMN = decimalColumn(20, 6);

/** A rate of money, an exchange rate or a ratio. */
export const RATE_COLUMN = decimalColumn(20, 10);

/** A share out of 100. */
export const PERCENT_COLUMN = decimalColumn(9, 6);

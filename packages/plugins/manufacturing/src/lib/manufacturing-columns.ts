import { isMySQL } from '@gauzy/config';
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

/**
 * A text of ASCII characters only, as `asciiVarchar` of the migrations. Without it, a MySQL database built from the
 * entities (`DB_SYNCHRONIZE=true`) refuses an index on a long one, and the API does not start.
 */
export const ASCII_COLUMN = isMySQL() ? { charset: 'ascii', collation: 'ascii_bin' } : {};

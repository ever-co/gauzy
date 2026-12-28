import { ColumnDecimalStringTransformerPipe, ColumnNumericTransformerPipe } from '@gauzy/core';

/** The options of a decimal column that is read and written digit for digit, as a decimal string. */
function decimalColumn(precision: number, scale: number) {
	return {
		type: 'numeric' as const,
		precision,
		scale,
		transformer: new ColumnDecimalStringTransformerPipe(precision, scale)
	};
}

/** An amount of money, or a rate per hour. */
export const AMOUNT_COLUMN = decimalColumn(20, 6);

/** An exchange rate. */
export const EXCHANGE_RATE_COLUMN = decimalColumn(20, 10);

/** What a cost is multiplied by, for overtime. */
export const MULTIPLIER_COLUMN = decimalColumn(6, 3);

/** Planned hours. */
export const HOURS_COLUMN = decimalColumn(12, 2);

/** A share out of 100. */
export const PERCENT_COLUMN = decimalColumn(5, 2);

/** A total of seconds. PostgreSQL hands a `bigint` over as text; it is read as a number. */
export const TOTAL_SECONDS_COLUMN = {
	type: 'bigint' as const,
	default: 0,
	transformer: new ColumnNumericTransformerPipe()
};

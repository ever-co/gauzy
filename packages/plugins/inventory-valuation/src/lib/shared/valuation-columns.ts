import { ColumnDecimalStringTransformerPipe, MultiORMColumn } from '@gauzy/core';

interface IValuationColumnOptions {
	readonly nullable?: boolean;
}

/** `numeric(20,6)`: a quantity, a unit cost or a value, read and written as an exact decimal string. */
export function AmountColumn({ nullable = false }: IValuationColumnOptions = {}): PropertyDecorator {
	return MultiORMColumn({
		type: 'numeric',
		precision: 20,
		scale: 6,
		nullable,
		transformer: new ColumnDecimalStringTransformerPipe(20, 6)
	});
}

/** `numeric(20,10)`: an exchange rate, read and written as an exact decimal string. */
export function RateColumn({ nullable = false }: IValuationColumnOptions = {}): PropertyDecorator {
	return MultiORMColumn({
		type: 'numeric',
		precision: 20,
		scale: 10,
		nullable,
		transformer: new ColumnDecimalStringTransformerPipe(20, 10)
	});
}

/**
 * `bigint`: the order of the layers of one key at one business time, carried as text. PostgreSQL answers a 64-bit
 * integer as text and SQLite as a number; it reads as text from each. Nineteen digits hold the largest one.
 */
export function SequenceColumn({ nullable = false }: IValuationColumnOptions = {}): PropertyDecorator {
	return MultiORMColumn({
		type: 'bigint',
		nullable,
		transformer: new ColumnDecimalStringTransformerPipe(19, 0)
	});
}

/** A date and time. A nullable `Date` reflects as `Object`, which TypeORM refuses, so the type is stated. */
export function InstantColumn({ nullable = false }: IValuationColumnOptions = {}): PropertyDecorator {
	return MultiORMColumn({ type: Date, nullable });
}

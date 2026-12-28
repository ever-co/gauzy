import { Transform } from 'class-transformer';

/** An optional text a form cleared: spaces around it are dropped, and a blank one becomes null. */
export function BlankAsNull(): PropertyDecorator {
	return Transform(({ value }) => (typeof value === 'string' ? value.trim() || null : value));
}

/** A number a request may write as text, which is how GraphQL sends and answers a `Decimal`: `"0.5"` is 0.5. */
export function DecimalAsNumber(): PropertyDecorator {
	return Transform(({ value }) =>
		typeof value === 'string' && /^[+-]?\d+(\.\d+)?$/.test(value) ? Number(value) : value
	);
}

import { Transform } from 'class-transformer';

/** An optional text a form cleared: spaces around it are dropped, and a blank one becomes null. */
export function BlankAsNull(): PropertyDecorator {
	return Transform(({ value }) => (typeof value === 'string' ? value.trim() || null : value));
}

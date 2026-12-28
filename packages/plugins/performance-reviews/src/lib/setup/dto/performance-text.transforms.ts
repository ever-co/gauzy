import { TransformFnParams } from 'class-transformer';

/** Trims a text; any other value is left for the validators to refuse. */
export function trimmed({ value }: TransformFnParams): unknown {
	return typeof value === 'string' ? value.trim() : value;
}

/** Trims an optional text; an empty one is none. */
export function trimmedOrNull(params: TransformFnParams): unknown {
	const value = trimmed(params);
	return value === '' ? null : value;
}

/** Reads a yes or no from a query string; any other value is left for the validators to refuse. */
export function queriedBoolean({ value }: TransformFnParams): unknown {
	if (value === 'true') {
		return true;
	}
	return value === 'false' ? false : value;
}

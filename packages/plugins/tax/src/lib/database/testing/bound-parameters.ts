/** A `?` or a `$n` inside a string literal is text, not a placeholder. */
function withoutStringLiterals(sql: string): string {
	return sql.replace(/'(?:[^']|'')*'/g, "''");
}

/**
 * PostgreSQL binds `$n` by position: the statement must reference every position from 1 to the number of values
 * and no other, so `$1` and `$3` cannot take two values, while a `$1` written twice takes the same one.
 */
function postgresParameterMismatch(code: string, valueCount: number): string | null {
	const positions = new Set([...code.matchAll(/\$(\d+)/g)].map((match) => Number(match[1])));
	const valuePositions = Array.from({ length: valueCount }, (_value, index) => index + 1);
	const referencesEveryValue = valuePositions.every((position) => positions.has(position));
	const referencesNoOtherPosition = positions.size === valueCount;
	if (referencesEveryValue && referencesNoOtherPosition) {
		return null;
	}
	const referenced = [...positions].sort((left, right) => left - right).map((position) => `$${position}`);
	return `placeholders ${referenced.join(', ')} for ${valueCount} parameters`;
}

/** MySQL binds one value to each `?`, in order. */
function mysqlParameterMismatch(code: string, valueCount: number): string | null {
	const placeholders = (code.match(/\?/g) ?? []).length;
	if (placeholders === valueCount) {
		return null;
	}
	return `${placeholders} placeholders for ${valueCount} parameters`;
}

/**
 * Why the driver of this dialect would refuse to bind these parameters to this statement, as node-postgres and
 * mysql2 would, or null when it binds them.
 */
export function parameterMismatch(type: string, sql: string, parameters: readonly unknown[]): string | null {
	const code = withoutStringLiterals(sql);
	if (type === 'postgres') {
		return postgresParameterMismatch(code, parameters.length);
	}
	return mysqlParameterMismatch(code, parameters.length);
}

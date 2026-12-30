import { ExecutionContext } from '@nestjs/common';

/** How many names deep a request is looked into; one nested deeper counts as naming the relation. */
const LOOK_DEPTH = 64;

/** Whether the names on the way to a relation, outermost first, lead to the one looked for. */
export type IsRelationPath = (path: readonly string[]) => boolean;

/**
 * Whether an HTTP request names a relation, in its query or its body: as a dotted path (`relations[0]=tasks.project`),
 * a comma-separated one, a nested object (`relations[tasks][project]=true`), or either of them inside a JSON `data`
 * parameter. No record loads such a relation unless the request names it, so a request that does not is answered
 * untouched.
 *
 * It may answer true for a request that only filters on the relation: a caller of this then looks for nothing in vain.
 *
 * @param context - The request.
 * @param isRelationPath - Tells the relation by the names that lead to it, in any casing.
 */
export function requestNamesRelation(context: ExecutionContext, isRelationPath: IsRelationPath): boolean {
	if (context.getType() !== 'http') {
		return false;
	}
	const request = context.switchToHttp().getRequest<{ query?: unknown; body?: unknown }>();
	return namesRelation(request?.query, isRelationPath, []) || namesRelation(request?.body, isRelationPath, []);
}

function namesRelation(value: unknown, isRelationPath: IsRelationPath, path: readonly string[]): boolean {
	if (path.length > LOOK_DEPTH || isRelationPath(path)) {
		return true;
	}
	if (typeof value === 'string') {
		const decoded = decodedJson(value);
		if (decoded !== undefined) {
			return namesRelation(decoded, isRelationPath, path);
		}
		return value.split(',').some((name) => isRelationPath([...path, ...namesOf(name)]));
	}
	if (value === null || typeof value !== 'object' || Buffer.isBuffer(value)) {
		return false;
	}
	if (Array.isArray(value)) {
		return value.some((element) => namesRelation(element, isRelationPath, path));
	}
	return Object.entries(value).some(([key, element]) =>
		namesRelation(element, isRelationPath, [...path, ...namesOf(key)])
	);
}

/** The names of a dotted path. */
function namesOf(path: string): string[] {
	return path.split('.').map((name) => name.trim());
}

/** What a JSON object, list or text stands for, as a `data` parameter is decoded before the read; none for other text. */
function decodedJson(text: string): unknown {
	if (!/^\s*[{["]/.test(text)) {
		return undefined;
	}
	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
}

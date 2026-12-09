import { isCollaborationTool } from '../tools/collaboration/scopes';
import { hasPrivateArguments } from '../tools/tool-metadata';
import { sanitizeForLogging } from './error-utils';

/**
 * Whether a tool's arguments and answer stay out of the log: a collaboration tool carries people's messages and pages,
 * a tool with private arguments a secret such as a gift card's PIN.
 *
 * @param name The tool's name.
 */
export function hasPrivateContent(name: unknown): boolean {
	return isCollaborationTool(name) || hasPrivateArguments(name);
}

/**
 * What the log may hold of a tool call that failed. For a tool with private content only the tool and the kind of
 * error: its message can repeat what the call was given (a code, a PIN, a page), which no redaction by pattern can
 * tell from the rest. Any other failure is logged sanitized.
 *
 * @param name The tool's name.
 * @param error What the call threw.
 */
export function toolFailureForLog(name: unknown, error: unknown): unknown {
	if (!hasPrivateContent(name)) {
		return sanitizeForLogging(error);
	}
	return { tool: String(name), error: errorKindOf(error), message: '(not logged: private content)' };
}

/**
 * The kind of error, as the code names it: the error's class, never its `name` property, which a tool can set at run
 * time (from what the call was given, for instance) and which would then carry the private content into the log.
 *
 * @param error What the call threw.
 */
function errorKindOf(error: unknown): string {
	if (!(error instanceof Error)) {
		return typeof error;
	}
	const className = (error.constructor as { name?: unknown } | undefined)?.name;
	return typeof className === 'string' && className.length > 0 ? className : 'Error';
}

/**
 * What a transport may log of a JSON-RPC request that failed: a tool call as {@link toolFailureForLog} logs it, any
 * other method's error as it was.
 *
 * @param method The request's method.
 * @param params The request's parameters, which name the tool of a tool call.
 * @param error What handling the request threw.
 */
export function failureForLog(method: unknown, params: unknown, error: unknown): unknown {
	if (method !== 'tools/call') {
		return error;
	}
	const name = (params as Record<string, unknown> | undefined)?.['name'];
	return toolFailureForLog(name, error);
}

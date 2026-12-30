import { HttpException } from '@nestjs/common';
import {
	createSensitiveParameterMatcher,
	describeDatabaseError,
	IHttpErrorOccurrence,
	isDatabaseErrorPayload,
	REDACTED_VALUE,
	redactRequestUrl,
	safeMessageForDatabaseText
} from '@gauzy/core';
import { maskDeadLetterText } from '../dead-letters/dead-letter-mask';

/** The first 4 KB of a stack are kept. */
export const STACK_MAX_LENGTH = 4096;

/**
 * The longest message or frame the masking reads, and the most frame text it reads of one stack. The masking runs on
 * the request's own turn and some of its patterns slow down faster than the text grows, so a longer text is cut first.
 */
export const MASKED_TEXT_MAX_LENGTH = 4096;

/** A whitespace character. */
const SPACE = /\s/;

/** The longest error type, method, path, record type and record id the occurrence and group columns hold. */
const ERROR_TYPE_LENGTH = 128;
const METHOD_LENGTH = 16;
const PATH_LENGTH = 512;
const RECORD_TYPE_LENGTH = 64;

/** The type of an error that names none, or of a value thrown that is no error. */
const UNNAMED_ERROR_TYPE = 'Error';

/** A stack line that is a frame: `    at InvoiceService.find (…)`. */
const FRAME_LINE = /^\s+at\s/;

/** The `Type: message` head of a stack written as text. */
const STACK_HEAD = /^([A-Za-z_$][\w$.]{0,127}): ([\s\S]*)$/;

/** How the name of an error type ends: `TokenExpiredError`, `UnauthorizedException`. */
const ERROR_TYPE_ENDING = /(?:Error|Exception)$/;

/**
 * A JSON Web Token, wherever it stands in a text. It starts only where a run of token characters starts, so a long run
 * of `eyJ` is read once rather than again from each of them.
 */
const JWT = /(?<![\w-])eyJ[\w-]{4,}\.[\w-]{4,}\.[\w-]*/g;

/**
 * An email address, wherever it stands in a text. It starts only where a run of its local part's characters starts, so
 * a long run with no `@` is read once rather than again from each of its characters.
 */
const EMAIL = /(?<![\w.+-])[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;

/** A run of token characters long enough to be a key, a signature or a session id. */
const TOKEN_CANDIDATE = /[\w+=-]{24,}/g;

const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;

/** A route segment that names a record kind: letters, digits, `-` and `_`. */
const RECORD_KIND = /^[\w-]{1,64}$/;

/** A method as HTTP spells one. */
const METHOD = /^[A-Z]{1,16}$/;

const isSensitiveParameter = createSensitiveParameterMatcher();

/** An error as the log may keep it: its type, its message with every secret masked, and its frames. */
export interface IScrubbedError {
	readonly errorType: string;
	readonly message: string;
	readonly frames: readonly string[];
}

/** The facts of a request the log may keep. */
export interface IScrubbedRequest {
	readonly method: string | null;
	/** The route as declared, or the requested path redacted by the request log's rule when no route matched. */
	readonly path: string | null;
	/** The kind of the record the route names by its id, and that id. */
	readonly recordType: string | null;
	readonly recordId: string | null;
}

/** A record the route names: the kind before its id, and the id. */
interface IRecordLink {
	readonly recordType: string;
	readonly recordId: string;
}

/** A random-looking run of token characters: letters and digits mixed, and no id. */
function looksLikeToken(candidate: string): boolean {
	const hasDigit = /\d/.test(candidate);
	const hasLetter = /[a-z]/i.test(candidate);
	const isId = UUID.test(candidate);
	return hasDigit && hasLetter && !isId;
}

function maskToken(candidate: string): string {
	if (looksLikeToken(candidate)) {
		return REDACTED_VALUE;
	}
	return candidate;
}

/**
 * A text with every secret in it masked: tokens, email addresses, the credential of an authorization header, URLs that
 * carry credentials or a sensitive parameter, and the value of every `name=value` pair whose name marks a secret.
 *
 * @param text The text of a message or a frame.
 */
export function maskSecrets(text: string): string {
	const withoutTokens = text.replace(JWT, REDACTED_VALUE).replace(EMAIL, REDACTED_VALUE);
	const withoutKeys = withoutTokens.replace(TOKEN_CANDIDATE, maskToken);
	return maskDeadLetterText(withoutKeys) ?? '';
}

function bounded(value: string, length: number): string {
	return value.slice(0, length);
}

/**
 * The text the masking may read: the text, or its first `length` characters without the word the cut falls in, since
 * a secret cut short (`postgres://user:pa`) no longer reads as one and would be kept as it is.
 */
function maskableTextOf(text: string, length = MASKED_TEXT_MAX_LENGTH): string {
	if (text.length <= length) {
		return text;
	}
	let end = length;
	while (end > 0 && !SPACE.test(text[end])) {
		end -= 1;
	}
	return text.slice(0, end);
}

function isError(value: unknown): value is Error {
	return value instanceof Error;
}

/** The error whose type and frames say where the failure is: the cause an HTTP exception wraps, when it has one. */
function sourceOf(error: unknown): unknown {
	const isHttpException = error instanceof HttpException;
	if (!isHttpException) {
		return error;
	}
	if (isError(error.cause)) {
		return error.cause;
	}
	const response = error.getResponse();
	if (isDatabaseErrorPayload(response)) {
		return response;
	}
	return error;
}

function typeOf(source: unknown): string {
	if (!isError(source)) {
		return UNNAMED_ERROR_TYPE;
	}
	const name = source.constructor?.name || source.name || UNNAMED_ERROR_TYPE;
	return bounded(name, ERROR_TYPE_LENGTH);
}

/** The driver error an HTTP exception answers with, when it answers with one. */
function databasePayloadOf(error: unknown): unknown {
	if (isDatabaseErrorPayload(error)) {
		return error;
	}
	if (!(error instanceof HttpException)) {
		return undefined;
	}
	const response = error.getResponse();
	if (isDatabaseErrorPayload(response)) {
		return response;
	}
	const message = (response as { message?: unknown } | null)?.message;
	if (isDatabaseErrorPayload(message)) {
		return message;
	}
	return undefined;
}

function rawMessageOf(source: unknown): string {
	if (isError(source)) {
		return source.message;
	}
	return String(source);
}

/** The message as the reply describes it: a database failure by its code, never by the driver's own text. */
function describedMessageOf(error: unknown, source: unknown): string {
	const payload = databasePayloadOf(error) ?? databasePayloadOf(source);
	if (payload !== undefined) {
		return describeDatabaseError(payload);
	}
	const message = maskableTextOf(rawMessageOf(source));
	return safeMessageForDatabaseText(message) ?? message;
}

/**
 * The frames of a stack, masked: each cut before the masking reads it, and none past the first 4 KB of frame text,
 * which is more than a stored stack shows. So the masking reads a few KB however long the stack.
 */
function framesOfStack(stack: string | undefined): string[] {
	if (!stack) {
		return [];
	}
	const frames: string[] = [];
	let unread = MASKED_TEXT_MAX_LENGTH;
	for (const line of stack.split('\n')) {
		if (!FRAME_LINE.test(line)) {
			continue;
		}
		const frame = maskableTextOf(line.trim(), unread);
		if (frame === '') {
			break;
		}
		unread -= frame.length;
		frames.push(maskSecrets(frame));
	}
	return frames;
}

/**
 * The error as the log may keep it. The cause an HTTP exception wraps gives the type and the frames; the message is
 * what the reply described, a database failure by its code, with every secret masked.
 *
 * @param error The exception as it reached the filter.
 */
export function scrubError(error: unknown): IScrubbedError {
	const source = sourceOf(error);
	const message = describedMessageOf(error, source);
	return { errorType: typeOf(source), message: maskSecrets(message), frames: framesOfStack(stackOfSource(source)) };
}

function stackOfSource(source: unknown): string | undefined {
	if (isError(source)) {
		return source.stack;
	}
	return undefined;
}

/** The lines before the first frame: the `Type: message` head, on as many lines as the message takes. */
function headOf(lines: string[]): string {
	const firstFrame = lines.findIndex((line) => FRAME_LINE.test(line));
	if (firstFrame === -1) {
		return lines.join('\n').trim();
	}
	return lines.slice(0, firstFrame).join('\n').trim();
}

/**
 * Whether the name of a `name: value` head is a credential's, `password: …`, rather than an error type. The request
 * log's sensitive names also mark types such as `TokenExpiredError`, which keep their name.
 */
function namesCredential(name: string): boolean {
	const isErrorType = ERROR_TYPE_ENDING.test(name);
	return !isErrorType && isSensitiveParameter(name);
}

/** The head's type and message, or the whole head as the message of an unnamed error, a credential pair included. */
function typeAndMessageOf(head: string): [errorType: string, message: string] {
	const named = STACK_HEAD.exec(head);
	if (!named) {
		return [UNNAMED_ERROR_TYPE, head];
	}
	if (namesCredential(named[1])) {
		return [UNNAMED_ERROR_TYPE, head];
	}
	return [bounded(named[1], ERROR_TYPE_LENGTH), named[2]];
}

/**
 * An error the ledger stored as text, the stack of the error or its message alone, as the log may keep it.
 *
 * @param text What the run ledger or the dead-letter store kept of the failure.
 */
export function scrubStackText(text: string | null | undefined): IScrubbedError {
	const stack = String(text ?? '');
	const [errorType, head] = typeAndMessageOf(headOf(stack.split('\n')));
	const rawMessage = maskableTextOf(head);
	const message = safeMessageForDatabaseText(rawMessage) ?? rawMessage;
	return { errorType, message: maskSecrets(message), frames: framesOfStack(stack) };
}

/**
 * The stack the occurrence keeps: the type, the message as the group shows it, and the frames, cut at 4 KB. The
 * stack the runtime wrote is never kept, because its first lines are the raw message.
 *
 * @param errorType The error's type.
 * @param message The message as the group shows it.
 * @param frames The error's frames, masked.
 */
export function stackOf(errorType: string, message: string, frames: readonly string[]): string {
	const lines = [`${errorType}: ${message}`, ...frames.map((frame) => `    ${frame}`)];
	return bounded(lines.join('\n'), STACK_MAX_LENGTH);
}

function methodOf(method: string | null): string | null {
	const upper = method?.toUpperCase() ?? '';
	if (!METHOD.test(upper)) {
		return null;
	}
	return bounded(upper, METHOD_LENGTH);
}

/** The route as declared, or the requested path with every secret the request log hides redacted. */
function pathOf(occurrence: IHttpErrorOccurrence): string | null {
	if (occurrence.route) {
		return bounded(occurrence.route, PATH_LENGTH);
	}
	if (!occurrence.path) {
		return null;
	}
	return redactRequestUrl(occurrence.path, {
		isSensitive: isSensitiveParameter,
		params: occurrence.params,
		maxLength: PATH_LENGTH - 1
	});
}

/** A route parameter's name as it is declared: `:id`, `:id?`, `:id(\\d+)`. */
function parameterNameOf(segment: string): string | null {
	const named = /^:(\w+)/.exec(segment);
	return named?.[1] ?? null;
}

/** The value a segment of the route stands for: its parameter's value, or itself. */
function valueOfSegment(segment: string, params: Readonly<Record<string, string>>): string {
	const name = parameterNameOf(segment);
	if (name === null) {
		return segment;
	}
	return params[name] ?? '';
}

/**
 * The last record the path names by id: a segment that is a UUID, after a segment that names a kind of record
 * (`/api/invoices/<id>/items` names invoice `<id>`). Ids are the only values of the path the log keeps.
 */
function recordOf(segments: readonly string[], values: readonly string[]): IRecordLink | null {
	let record: IRecordLink | null = null;
	for (let index = 1; index < values.length; index++) {
		const recordType = segments[index - 1];
		const isRecordId = UUID.test(values[index]);
		const namesKind = RECORD_KIND.test(recordType) && parameterNameOf(recordType) === null;
		if (isRecordId && namesKind) {
			record = { recordType: bounded(recordType, RECORD_TYPE_LENGTH), recordId: values[index].toLowerCase() };
		}
	}
	return record;
}

function recordOfRequest(occurrence: IHttpErrorOccurrence): IRecordLink | null {
	const declared = occurrence.route ?? occurrence.path;
	if (!declared) {
		return null;
	}
	const segments = declared.split('/');
	const values = segments.map((segment) => valueOfSegment(segment, occurrence.params));
	return recordOf(segments, values);
}

/**
 * The facts of the request the log may keep: its method, the route it matched, and the record the route names by
 * its id. The query string, the headers, the cookies and the body never reach the sink; a parameter of the route is
 * kept only as the id of the record it names.
 *
 * @param occurrence What the filter handed over.
 */
export function scrubRequest(occurrence: IHttpErrorOccurrence): IScrubbedRequest {
	const record = recordOfRequest(occurrence);
	return {
		method: methodOf(occurrence.method),
		path: pathOf(occurrence),
		recordType: record?.recordType ?? null,
		recordId: record?.recordId ?? null
	};
}

import { JsonData } from '@gauzy/contracts';
import { createSensitiveParameterMatcher, isSensitiveText, REDACTED_VALUE } from '@gauzy/core';

/** How deep a payload is read; a value nested deeper is masked whole. */
const MAX_MASK_DEPTH = 32;

/** The field names whose values the request log redacts: tokens, passwords, keys, cookies, email addresses. */
const isSensitiveField = createSensitiveParameterMatcher();

function isPlainObject(value: unknown): value is Record<string, unknown> {
	const isObject = typeof value === 'object' && value !== null;
	return isObject && !Array.isArray(value);
}

function parsedJson(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
}

/** A JSON column that came back as its text, read as the object or list it holds; any other value as it is. */
function storedValueOf(value: unknown): unknown {
	if (typeof value !== 'string') {
		return value;
	}
	const parsed = parsedJson(value);
	const isStructured = typeof parsed === 'object' && parsed !== null;
	if (isStructured) {
		return parsed;
	}
	return value;
}

/**
 * A URL anywhere in a text: a scheme, `://`, and what follows up to a space or a quote. Brackets and parentheses are
 * part of it: a password such as `pa(ss` must not end the match before the `@` that shows it is one. A closing bracket
 * of the prose that follows the URL is masked with it, which only costs that character.
 */
const EMBEDDED_URL = /\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>`]+/gi;

/**
 * The name and separator of a `name: value` or `name=value` pair in a text, the name quoted or not: `password=`,
 * `"apiKey":`. Only the name is matched here, so the value of a pair with an ordinary name (`Error: password=…`) is still
 * scanned for pairs of its own.
 */
const PAIR_NAME = /(["']?)([A-Za-z_][\w.-]{0,63})\1(\s*[:=]\s*)/g;

/**
 * The value of a pair, read from where its separator ends: to its closing quote, to the end of an unclosed one (the
 * cut-short `{"apiKey":"k-1` of a message that is no JSON), or to the next space or separator.
 */
const PAIR_VALUE = /"(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?|[^\s,;&)}\]]+/y;

/** The text with the value of every pair whose name marks a secret masked. */
function maskSensitivePairs(text: string): string {
	let masked = '';
	let kept = 0;
	PAIR_NAME.lastIndex = 0;
	for (let pair = PAIR_NAME.exec(text); pair; pair = PAIR_NAME.exec(text)) {
		if (!isSensitiveField(pair[2])) {
			continue;
		}
		const valueStart = pair.index + pair[0].length;
		PAIR_VALUE.lastIndex = valueStart;
		const value = PAIR_VALUE.exec(text)?.[0];
		if (!value || isMaskedAlready(text, valueStart, value)) {
			continue;
		}
		masked += text.slice(kept, valueStart) + REDACTED_VALUE;
		kept = valueStart + value.length;
		PAIR_NAME.lastIndex = kept;
	}
	return masked + text.slice(kept);
}

/** A URL whose authority carries credentials: `postgres://gauzy:secret@pg-rw/db`, `http://key@minio:9000/`. */
const URL_WITH_CREDENTIALS = /^[a-z][a-z0-9+.-]*:\/\/[^/?#\s@]+@/i;

/** The credential after an HTTP authorization scheme in a text: `Bearer sk_live_…`, `Basic dXNlcjpwYXNz`. */
const SCHEME_CREDENTIAL = /\b(Bearer|Basic|Digest|Token)(\s+)[^\s"'<>`,;]{6,}/gi;

/** An authorization header's unquoted value that starts with a scheme named above: its credential, of any length. */
const SCHEMED_AUTHORIZATION = /\b(authorization["']?\s*[:=]\s*)(Bearer|Basic|Digest|Token)(\s+)[^\s"'<>`,;)}]+/gi;

/**
 * An authorization header's unquoted value with another scheme, or none: `ApiKey k-1`, a bare key. Its second word is
 * taken too, since a scheme cannot be told from the prose after a bare key. A quoted value is the pair step's.
 */
const OTHER_AUTHORIZATION =
	/\b(authorization["']?\s*[:=]\s*)(?!(?:Bearer|Basic|Digest|Token)\s)([^\s"'<>`,;)}]+)(?:([ \t]+)([^\s"'<>`,;)}]+))?/gi;

/**
 * A pair read from the start of a word, with a value after its separator: `password: x`, `token=x`. The padding of a
 * base64 credential (`abc==`) is followed by no value, so it is no pair.
 */
const PAIR_WITH_VALUE = /([A-Za-z_][\w.-]{0,63})\s*[:=]\s*[^\s:=,;&)}\]]/y;

/** Whether the text names, from a position, a pair whose value the pair step masks. */
function namesSecretPair(text: string, start: number): boolean {
	PAIR_WITH_VALUE.lastIndex = start;
	const pair = PAIR_WITH_VALUE.exec(text);
	if (!pair) {
		return false;
	}
	return isSensitiveField(pair[1]);
}

/**
 * The other value masked, unless its first word is the mask already: the word after it is then prose. A second word
 * that names a secret pair (`missing password: …`) is kept, so the pair step still sees the name and masks its value.
 */
function maskOtherAuthorization(
	value: string,
	head: string,
	firstWord: string,
	space: string | undefined,
	secondWord: string | undefined,
	offset: number,
	text: string
): string {
	if (firstWord.startsWith(REDACTED_VALUE)) {
		return value;
	}
	const masked = `${head}${REDACTED_VALUE}`;
	if (space === undefined || secondWord === undefined) {
		return masked;
	}
	const secondWordStart = offset + head.length + firstWord.length + space.length;
	if (namesSecretPair(text, secondWordStart)) {
		return `${masked}${space}${secondWord}`;
	}
	return masked;
}

/** A text that starts like JSON but is not JSON (`[timeout] job exceeded 30s`): prose, not a structure to check. */
function isUnparsedStructure(value: string): boolean {
	const text = value.trim();
	const looksStructured = text.startsWith('{') || text.startsWith('[');
	return looksStructured && parsedJson(text) === undefined;
}

/**
 * The secrets inside a text that is not one whole: the credential of an authorization header it quotes, every URL in
 * it that carries credentials or something the request log hides (`POST https://host/hook?token=… failed`), and the
 * value of every pair whose name marks a secret (`password=…`, `"apiKey":"…"`).
 */
function maskWithinText(value: string): string {
	const withoutCredentials = value
		.replace(
			SCHEMED_AUTHORIZATION,
			(_value, head: string, scheme: string, space: string) => `${head}${scheme}${space}${REDACTED_VALUE}`
		)
		.replace(OTHER_AUTHORIZATION, maskOtherAuthorization)
		.replace(
			SCHEME_CREDENTIAL,
			(_credential, scheme: string, space: string) => `${scheme}${space}${REDACTED_VALUE}`
		)
		.replace(EMBEDDED_URL, (url) =>
			URL_WITH_CREDENTIALS.test(url) || isSensitiveText(url, isSensitiveField) ? REDACTED_VALUE : url
		);
	return maskSensitivePairs(withoutCredentials);
}

/** A pair's value the steps before already dealt with: the mask, or the scheme word of `Authorization: Bearer [mask]`. */
function isMaskedAlready(text: string, valueStart: number, pairValue: string): boolean {
	// Read in the text: an unquoted value stops before the mask's closing bracket.
	const isMask = text.startsWith(REDACTED_VALUE, valueStart);
	return isMask || /^(Bearer|Basic|Digest|Token)$/i.test(pairValue);
}

/**
 * A text as the operator reads it: masked whole when the request log would hide it whatever its name, that is when it
 * is or holds a JWT or an email address, or is JSON or a URL with something sensitive in it; otherwise with the
 * credentials and the sensitive URLs inside it masked. A text that only starts like JSON is read as prose: the request
 * log's rule hides any JSON it cannot parse, which would hide a failure message such as `[timeout] …` whole.
 */
function maskText(value: string): string {
	// The leading `.` keeps the whole-text check from reading prose as JSON; a JWT or an email address in it still counts.
	const wholeText = isUnparsedStructure(value) ? `.${value}` : value;
	if (isSensitiveText(wholeText, isSensitiveField)) {
		return REDACTED_VALUE;
	}
	return maskWithinText(value);
}

function maskValue(value: unknown, depth: number): unknown {
	if (depth > MAX_MASK_DEPTH) {
		return REDACTED_VALUE;
	}
	if (typeof value === 'string') {
		return maskText(value);
	}
	if (Array.isArray(value)) {
		return value.map((item) => maskValue(item, depth + 1));
	}
	if (isPlainObject(value)) {
		return maskObject(value, depth);
	}
	return value;
}

function maskObject(value: Record<string, unknown>, depth: number): Record<string, unknown> {
	const masked: Record<string, unknown> = {};
	for (const [field, item] of Object.entries(value)) {
		masked[field] = maskField(field, item, depth);
	}
	return masked;
}

function maskField(field: string, value: unknown, depth: number): unknown {
	if (isSensitiveField(field)) {
		return REDACTED_VALUE;
	}
	return maskValue(value, depth + 1);
}

/**
 * A dead letter's payload or failure detail as the operator reads it: the value of every field whose name marks a
 * secret or personal data is replaced, by the words the request log redacts with, and so is every text that holds a
 * JWT, an email address, or JSON or a URL with something sensitive in it, whatever its field is named. The stored row
 * is never changed, because a replay hands the payload back to its queue whole.
 *
 * @param value The stored payload or metadata.
 * @returns The same value with the sensitive fields masked, or null when there is none.
 */
export function maskDeadLetterJson(value: JsonData | null | undefined): JsonData | null {
	const isAbsent = value === null || value === undefined;
	if (isAbsent) {
		return null;
	}
	return maskValue(storedValueOf(value), 0) as JsonData;
}

/**
 * A dead letter's failure message as the operator reads it: free text, so masked whole by the rule its payload's
 * texts are masked by.
 *
 * @param value The stored failure message.
 * @returns The message, the mask, or null when there is none.
 */
export function maskDeadLetterText(value: string | null | undefined): string | null {
	const isAbsent = value === null || value === undefined;
	if (isAbsent) {
		return null;
	}
	return maskText(String(value));
}

/**
 * The size of a stored payload: the bytes of its JSON text.
 *
 * @param payload The stored payload.
 */
export function payloadSizeOf(payload: JsonData | null | undefined): number {
	const isAbsent = payload === null || payload === undefined;
	if (isAbsent) {
		return 0;
	}
	if (typeof payload === 'string') {
		return Buffer.byteLength(payload, 'utf8');
	}
	return Buffer.byteLength(JSON.stringify(payload), 'utf8');
}

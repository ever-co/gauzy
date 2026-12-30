import { createHash } from 'crypto';
import { AdminErrorKind } from '@gauzy/contracts';

/** How many frames, from the top, tell two errors apart. */
export const FINGERPRINT_FRAMES = 5;

/** The longest message a group shows. */
const MESSAGE_LENGTH = 512;

/** A text in double, single or back quotes: in a message, a value something was given. */
const QUOTED = /"[^"\n]*"|'[^'\n]*'|`[^`\n]*`/g;

const UUID = /\b[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}\b/gi;

/** A hexadecimal value, or a number with or without decimals. */
const NUMBER = /\b0x[\da-f]+\b|\b\d+(?:\.\d+)?\b/gi;

const WHITESPACE = /\s+/g;

/** The `at ` and `async ` words a frame opens with. */
const FRAME_PREFIX = /^at\s+(?:async\s+)?/;

/** The line and column a location ends with: `:12:5`. */
const POSITION = /(?::\d+)+$/;

/** The extension of a script: `.js`, `.ts`, `.mjs`. */
const SCRIPT_EXTENSION = /\.[cm]?[jt]sx?$/;

/** What identifies an error for its group. */
export interface IErrorFingerprintInput {
	readonly kind: AdminErrorKind;
	readonly errorType: string;
	/** The scrubbed message; it is normalised here. */
	readonly message: string;
	readonly frames: readonly string[];
	/** The job or the queue a failure comes from; ignored for an HTTP error, whose route is no part of its kind. */
	readonly routeOrJob: string | null;
}

/**
 * A message with every value it carries replaced by a placeholder: quoted texts, ids, numbers. Two failures of the
 * same kind read the same, whatever record, amount or name they were about, and nothing a client sent is kept.
 *
 * @param message The scrubbed message.
 */
export function normalizeErrorMessage(message: string): string {
	const normalized = message
		.replace(QUOTED, '"{value}"')
		.replace(UUID, '{id}')
		.replace(NUMBER, '{n}')
		.replace(WHITESPACE, ' ')
		.trim();
	return normalized.slice(0, MESSAGE_LENGTH);
}

/** A file's name without its folder, its extension, its line and its column. */
function fileNameOf(location: string): string {
	const lastSeparator = Math.max(location.lastIndexOf('/'), location.lastIndexOf('\\'));
	const file = location.slice(lastSeparator + 1);
	return file.replace(POSITION, '').replace(SCRIPT_EXTENSION, '');
}

/**
 * A frame as it reads across builds and hosts: the function and the file's name, without the folder the build was
 * installed in, the extension, the line or the column, which change with every release. A frame of code outside a
 * function (`at /path/file.js:12:5`) is its file's name.
 *
 * @param frame A frame of the stack, `at fn (/path/file.js:12:5)`.
 */
export function normalizeFrame(frame: string): string {
	const body = frame.trim().replace(FRAME_PREFIX, '');
	const locationStart = body.lastIndexOf(' (');
	const hasOpening = locationStart !== -1;
	const hasClosing = body.endsWith(')');
	if (!hasOpening || !hasClosing) {
		return fileNameOf(body);
	}
	const functionName = body.slice(0, locationStart);
	const location = body.slice(locationStart + 2, -1);
	return `${functionName} (${fileNameOf(location)})`;
}

/** The parts of the fingerprint: the job or queue of a failure, nothing for an HTTP error. */
function originOf(input: IErrorFingerprintInput): string {
	if (input.kind === AdminErrorKind.HTTP) {
		return '';
	}
	return input.routeOrJob ?? '';
}

/**
 * The fingerprint of an error's group: a SHA-256, in hex, of its kind, its type, its normalised message and its top
 * five frames normalised, and for a job or a delivery, the job or queue it comes from. The same failure gets the same
 * fingerprint on every process, host and release, whatever values its message carried.
 *
 * @param input What identifies the error.
 */
export function errorFingerprintOf(input: IErrorFingerprintInput): string {
	const frames = input.frames.slice(0, FINGERPRINT_FRAMES).map(normalizeFrame);
	const parts = [input.kind, input.errorType, normalizeErrorMessage(input.message), originOf(input), ...frames];
	return createHash('sha256').update(parts.join('\n')).digest('hex');
}

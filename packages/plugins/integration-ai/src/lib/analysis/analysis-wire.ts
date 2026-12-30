import { crc32, inflateSync } from 'node:zlib';
import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';

/** Public wire format for the review-only analysis API. Only opaque identifiers go in the grant. */
export const PERMITTED = {
	proposal: ['brief', 'profile'],
	screening: ['brief', 'profile', 'question'],
	score: ['brief', 'profile'],
	image: ['image']
} as const;
export type Purpose = keyof typeof PERMITTED;
export type Scope = { tenant: string; org: string; actor: string; employee: string };
export type Grant = Scope & {
	iss: 'gauzy';
	aud: 'gauzy-ai';
	job: string;
	purpose: Purpose;
	resource: string;
	revision: number;
	fields: readonly string[];
	digest: string;
	prompt: string;
	schema: 1;
	iat: number;
	exp: number;
};
export type Outcome =
	{ draft: string } | { answer: string } | { score: number; reason: string } | { description: string };
export type Policy = Scope & {
	revision: number;
	expires: number;
	purposes: Purpose[];
	images?: boolean;
};
export const timestamp = () => Math.floor(Date.now() / 1000);
export const sha = (data: unknown) => createHash('sha256').update(JSON.stringify(data)).digest('hex');
export const isId = (s: unknown): s is string => typeof s === 'string' && /^[a-zA-Z0-9_-]{1,120}$/.test(s);
export const isJob = (s: unknown): s is string =>
	typeof s === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(s);
export const isPurpose = (p: unknown): p is Purpose =>
	typeof p === 'string' && Object.prototype.hasOwnProperty.call(PERMITTED, p);

export function requireValid(condition: unknown): asserts condition {
	if (!condition) throw new Error('Analysis unavailable');
}

export function only(value: unknown, fields: readonly string[]): asserts value is Record<string, unknown> {
	requireValid(
		value &&
			typeof value === 'object' &&
			!Array.isArray(value) &&
			Object.keys(value).length === fields.length &&
			fields.every((field) => Object.prototype.hasOwnProperty.call(value, field))
	);
}

export function assertText(value: unknown, limit: number): asserts value is string {
	requireValid(
		typeof value === 'string' &&
			value.trim().length &&
			value.length <= limit &&
			!/[\u0000-\u0008\u000b\u000c\u000e-\u001f]|[\w.+-]+@[\w.-]+\.[a-z]{2,}|-----BEGIN |bearer\s|data:image\/|https?:\/\//i.test(
				value
			)
	);
}

/** The dedicated vision path takes a small image, never a URL, a file path or transcript text. */
export function assertImage(value: unknown): asserts value is string {
	requireValid(typeof value === 'string' && value.length <= 64000 && value.length >= 32);
	const bytes = Buffer.from(value, 'base64');
	requireValid(bytes.toString('base64') === value && bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a');
	// Only non-interlaced RGB(A), no text, location, thumbnail or arbitrary extension chunks.
	const width = bytes.readUInt32BE(16);
	const height = bytes.readUInt32BE(20);
	const channels = bytes[25] === 2 ? 3 : 4;
	requireValid(
		width > 0 &&
			width <= 1024 &&
			height > 0 &&
			height <= 1024 &&
			bytes[24] === 8 &&
			(bytes[25] === 2 || bytes[25] === 6) &&
			bytes.readUIntBE(26, 3) === 0
	);
	const blocks: Buffer[] = [];
	let offset = 8;
	for (;;) {
		const length = bytes.readUInt32BE(offset);
		const type = bytes.subarray(offset + 4, offset + 8).toString('latin1');
		const end = offset + 8 + length;
		requireValid(end + 4 <= bytes.length && crc32(bytes.subarray(offset + 4, end)) === bytes.readUInt32BE(end));
		if (offset === 8) requireValid(type === 'IHDR' && length === 13);
		else if (type === 'IDAT') blocks.push(bytes.subarray(offset + 8, end));
		else {
			requireValid(type === 'IEND' && length === 0 && end + 4 === bytes.length && blocks.length > 0);
			break;
		}
		offset = end + 4;
	}
	const stride = 1 + width * channels;
	const compressed = Buffer.concat(blocks);
	// Node returns the consumed byte count with info enabled. Its declaration only describes the default overload.
	const decoded = inflateSync(compressed, { maxOutputLength: height * stride, info: true }) as unknown as {
		buffer: Buffer;
		engine: { bytesWritten: number };
	};
	requireValid(decoded.buffer.length === height * stride && decoded.engine.bytesWritten === compressed.length);
	for (let row = 0; row < height; row++) requireValid(decoded.buffer[row * stride] <= 4);
}

export function validateResult(purpose: Purpose, data: unknown): asserts data is Outcome {
	switch (purpose) {
		case 'proposal':
			only(data, ['draft']);
			assertText(data.draft, 3000);
			break;
		case 'screening':
			only(data, ['answer']);
			assertText(data.answer, 1600);
			break;
		case 'score':
			only(data, ['score', 'reason']);
			assertText(data.reason, 600);
			requireValid(
				typeof data.score === 'number' && Number.isInteger(data.score) && data.score >= 0 && data.score <= 100
			);
			break;
		case 'image':
			only(data, ['description']);
			assertText(data.description, 600);
			break;
	}
}

export function currentPolicy(scope: Scope, purpose: Purpose): Policy {
	requireValid(process.env.GAUZY_ANALYSIS_ENABLED === 'true');
	let rules: Policy[];
	try {
		rules = JSON.parse(process.env.GAUZY_ANALYSIS_RULES || 'null');
	} catch {
		// SyntaxError messages can include fragments of the operator's policy.
		throw new Error('Analysis unavailable');
	}
	requireValid(
		Array.isArray(rules) &&
			rules.every((value) => value !== null && typeof value === 'object' && !Array.isArray(value)) &&
			[scope.tenant, scope.org, scope.employee, scope.actor].every(isId)
	);
	const matches = rules.filter(
		(rule) =>
			rule.tenant === scope.tenant &&
			rule.org === scope.org &&
			rule.actor === scope.actor &&
			rule.employee === scope.employee
	);
	const rule = matches[0];
	requireValid(
		matches.length === 1 &&
			Number.isSafeInteger(rule.revision) &&
			rule.revision > 0 &&
			Number.isSafeInteger(rule.expires) &&
			rule.expires > timestamp() &&
			Array.isArray(rule.purposes) &&
			rule.purposes.every(isPurpose) &&
			rule.purposes.includes(purpose) &&
			(purpose !== 'image' || rule.images === true)
	);
	return rule;
}

/** HTTPS origins only. Test fixtures can opt into loopback without weakening deployed validation. */
export function destination(value?: string) {
	requireValid(value);
	const url = new URL(value);
	requireValid(
		url.origin === value &&
			(url.protocol === 'https:' ||
				(process.env.NODE_ENV === 'test' && url.protocol === 'http:' && url.hostname === '127.0.0.1'))
	);
	return value;
}

function encode(value: object) {
	return Buffer.from(JSON.stringify(value)).toString('base64url');
}

export function signed(value: object, type: string) {
	const key = createPrivateKey({
		key: Buffer.from(process.env.GAUZY_ANALYSIS_SIGNING_KEY || '', 'base64url'),
		format: 'der',
		type: 'pkcs8'
	});
	requireValid(key.asymmetricKeyType === 'ed25519');
	const input = encode({ alg: 'EdDSA', typ: type }) + '.' + encode(value);
	return input + '.' + sign(null, Buffer.from(input), key).toString('base64url');
}

export function checked(token: unknown, type: string): unknown {
	requireValid(typeof token === 'string' && token.length <= 4096 && /^[\w-]+\.[\w-]+\.[\w-]+$/.test(token));
	const [header, claims, sig] = token.split('.');
	const key = createPublicKey({
		key: Buffer.from(process.env.GAUZY_ANALYSIS_PEER_KEY || '', 'base64url'),
		format: 'der',
		type: 'spki'
	});
	const signature = Buffer.from(sig, 'base64url');
	requireValid(
		header === encode({ alg: 'EdDSA', typ: type }) &&
			key.asymmetricKeyType === 'ed25519' &&
			signature.toString('base64url') === sig &&
			verify(null, Buffer.from(header + '.' + claims), key, signature)
	);
	return JSON.parse(Buffer.from(claims, 'base64url').toString('utf8'));
}

/** No redirect, forwarded authorization, SDK retry or upstream error body is allowed on this transport. */
export async function exchange(url: string, headers: Record<string, string>, body: object, exp: number, limit = 90000) {
	const time = Math.min(30000, exp * 1000 - Date.now());
	requireValid(time > 0);
	const response = await fetch(url, {
		method: 'POST',
		redirect: 'error',
		credentials: 'omit',
		cache: 'no-store',
		headers: { ...headers, 'Content-Type': 'application/json' },
		body: JSON.stringify(body),
		signal: AbortSignal.timeout(time)
	});
	if (!response.ok || !response.body) {
		await response.body?.cancel();
		throw new Error('Analysis unavailable');
	}
	const reader = response.body.getReader();
	const chunks: Uint8Array[] = [];
	let size = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		size += value.length;
		if (size > limit) {
			await reader.cancel();
			throw new Error('Analysis unavailable');
		}
		chunks.push(value);
	}
	requireValid(timestamp() < exp);
	return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
}

import { Logger } from '@nestjs/common';
import { createHash, createHmac, hkdfSync } from 'node:crypto';
import { ID, isKnownDefaultSecret } from '@gauzy/contracts';

const HKDF_SALT = Buffer.from('gauzy:poll-voter', 'utf8');
const HKDF_INFO = Buffer.from('poll-voter-key-v1', 'utf8');

const logger = new Logger('PollVoterKey');

/** Whether the missing-secret warning was given in this process. */
let warned = false;

/** The environment the key is derived from; `process.env` unless a caller states one. */
type Env = Record<string, string | undefined>;

function isUsableSecret(raw: string | undefined): raw is string {
	const isSet = typeof raw === 'string' && raw.trim() !== '';
	return isSet && !isKnownDefaultSecret(raw);
}

function deriveKey(raw: string): Buffer {
	return Buffer.from(hkdfSync('sha256', Buffer.from(raw, 'utf8'), HKDF_SALT, HKDF_INFO, 32));
}

/**
 * The keys anonymous ballots are hashed with, the one new ballots use first: derived for this one purpose with
 * HKDF-SHA256 from `ENCRYPTION_KEY`, or from `JWT_SECRET` when that is not a value published in the repository.
 */
function voterKeys(env: Env): Buffer[] {
	return [env['ENCRYPTION_KEY'], env['JWT_SECRET']].filter(isUsableSecret).map(deriveKey);
}

/**
 * The hashes an anonymous voter's ballot on one poll may be stored under, the one a new ballot uses first: 64
 * hexadecimal characters each, an HMAC-SHA256 of the tenant, the poll and the user.
 *
 * A database copy cannot tell who voted, and nobody can find a person's ballot without the key. One hash per configured
 * key, so a ballot hashed under `JWT_SECRET` is still found, changed or withdrawn once `ENCRYPTION_KEY` is configured.
 * With no usable secret the hash is an unkeyed SHA-256, warned once: the ballot stays anonymous through the API, but a
 * database copy could be matched against the tenant's users. That unkeyed hash is always the last one, so a ballot cast
 * before a secret was configured is still found once one is; a new ballot is never stored under it then.
 *
 * @param tenantId The poll's tenant.
 * @param pollId The poll.
 * @param userId The voter.
 * @param env The environment.
 */
export function anonymousVoterHashes(tenantId: ID, pollId: ID, userId: ID, env: Env = process.env): string[] {
	const subject = `${tenantId}:${pollId}:${userId}`;
	const unkeyed = createHash('sha256').update(subject, 'utf8').digest('hex');
	const keys = voterKeys(env);
	if (keys.length > 0) {
		const keyed = keys.map((key) => createHmac('sha256', key).update(subject, 'utf8').digest('hex'));
		return [...keyed, unkeyed];
	}
	if (!warned) {
		warned = true;
		logger.warn('No ENCRYPTION_KEY or JWT_SECRET of its own is set: anonymous ballots are hashed without a key.');
	}
	return [unkeyed];
}

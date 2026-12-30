import type { ID, JsonData } from '@gauzy/contracts';
import { ISecretBoxScheme, SecretBox } from '../core/util/secret-box';

/** The stored prefix and key derivation of a recorded secret: changing either makes the recorded ones unreadable. */
const IDEMPOTENCY_SECRET_SCHEME: ISecretBoxScheme = {
	prefix: 'idk1',
	salt: 'gauzy-idempotency',
	info: 'gauzy-idempotency-secret-v1'
};

type Answer = Record<string, unknown>;

/** Binds a sealed member to its record, so it opens nowhere else. */
const contextOf = (recordId: ID, field: string): string => `idempotency:${recordId}:${field}`;

function isAnswerWithMembers(answer: unknown): answer is Answer {
	return answer !== null && typeof answer === 'object' && !Array.isArray(answer);
}

/**
 * Seals the members of an answer that hold a credential, before the answer is recorded.
 *
 * Without a usable key (see {@link SecretBox}) the member is left out of the record: the credential was answered once,
 * and a retry is answered with everything else.
 *
 * @param answer The answer about to be recorded.
 * @param fields The members the route named, if any.
 * @param recordId The idempotency record.
 * @returns The answer to record.
 */
export function sealSecretFields(
	answer: JsonData | undefined,
	fields: readonly string[] | undefined,
	recordId: ID
): JsonData | undefined {
	if (!fields?.length || !isAnswerWithMembers(answer)) {
		return answer;
	}

	const box = new SecretBox(IDEMPOTENCY_SECRET_SCHEME);
	const canSeal = box.usable();
	const sealed: Answer = { ...answer };

	for (const field of fields) {
		const secret = sealed[field];

		if (secret === undefined || secret === null) {
			continue;
		}
		if (canSeal && typeof secret === 'string') {
			sealed[field] = box.seal(secret, contextOf(recordId, field));
		} else {
			delete sealed[field];
		}
	}

	return sealed as JsonData;
}

/**
 * Opens the members {@link sealSecretFields} sealed, so that a retry is answered as the first request was.
 *
 * A member that no longer opens (its key was changed) is left out. One that was recorded in clear, before members were
 * sealed, is answered as it is.
 *
 * @param answer The recorded answer.
 * @param fields The members the route named, if any.
 * @param recordId The idempotency record.
 * @returns The answer to replay.
 */
export function openSecretFields(answer: unknown, fields: readonly string[] | undefined, recordId: ID): unknown {
	if (!fields?.length || !isAnswerWithMembers(answer)) {
		return answer;
	}

	const box = new SecretBox(IDEMPOTENCY_SECRET_SCHEME);
	const opened: Answer = { ...answer };

	for (const field of fields) {
		const recorded = opened[field];

		if (typeof recorded !== 'string' || box.sourceOf(recorded) === null) {
			continue;
		}
		try {
			opened[field] = box.open(recorded, contextOf(recordId, field));
		} catch {
			delete opened[field];
		}
	}

	return opened;
}

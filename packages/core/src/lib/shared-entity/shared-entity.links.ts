import { BadRequestException } from '@nestjs/common';
import { BaseEntityEnum, ID, ISharedEntityCreateInput } from '@gauzy/contracts';
import { generateRandomToken, hashRandomToken, isRandomTokenShaped } from '../core/util/hashed-token';
import { shareExpiryProblemOf } from '../saved-report/saved-report.rules';

/** What the token of a hashed link starts with, so that a leaked one is recognizable in logs and by secret scanners. */
export const SHARED_ENTITY_TOKEN_PREFIX = 'gzl_';

/** How many characters of a hashed link's token are kept in clear: the prefix and 8 more. */
export const SHARED_ENTITY_TOKEN_PREFIX_LENGTH = 12;

/**
 * The answer of a link that does not open, worded as the answer of a token that was never issued: a stranger cannot
 * tell a revoked, expired or code-protected link from a guess.
 */
export const SHARED_ENTITY_LINK_MISS = 'The requested record was not found';

/** Optional port of {@link ISharedEntityLinkPolicy}. */
export const SHARED_ENTITY_LINK_POLICY = Symbol('SHARED_ENTITY_LINK_POLICY');

/** The record a link is about to be created for. */
export interface ISharedEntityLinkScope {
	readonly tenantId: ID;
	readonly organizationId?: ID;
	readonly entity: BaseEntityEnum;
	readonly entityId: ID;
}

/** A link that asks for a code, as the visitor opens it. */
export interface ISharedEntityLinkVisit extends ISharedEntityLinkScope {
	readonly id: ID;
}

/**
 * What the access feature decides about public links, bound by the package that owns the feature. Each method is
 * optional. With nothing bound, a link is created and opened as before the port existed: no hash is stored, and a
 * link that asks for a code cannot be created or opened.
 */
export interface ISharedEntityLinkPolicy {
	/** Whether a link created now stores the hash of its token beside it: links created while the feature is on. */
	hashesNewLinks?(scope: ISharedEntityLinkScope): Promise<boolean>;
	/** Whether the visitor of a link that asks for a code gave the right one. */
	acceptsCode?(visit: ISharedEntityLinkVisit, code: string | undefined): Promise<boolean>;
}

/** The options of a new link. A trusted caller may also state the code and its recipient. */
export interface ISharedEntityLinkCreateInput extends ISharedEntityCreateInput {
	expiresAt?: Date | string | null;
	requireCode?: boolean | null;
	recipientEmailHash?: string | null;
}

/** The state of a link as stored, which decides whether it opens. */
export interface ISharedEntityLinkState {
	expiresAt?: Date | string | null;
	revokedAt?: Date | string | null;
	requireCode?: boolean | number | null;
}

/** The link columns a caller sets at creation; every other one is the service's. */
export interface ISharedEntityLinkOptions {
	expiresAt: Date | null;
	requireCode: boolean;
	recipientEmailHash: string | null;
}

/** The token columns of a new link. */
export interface ISharedEntityLinkToken {
	token: string;
	tokenHash?: string;
	tokenPrefix?: string;
}

/** The link columns no caller writes through the create or update input. */
export const SHARED_ENTITY_LINK_COLUMNS = [
	'tokenHash',
	'tokenPrefix',
	'tokenEncrypted',
	'expiresAt',
	'revokedAt',
	'viewCount',
	'lastViewedAt',
	'requireCode',
	'recipientEmailHash'
] as const;

/** A copy of the input without any link column. */
export function withoutLinkColumns<T extends object>(input: T): T {
	const copy = { ...(input ?? {}) } as Record<string, unknown>;
	for (const column of SHARED_ENTITY_LINK_COLUMNS) {
		delete copy[column];
	}
	return copy as T;
}

/**
 * The link options of a create input, checked.
 *
 * @throws BadRequestException when the expiry is not a date in the future.
 */
export function linkOptionsOf(input: ISharedEntityLinkCreateInput, now: Date): ISharedEntityLinkOptions {
	const expiryProblem = shareExpiryProblemOf(input?.expiresAt, now);
	if (expiryProblem) {
		throw new BadRequestException(expiryProblem);
	}
	return {
		expiresAt: expiryDateOf(input?.expiresAt),
		requireCode: input?.requireCode === true,
		recipientEmailHash: input?.recipientEmailHash ?? null
	};
}

function expiryDateOf(expiresAt: Date | string | null | undefined): Date | null {
	if (!expiresAt) {
		return null;
	}
	return new Date(expiresAt);
}

/** The token of a link created while the feature is off, as every link was before: kept in clear, no hash. */
export function plainLinkToken(token: string): ISharedEntityLinkToken {
	return { token };
}

/** The token of a link created while the feature is on: a prefixed random token, kept, with its hash beside it. */
export function hashedLinkToken(): ISharedEntityLinkToken {
	const token = generateRandomToken(SHARED_ENTITY_TOKEN_PREFIX);
	return {
		token,
		tokenHash: hashRandomToken(token),
		tokenPrefix: token.slice(0, SHARED_ENTITY_TOKEN_PREFIX_LENGTH)
	};
}

/**
 * Whether a presented token is looked up by its hash. Only links created while the feature is on carry such a token;
 * every other value is looked up as the token itself, among the links that have no hash.
 */
export function isHashedLinkToken(token: unknown): token is string {
	return isRandomTokenShaped(token, SHARED_ENTITY_TOKEN_PREFIX);
}

/**
 * Whether a link opens now: not revoked, and not past its expiry. A link without expiry never expires. An expiry that
 * cannot be read as a date closes the link.
 */
export function isLinkOpen(link: ISharedEntityLinkState, now: Date): boolean {
	if (link?.revokedAt) {
		return false;
	}
	if (!link?.expiresAt) {
		return true;
	}
	const end = new Date(link.expiresAt).getTime();
	return end > now.getTime();
}

/** Whether a link opens only once the visitor gives a code. A stored 1 (SQLite) asks for one too. */
export function asksForCode(link: ISharedEntityLinkState): boolean {
	return Boolean(link?.requireCode);
}

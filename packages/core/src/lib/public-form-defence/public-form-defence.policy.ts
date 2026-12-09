import {
	IPublicFormChallengePolicy,
	IPublicFormDefencePolicy,
	IPublicFormRateLimit,
	IPublicFormRenderTokenPolicy
} from '@gauzy/contracts';

/** The hardest challenge a policy may ask: about sixteen million hashes on average, a few seconds of a phone. */
export const PUBLIC_FORM_MAX_DIFFICULTY_BITS = 24;

export const DEFAULT_PUBLIC_FORM_TRAP_FIELD = 'faxNumber';

export const DEFAULT_PUBLIC_FORM_RENDER_TOKEN: Required<IPublicFormRenderTokenPolicy> = Object.freeze({
	minimumFillMs: 3_000,
	maxAgeMs: 24 * 60 * 60 * 1_000
});

export const DEFAULT_PUBLIC_FORM_PER_ADDRESS: IPublicFormRateLimit = Object.freeze({ limit: 10, windowMs: 60_000 });

export const DEFAULT_PUBLIC_FORM_PER_FORM: IPublicFormRateLimit = Object.freeze({ limit: 1_000, windowMs: 3_600_000 });

export const DEFAULT_PUBLIC_FORM_CHALLENGE: Required<IPublicFormChallengePolicy> = Object.freeze({
	afterAddressHits: 3,
	difficultyBits: 16,
	lifetimeMs: 5 * 60 * 1_000
});

/** A policy with every default applied; a rule that is off is `null`. */
export interface ResolvedPublicFormDefencePolicy {
	readonly trapField: string | null;
	readonly renderToken: Required<IPublicFormRenderTokenPolicy> | null;
	readonly perAddress: IPublicFormRateLimit | null;
	readonly perForm: IPublicFormRateLimit | null;
	readonly perIdentity: Readonly<Record<string, IPublicFormRateLimit>>;
	readonly challenge: Required<IPublicFormChallengePolicy> | null;
	readonly blockedDomains: readonly string[];
	readonly blockedAddresses: readonly string[];
}

/** True for a field the caller set: neither `undefined` nor `null` and, for a number, finite and not negative. */
function isSetField(field: unknown): boolean {
	if (field === undefined || field === null) {
		return false;
	}

	if (typeof field === 'number') {
		return Number.isFinite(field) && field >= 0;
	}

	return true;
}

/**
 * One rule of a policy: off when `false`, the default when absent, otherwise the given fields over the default.
 * A field left `undefined` or `null`, or a negative or endless number, keeps the default's value.
 */
function ruleOf<T extends object>(value: Partial<T> | false | null | undefined, fallback: T): T | null {
	if (value === false) {
		return null;
	}

	if (value === undefined || value === null) {
		return fallback;
	}

	const rule: T = { ...fallback };

	for (const [name, field] of Object.entries(value)) {
		if (isSetField(field)) {
			rule[name as keyof T] = field as T[keyof T];
		}
	}

	return rule;
}

/** The trap field's name: off when `false`, the default when absent or blank. */
function trapFieldOf(value: string | false | undefined): string | null {
	if (value === false) {
		return null;
	}

	if (typeof value !== 'string') {
		return DEFAULT_PUBLIC_FORM_TRAP_FIELD;
	}

	const name = value.trim();

	if (name === '') {
		return DEFAULT_PUBLIC_FORM_TRAP_FIELD;
	}

	return name;
}

/** True for a limit the counters can enforce: a whole number of submissions in a window of positive length. */
function isEnforceable(rateLimit: IPublicFormRateLimit): boolean {
	const wholeLimit = Number.isInteger(rateLimit.limit) && rateLimit.limit >= 0;
	const positiveWindow = Number.isFinite(rateLimit.windowMs) && rateLimit.windowMs > 0;

	return wholeLimit && positiveWindow;
}

/** A rate limit rule, falling back to the default when the given one cannot be enforced. */
function rateLimitOf(
	value: IPublicFormRateLimit | false | undefined,
	fallback: IPublicFormRateLimit
): IPublicFormRateLimit | null {
	const rule = ruleOf(value, fallback);

	if (rule === null) {
		return null;
	}

	if (isEnforceable(rule)) {
		return rule;
	}

	return fallback;
}

/** The limits per counted value, without the ones that cannot be enforced. */
function perIdentityOf(
	value: Readonly<Record<string, IPublicFormRateLimit>> | undefined
): Readonly<Record<string, IPublicFormRateLimit>> {
	const limits: Record<string, IPublicFormRateLimit> = {};

	for (const [name, rateLimit] of Object.entries(value ?? {})) {
		if (rateLimit && isEnforceable(rateLimit)) {
			limits[name] = rateLimit;
		}
	}

	return limits;
}

/** A difficulty kept between 1 and {@link PUBLIC_FORM_MAX_DIFFICULTY_BITS}, the default when it is no number. */
function difficultyOf(bits: number): number {
	if (!Number.isFinite(bits)) {
		return DEFAULT_PUBLIC_FORM_CHALLENGE.difficultyBits;
	}

	const wholeBits = Math.floor(bits);
	const atLeastOne = Math.max(1, wholeBits);

	return Math.min(PUBLIC_FORM_MAX_DIFFICULTY_BITS, atLeastOne);
}

/** The challenge rule with a difficulty a browser can answer. */
function challengeOf(
	value: IPublicFormChallengePolicy | false | undefined
): Required<IPublicFormChallengePolicy> | null {
	const rule = ruleOf(value, DEFAULT_PUBLIC_FORM_CHALLENGE);

	if (rule === null) {
		return null;
	}

	return { ...rule, difficultyBits: difficultyOf(rule.difficultyBits) };
}

/**
 * The caller's policy with the defaults of every rule it leaves out.
 *
 * @param policy The caller's own limits, or nothing for the defaults.
 * @returns The rules {@link PublicFormDefenceService} applies.
 */
export function resolvePublicFormDefencePolicy(policy: IPublicFormDefencePolicy = {}): ResolvedPublicFormDefencePolicy {
	return {
		trapField: trapFieldOf(policy.trapField),
		renderToken: ruleOf(policy.renderToken, DEFAULT_PUBLIC_FORM_RENDER_TOKEN),
		perAddress: rateLimitOf(policy.perAddress, DEFAULT_PUBLIC_FORM_PER_ADDRESS),
		perForm: rateLimitOf(policy.perForm, DEFAULT_PUBLIC_FORM_PER_FORM),
		perIdentity: perIdentityOf(policy.perIdentity),
		challenge: challengeOf(policy.challenge),
		blockedDomains: policy.blockedDomains ?? [],
		blockedAddresses: policy.blockedAddresses ?? []
	};
}

/**
 * The shared defence of the platform's public forms: pages anyone can submit without signing in.
 *
 * A feature's public route issues a render token with its page, then hands each submission and its own
 * policy to {@link IPublicFormDefence.check}. The verdict says whether to accept the submission, answer it
 * with a challenge (the route answers `429` with it, and the visitor's browser sends the answer with the
 * same submission again), or refuse it with a reason the caller can keep in its own log. The defence keeps
 * no table and serves no route of its own.
 */

/** What the caller does with a submission. */
export enum PublicFormDefenceOutcome {
	ACCEPT = 'ACCEPT',
	CHALLENGE = 'CHALLENGE',
	BLOCK = 'BLOCK'
}

/** Why a submission was refused. */
export enum PublicFormBlockReason {
	/** The visitor's network address is on the policy's block list. */
	BLOCKED_ADDRESS = 'BLOCKED_ADDRESS',
	/** An email address of the submission belongs to a domain on the policy's block list. */
	BLOCKED_DOMAIN = 'BLOCKED_DOMAIN',
	/** The hidden trap field, which a person never sees, was filled in. */
	TRAP_FIELD = 'TRAP_FIELD',
	/** The render token is missing, forged, issued for another form or too old. */
	RENDER_TOKEN = 'RENDER_TOKEN',
	/** The form was submitted faster than the minimum fill time after its page was rendered. */
	FILL_TIME = 'FILL_TIME',
	/** Too many submissions of this form from one network address. */
	ADDRESS_RATE = 'ADDRESS_RATE',
	/** Too many submissions of this form for one value the caller counts, such as an email address. */
	IDENTITY_RATE = 'IDENTITY_RATE',
	/** Too many submissions of this form from everyone. */
	FORM_RATE = 'FORM_RATE',
	/** The answer to the challenge is wrong or was not issued by this platform. */
	CHALLENGE_FAILED = 'CHALLENGE_FAILED'
}

/** How an answer to a challenge stands. */
export enum PublicFormChallengeResult {
	SOLVED = 'SOLVED',
	/** Too old, or issued under an easier policy: the visitor gets a new challenge. */
	EXPIRED = 'EXPIRED',
	WRONG = 'WRONG'
}

/**
 * The kind of the built-in challenge: find a `solution` (digits) such that the SHA-256 digest of
 * `<token>:<solution>` starts with at least `difficultyBits` zero bits.
 */
export const PUBLIC_FORM_PROOF_OF_WORK = 'PROOF_OF_WORK';

/** At most `limit` submissions in any window of `windowMs` milliseconds. */
export interface IPublicFormRateLimit {
	readonly limit: number;
	readonly windowMs: number;
}

/** The rules of the render token a form's page carries. */
export interface IPublicFormRenderTokenPolicy {
	/** Shortest time between rendering the page and submitting it (default 3 seconds). */
	readonly minimumFillMs?: number;
	/** Longest time a rendered page may stay open before its submission is refused (default 24 hours). */
	readonly maxAgeMs?: number;
}

/** When a submission must first answer a challenge. */
export interface IPublicFormChallengePolicy {
	/**
	 * Submissions of the form from one network address, inside the window of `perAddress`, after which
	 * each further one must answer a challenge (default 3). Without `perAddress` no challenge is asked.
	 */
	readonly afterAddressHits?: number;
	/** Work asked of the visitor's browser, in leading zero bits (default 16, at most 24). */
	readonly difficultyBits?: number;
	/** How long a challenge may be answered (default 5 minutes). */
	readonly lifetimeMs?: number;
}

/**
 * A caller's own limits. An absent rule takes its default; `false` turns it off.
 */
export interface IPublicFormDefencePolicy {
	/** Name of the hidden trap field the page renders (default `faxNumber`). */
	readonly trapField?: string | false;
	readonly renderToken?: IPublicFormRenderTokenPolicy | false;
	/** Default 10 a minute. */
	readonly perAddress?: IPublicFormRateLimit | false;
	/** Default 1,000 an hour. */
	readonly perForm?: IPublicFormRateLimit | false;
	/** Limits per value the caller counts, keyed by the name it gives in `identities` (none by default). */
	readonly perIdentity?: Readonly<Record<string, IPublicFormRateLimit>>;
	readonly challenge?: IPublicFormChallengePolicy | false;
	/** Domains refused in the submission's email addresses; a sub-domain of one is refused too. */
	readonly blockedDomains?: readonly string[];
	/** Network addresses (`203.0.113.7`) and ranges (`203.0.113.0/24`, `2001:db8::/48`) refused. */
	readonly blockedAddresses?: readonly string[];
}

/** The parts of the HTTP request the visitor's network address is resolved from, as the API throttle does. */
export interface IPublicFormClient {
	readonly ip?: string;
	readonly headers?: Record<string, unknown>;
}

/** A challenge the caller's route returns to the visitor. */
export interface IPublicFormChallenge {
	/** {@link PUBLIC_FORM_PROOF_OF_WORK} for the built-in challenge. */
	readonly kind: string;
	readonly token: string;
	readonly difficultyBits?: number;
}

/** The visitor's answer, sent with the submission again. */
export interface IPublicFormChallengeAnswer {
	readonly token: string;
	readonly solution: string;
}

/** What a challenge is issued and verified for. */
export interface IPublicFormChallengeContext {
	readonly formKey: string;
	readonly difficultyBits: number;
	readonly lifetimeMs: number;
}

/** One submission of a public form. */
export interface IPublicFormSubmission {
	/** The form's identity, unique across features (`lead-form:<key>`, `careers:<organizationId>:<opening>`). */
	readonly formKey: string;
	readonly client: IPublicFormClient;
	/** The submitted fields, where the trap field is read from. */
	readonly fields?: Readonly<Record<string, unknown>>;
	readonly renderToken?: string | null;
	/** The email addresses the visitor entered, checked against the blocked domains. */
	readonly emails?: readonly string[];
	/** Values counted by `perIdentity`, keyed by the same names, compared without case. */
	readonly identities?: Readonly<Record<string, string>>;
	readonly challengeAnswer?: IPublicFormChallengeAnswer | null;
}

export interface IPublicFormAccepted {
	readonly outcome: PublicFormDefenceOutcome.ACCEPT;
}

export interface IPublicFormChallenged {
	readonly outcome: PublicFormDefenceOutcome.CHALLENGE;
	readonly challenge: IPublicFormChallenge;
}

export interface IPublicFormBlocked {
	readonly outcome: PublicFormDefenceOutcome.BLOCK;
	readonly reason: PublicFormBlockReason;
	/** For a rate limit: seconds until the visitor may submit again. */
	readonly retryAfterSeconds?: number;
}

export type IPublicFormDefenceVerdict = IPublicFormAccepted | IPublicFormChallenged | IPublicFormBlocked;

/**
 * Issues and verifies challenges. The built-in proof of work is used unless an installation binds
 * {@link PUBLIC_FORM_CHALLENGE_VERIFIER} in a global module; nothing binds it by default.
 */
export interface IPublicFormChallengeVerifier {
	issue(context: IPublicFormChallengeContext): Promise<IPublicFormChallenge>;
	verify(
		answer: IPublicFormChallengeAnswer,
		context: IPublicFormChallengeContext
	): Promise<PublicFormChallengeResult>;
	/**
	 * When the answer's challenge stops being answerable, as fixed when it was issued (`null` when unknown).
	 * A spent answer is kept spent until then; without it, for the lifetime of the current policy.
	 */
	expiresAt?(answer: IPublicFormChallengeAnswer): Promise<number | null>;
}

/** The shared defence, provided by core's `PublicFormDefenceModule`. */
export interface IPublicFormDefence {
	/** A signed token carrying the form and the time its page was rendered. */
	issueRenderToken(formKey: string): string;
	/** The verdict on one submission under the caller's policy; a solved challenge is spent by it. */
	check(submission: IPublicFormSubmission, policy?: IPublicFormDefencePolicy): Promise<IPublicFormDefenceVerdict>;
	/** How an answer stands for the form, without spending it. */
	verifyChallenge(
		formKey: string,
		answer: IPublicFormChallengeAnswer,
		policy?: IPublicFormDefencePolicy
	): Promise<PublicFormChallengeResult>;
}

/** The DI token of {@link IPublicFormDefence}. */
export const PUBLIC_FORM_DEFENCE = 'PUBLIC_FORM_DEFENCE';

/** The DI token of an {@link IPublicFormChallengeVerifier} that replaces the built-in proof of work. */
export const PUBLIC_FORM_CHALLENGE_VERIFIER = 'PUBLIC_FORM_CHALLENGE_VERIFIER';

import { Inject, Injectable, Logger, OnApplicationShutdown, Optional } from '@nestjs/common';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import { createHash } from 'node:crypto';
import { createClient } from 'redis';
import {
	IPublicFormChallengeAnswer,
	IPublicFormChallengeContext,
	IPublicFormChallengePolicy,
	IPublicFormChallengeVerifier,
	IPublicFormDefence,
	IPublicFormDefencePolicy,
	IPublicFormDefenceVerdict,
	IPublicFormRateLimit,
	IPublicFormSubmission,
	PUBLIC_FORM_CHALLENGE_VERIFIER,
	PublicFormBlockReason,
	PublicFormChallengeResult,
	PublicFormDefenceOutcome
} from '@gauzy/contracts';
import { EVER_REDIS_CLIENT } from '../redis/redis.module';
import { RedisThrottlerStorage } from '../throttler/redis-throttler.storage';
import { resolveThrottlerTracker, throttlerTrackerOptions } from '../throttler/tracker';
import {
	IPublicFormDefenceClock,
	PUBLIC_FORM_DEFENCE_CLOCK,
	SYSTEM_PUBLIC_FORM_DEFENCE_CLOCK
} from './public-form-defence.clock';
import {
	isGrantedUse,
	MemoryPublicFormCounters,
	MemoryPublicFormSpentChallenges,
	PublicFormAllowance,
	PublicFormCounters,
	PublicFormSpentChallenges,
	PublicFormUseReceipt,
	RedisPublicFormCounters,
	RedisPublicFormSpentChallenges
} from './public-form-defence.counters';
import { resolvePublicFormDefencePolicy, ResolvedPublicFormDefencePolicy } from './public-form-defence.policy';
import { hasBlockedDomain, isBlockedAddress, isTrapFilled } from './public-form-defence.rules';
import { PublicFormProofOfWork } from './public-form-proof-of-work';
import { renderTokenRefusal, signPublicFormRenderToken } from './public-form-render-token';

type RedisClient = ReturnType<typeof createClient>;

/** The counter family the defence's buckets are kept under, apart from the API throttle's own. */
const COUNTER_NAME = 'public-form-defence';

const ACCEPTED: IPublicFormDefenceVerdict = Object.freeze({ outcome: PublicFormDefenceOutcome.ACCEPT });

/** One counted submission. */
interface CountedHit {
	readonly hits: number;
	readonly blocked: boolean;
	readonly retryAfterSeconds: number;
}

const NOT_COUNTED: CountedHit = Object.freeze({ hits: 0, blocked: false, retryAfterSeconds: 0 });

/** One allowance a submission asks a use of, with the refusal it gets when there is none left. */
interface AllowanceRequest {
	readonly key: string;
	readonly rateLimit: IPublicFormRateLimit;
	readonly reason: PublicFormBlockReason;
}

/** One use taken from an allowance, with the store and the window to give it back to. */
interface TakenUse {
	readonly receipt: PublicFormUseReceipt;
	readonly store: PublicFormCounters;
}

/** The uses a submission took, or the refusal of the allowance it ran out of (then it holds none). */
interface AllowanceOutcome {
	readonly taken: readonly TakenUse[];
	readonly refusal: IPublicFormDefenceVerdict | null;
}

/** The message of a failure, for the log. */
function messageOf(error: unknown): string {
	if (error instanceof Error) {
		return error.message;
	}

	return String(error);
}

/** A refusal for one reason, with the wait when a rate limit refused it. */
function blocked(reason: PublicFormBlockReason, retryAfterSeconds?: number): IPublicFormDefenceVerdict {
	if (retryAfterSeconds === undefined) {
		return { outcome: PublicFormDefenceOutcome.BLOCK, reason };
	}

	return { outcome: PublicFormDefenceOutcome.BLOCK, reason, retryAfterSeconds };
}

/**
 * A counter's key: a digest of its parts, so neither a network address nor an email address is written to
 * the shared store as it is.
 */
function counterKey(parts: readonly string[]): string {
	return createHash('sha256').update(parts.join('\n'), 'utf8').digest('hex');
}

/**
 * The shared defence of the platform's public forms (`PUBLIC_FORM_DEFENCE`).
 *
 * Every rule comes from the caller's policy, so each feature keeps its own limits. Counters live on the
 * platform's Redis when one is configured, shared by every API replica like the API throttle's buckets,
 * and in the process otherwise. No route uses the defence unless its caller asks it to.
 */
@Injectable()
export class PublicFormDefenceService implements IPublicFormDefence, OnApplicationShutdown {
	private readonly logger = new Logger(PublicFormDefenceService.name);
	private readonly clock: IPublicFormDefenceClock;
	private readonly challenges: IPublicFormChallengeVerifier;
	private readonly memoryCounters: ThrottlerStorageService | null = null;
	private readonly counters: ThrottlerStorage;
	private readonly sharedAllowances: PublicFormCounters | null = null;
	private readonly localAllowances: MemoryPublicFormCounters;
	private readonly spentChallenges: PublicFormSpentChallenges;

	constructor(
		@Optional() @Inject(EVER_REDIS_CLIENT) redisClient?: RedisClient | null,
		@Optional() @Inject(PUBLIC_FORM_CHALLENGE_VERIFIER) verifier?: IPublicFormChallengeVerifier | null,
		@Optional() @Inject(PUBLIC_FORM_DEFENCE_CLOCK) clock?: IPublicFormDefenceClock | null
	) {
		this.clock = clock ?? SYSTEM_PUBLIC_FORM_DEFENCE_CLOCK;
		this.challenges = verifier ?? new PublicFormProofOfWork(this.clock);
		this.localAllowances = new MemoryPublicFormCounters(this.clock);

		if (redisClient) {
			this.counters = new RedisThrottlerStorage(redisClient);
			this.sharedAllowances = new RedisPublicFormCounters(redisClient, this.clock);
			this.spentChallenges = new RedisPublicFormSpentChallenges(redisClient, this.clock);
			return;
		}

		this.memoryCounters = new ThrottlerStorageService();
		this.counters = this.memoryCounters;
		this.spentChallenges = new MemoryPublicFormSpentChallenges(this.clock);
	}

	/**
	 * Stops the sweep of the in-process counters.
	 */
	onApplicationShutdown(): void {
		this.memoryCounters?.onApplicationShutdown();
	}

	/**
	 * A signed token carrying the form and the time its page is rendered.
	 *
	 * @param formKey The form the page renders.
	 */
	issueRenderToken(formKey: string): string {
		return signPublicFormRenderToken(formKey, this.clock.now());
	}

	/**
	 * The verdict on one submission: the checks that need no counter first, then the visitor's address, which
	 * counts every attempt, then the challenge. Only a submission that passes all of them takes a use of the
	 * allowances of the values it names and of the form, so a challenged or refused one spends nobody's.
	 *
	 * @param submission The submission and the request it came with.
	 * @param policy The caller's own limits.
	 */
	async check(
		submission: IPublicFormSubmission,
		policy?: IPublicFormDefencePolicy
	): Promise<IPublicFormDefenceVerdict> {
		const rules = resolvePublicFormDefencePolicy(policy);
		const tracker = resolveThrottlerTracker(submission.client ?? {}, throttlerTrackerOptions());
		const refusal = this.refusalWithoutCounters(submission, rules, tracker);

		if (refusal !== null) {
			return blocked(refusal);
		}

		const addressHit = await this.count(rules.perAddress, ['address', submission.formKey, tracker]);

		if (addressHit.blocked) {
			return blocked(PublicFormBlockReason.ADDRESS_RATE, addressHit.retryAfterSeconds);
		}

		return this.verdictAfterAddress(submission, rules, addressHit.hits);
	}

	/**
	 * How an answer to a challenge stands for the form, without spending it.
	 *
	 * @param formKey The form the challenge was issued for.
	 * @param answer The challenge token and the visitor's solution.
	 * @param policy The caller's own limits.
	 */
	async verifyChallenge(
		formKey: string,
		answer: IPublicFormChallengeAnswer,
		policy?: IPublicFormDefencePolicy
	): Promise<PublicFormChallengeResult> {
		const rules = resolvePublicFormDefencePolicy(policy);

		if (rules.challenge === null) {
			return PublicFormChallengeResult.WRONG;
		}

		return this.challenges.verify(answer, this.challengeContext(formKey, rules.challenge));
	}

	/** The first rule a submission breaks among those that need no counter, or `null`. */
	private refusalWithoutCounters(
		submission: IPublicFormSubmission,
		rules: ResolvedPublicFormDefencePolicy,
		tracker: string
	): PublicFormBlockReason | null {
		if (isBlockedAddress(tracker, rules.blockedAddresses)) {
			return PublicFormBlockReason.BLOCKED_ADDRESS;
		}

		if (hasBlockedDomain(submission.emails ?? [], rules.blockedDomains)) {
			return PublicFormBlockReason.BLOCKED_DOMAIN;
		}

		if (this.isTrapped(submission, rules)) {
			return PublicFormBlockReason.TRAP_FIELD;
		}

		if (rules.renderToken === null) {
			return null;
		}

		return renderTokenRefusal(submission.renderToken, submission.formKey, rules.renderToken, this.clock.now());
	}

	/** True when the policy has a trap field and the submission filled it in. */
	private isTrapped(submission: IPublicFormSubmission, rules: ResolvedPublicFormDefencePolicy): boolean {
		if (rules.trapField === null) {
			return false;
		}

		return isTrapFilled(submission.fields?.[rules.trapField]);
	}

	/**
	 * The challenge, then the allowances; a solved answer is spent last, once the submission is otherwise
	 * accepted, and the uses taken are given back when it cannot be spent.
	 */
	private async verdictAfterAddress(
		submission: IPublicFormSubmission,
		rules: ResolvedPublicFormDefencePolicy,
		addressHits: number
	): Promise<IPublicFormDefenceVerdict> {
		const context = this.requiredChallenge(submission.formKey, rules, addressHits);

		if (context !== null) {
			const answerVerdict = await this.answerVerdict(submission.challengeAnswer, context);

			if (answerVerdict !== null) {
				return answerVerdict;
			}
		}

		const allowances = await this.takeAllowances(this.allowanceRequests(submission, rules));

		if (allowances.refusal !== null) {
			return allowances.refusal;
		}

		if (context === null) {
			return ACCEPTED;
		}

		const spent = await this.spend(submission.challengeAnswer, context);

		if (spent) {
			return ACCEPTED;
		}

		await this.giveBackAll(allowances.taken);

		return this.challenged(context);
	}

	/** The challenge a submission must answer: past the policy's number of submissions from one address. */
	private requiredChallenge(
		formKey: string,
		rules: ResolvedPublicFormDefencePolicy,
		addressHits: number
	): IPublicFormChallengeContext | null {
		const challenge = rules.challenge;

		if (challenge === null || addressHits <= challenge.afterAddressHits) {
			return null;
		}

		return this.challengeContext(formKey, challenge);
	}

	/**
	 * `null` for a solved answer; otherwise a challenge for none sent or an expired one, a refusal for a
	 * wrong one.
	 */
	private async answerVerdict(
		answer: IPublicFormChallengeAnswer | null | undefined,
		context: IPublicFormChallengeContext
	): Promise<IPublicFormDefenceVerdict | null> {
		if (!answer) {
			return this.challenged(context);
		}

		const result = await this.challenges.verify(answer, context);

		if (result === PublicFormChallengeResult.WRONG) {
			return blocked(PublicFormBlockReason.CHALLENGE_FAILED);
		}

		if (result === PublicFormChallengeResult.EXPIRED) {
			return this.challenged(context);
		}

		return null;
	}

	/** The allowances a submission takes a use of: each value it names that the policy counts, then the form. */
	private allowanceRequests(
		submission: IPublicFormSubmission,
		rules: ResolvedPublicFormDefencePolicy
	): AllowanceRequest[] {
		const requests: AllowanceRequest[] = [];

		for (const [name, rateLimit] of Object.entries(rules.perIdentity)) {
			const value = submission.identities?.[name];

			if (typeof value !== 'string' || value.trim() === '') {
				continue;
			}

			const normalized = value.trim().toLowerCase();
			const key = counterKey(['identity', submission.formKey, name, normalized]);

			requests.push({ key, rateLimit, reason: PublicFormBlockReason.IDENTITY_RATE });
		}

		if (rules.perForm !== null) {
			const key = counterKey(['form', submission.formKey]);

			requests.push({ key, rateLimit: rules.perForm, reason: PublicFormBlockReason.FORM_RATE });
		}

		return requests;
	}

	/** Takes one use of each allowance; on the first one with none left, gives back what it took. */
	private async takeAllowances(requests: readonly AllowanceRequest[]): Promise<AllowanceOutcome> {
		const taken: TakenUse[] = [];

		for (const request of requests) {
			const { store, allowance } = await this.takeUse(request);

			if (!isGrantedUse(allowance)) {
				await this.giveBackAll(taken);

				return { taken: [], refusal: blocked(request.reason, allowance.retryAfterSeconds) };
			}

			taken.push({ receipt: allowance.receipt, store });
		}

		return { taken, refusal: null };
	}

	/**
	 * One use from the shared store, or from this process while the shared store cannot answer: an allowance
	 * kept per replica for a while is better than refusing every visitor during a Redis outage.
	 */
	private async takeUse(
		request: AllowanceRequest
	): Promise<{ store: PublicFormCounters; allowance: PublicFormAllowance }> {
		const { key, rateLimit } = request;

		if (this.sharedAllowances !== null) {
			try {
				const allowance = await this.sharedAllowances.take(key, rateLimit.limit, rateLimit.windowMs);

				return { store: this.sharedAllowances, allowance };
			} catch (error) {
				this.logger.warn(`Shared allowance store unavailable, counting in this process: ${messageOf(error)}`);
			}
		}

		const allowance = await this.localAllowances.take(key, rateLimit.limit, rateLimit.windowMs);

		return { store: this.localAllowances, allowance };
	}

	/** Gives back uses taken for a submission that is not accepted after all. */
	private async giveBackAll(taken: readonly TakenUse[]): Promise<void> {
		for (const use of taken) {
			try {
				await use.store.giveBack(use.receipt);
			} catch (error) {
				this.logger.warn(`Could not give back an allowance use: ${messageOf(error)}`);
			}
		}
	}

	/** A new challenge for the visitor. */
	private async challenged(context: IPublicFormChallengeContext): Promise<IPublicFormDefenceVerdict> {
		const challenge = await this.challenges.issue(context);

		return { outcome: PublicFormDefenceOutcome.CHALLENGE, challenge };
	}

	/**
	 * Spends a solved challenge, so one answer lets one submission through; `false` when it was spent before
	 * or its spending cannot be kept until the challenge expires.
	 *
	 * Unlike an allowance, the use is never recorded in this process alone while Redis is configured: an answer
	 * known to one replica only would be accepted again by the others, and by all of them once Redis is back.
	 * When Redis cannot record it, or the in-process store is full, the visitor gets a new challenge.
	 */
	private async spend(
		answer: IPublicFormChallengeAnswer | null | undefined,
		context: IPublicFormChallengeContext
	): Promise<boolean> {
		if (!answer) {
			return false;
		}

		const key = counterKey(['challenge', context.formKey, answer.token]);

		try {
			const expiresAt = await this.spentUntil(answer, context);

			return await this.spentChallenges.spend(key, expiresAt);
		} catch (error) {
			this.logger.warn(`Could not record a solved challenge, asking a new one: ${messageOf(error)}`);

			return false;
		}
	}

	/**
	 * How long a spent answer stays spent: until the expiry its challenge was issued with, which a later
	 * policy with a longer life does not move; for a verifier that cannot tell, the current policy's lifetime.
	 */
	private async spentUntil(
		answer: IPublicFormChallengeAnswer,
		context: IPublicFormChallengeContext
	): Promise<number> {
		const signedExpiry = await this.challenges.expiresAt?.(answer);

		if (typeof signedExpiry === 'number') {
			return signedExpiry;
		}

		return this.clock.now() + context.lifetimeMs;
	}

	private challengeContext(
		formKey: string,
		challenge: Required<IPublicFormChallengePolicy>
	): IPublicFormChallengeContext {
		return { formKey, difficultyBits: challenge.difficultyBits, lifetimeMs: challenge.lifetimeMs };
	}

	/** Counts one submission against a limit; a rule that is off counts nothing. */
	private async count(rateLimit: IPublicFormRateLimit | null, parts: readonly string[]): Promise<CountedHit> {
		if (rateLimit === null) {
			return NOT_COUNTED;
		}

		const record = await this.counters.increment(
			counterKey(parts),
			rateLimit.windowMs,
			rateLimit.limit,
			rateLimit.windowMs,
			COUNTER_NAME
		);

		return {
			hits: record.totalHits,
			blocked: record.isBlocked,
			retryAfterSeconds: record.timeToBlockExpire
		};
	}
}

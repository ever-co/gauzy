import { createHash, randomBytes } from 'node:crypto';
import {
	IPublicFormChallenge,
	IPublicFormChallengeAnswer,
	IPublicFormChallengeContext,
	IPublicFormChallengeVerifier,
	PUBLIC_FORM_PROOF_OF_WORK,
	PublicFormChallengeResult
} from '@gauzy/contracts';
import { signPurposeToken, TokenPurposeEnum, verifyPurposeToken } from '../auth/purpose-token';
import { IPublicFormDefenceClock } from './public-form-defence.clock';

/** Random bytes in a challenge, so two challenges issued in the same millisecond differ. */
const CHALLENGE_SALT_BYTES = 16;

/** A solution is the visitor's counter: decimal digits, short enough to hash cheaply. */
const SOLUTION_PATTERN = /^\d{1,20}$/;

/** The claims of a challenge token. */
interface ChallengeClaims {
	readonly form: string;
	readonly bits: number;
	readonly at: number;
	/** When the challenge stops being answerable, fixed when it is issued. */
	readonly until: number;
	readonly salt: string;
}

/**
 * The number of leading zero bits of a digest.
 *
 * @param digest The bytes to count in.
 */
export function leadingZeroBits(digest: Uint8Array): number {
	let bits = 0;

	for (const byte of digest) {
		if (byte !== 0) {
			return bits + Math.clz32(byte) - 24;
		}

		bits += 8;
	}

	return bits;
}

/**
 * The SHA-256 digest an answer is judged by: of `<token>:<solution>`.
 *
 * @param answer The challenge token and the visitor's solution.
 */
export function proofOfWorkDigest(answer: IPublicFormChallengeAnswer): Buffer {
	return createHash('sha256').update(`${answer.token}:${answer.solution}`, 'utf8').digest();
}

/** The claims of a challenge token issued here, or `null` for anything else. */
function claimsOf(token: string): ChallengeClaims | null {
	let claims: ChallengeClaims;

	try {
		claims = verifyPurposeToken<ChallengeClaims>(token, TokenPurposeEnum.PUBLIC_FORM_CHALLENGE, {
			requiredClaims: ['form', 'salt']
		});
	} catch {
		return null;
	}

	const wholeBits = Number.isInteger(claims.bits);
	const hasTime = Number.isFinite(claims.at);
	const hasExpiry = Number.isFinite(claims.until);

	if (wholeBits && hasTime && hasExpiry) {
		return claims;
	}

	return null;
}

/**
 * The built-in challenge: the visitor's browser spends a moment of work that is nothing for one person and
 * expensive for a program sending thousands of submissions. Nothing leaves the platform.
 */
export class PublicFormProofOfWork implements IPublicFormChallengeVerifier {
	constructor(private readonly clock: IPublicFormDefenceClock) {}

	/**
	 * A signed challenge for the form, at the context's difficulty.
	 *
	 * @param context The form, the difficulty and the lifetime.
	 */
	async issue(context: IPublicFormChallengeContext): Promise<IPublicFormChallenge> {
		const now = this.clock.now();
		const claims: ChallengeClaims = {
			form: context.formKey,
			bits: context.difficultyBits,
			at: now,
			until: now + context.lifetimeMs,
			salt: randomBytes(CHALLENGE_SALT_BYTES).toString('base64url')
		};
		const token = signPurposeToken(TokenPurposeEnum.PUBLIC_FORM_CHALLENGE, { ...claims });

		return { kind: PUBLIC_FORM_PROOF_OF_WORK, token, difficultyBits: context.difficultyBits };
	}

	/**
	 * How an answer stands: wrong when the token is not a challenge of this form or the work is not done,
	 * expired past the expiry signed at issue, when the policy now asks a shorter life or more work.
	 *
	 * @param answer The challenge token and the visitor's solution.
	 * @param context The form, the difficulty and the lifetime.
	 */
	async verify(
		answer: IPublicFormChallengeAnswer,
		context: IPublicFormChallengeContext
	): Promise<PublicFormChallengeResult> {
		const claims = claimsOf(answer.token);

		if (claims === null || claims.form !== context.formKey) {
			return PublicFormChallengeResult.WRONG;
		}

		const wellFormed = SOLUTION_PATTERN.test(String(answer.solution));

		if (!wellFormed) {
			return PublicFormChallengeResult.WRONG;
		}

		const zeroBits = leadingZeroBits(proofOfWorkDigest(answer));

		if (zeroBits < claims.bits) {
			return PublicFormChallengeResult.WRONG;
		}

		if (this.hasExpired(claims, context)) {
			return PublicFormChallengeResult.EXPIRED;
		}

		return PublicFormChallengeResult.SOLVED;
	}

	/**
	 * The expiry signed in the answer's challenge, which no later policy moves; `null` for a token not issued here.
	 *
	 * @param answer The challenge token and the visitor's solution.
	 */
	async expiresAt(answer: IPublicFormChallengeAnswer): Promise<number | null> {
		const claims = claimsOf(answer.token);

		if (claims === null) {
			return null;
		}

		return claims.until;
	}

	/** Past its signed expiry, older than the policy allows now, or easier than it asks now. */
	private hasExpired(claims: ChallengeClaims, context: IPublicFormChallengeContext): boolean {
		const now = this.clock.now();
		const pastExpiry = now > claims.until;
		const tooOld = now - claims.at > context.lifetimeMs;
		const tooEasy = claims.bits < context.difficultyBits;

		return pastExpiry || tooOld || tooEasy;
	}
}

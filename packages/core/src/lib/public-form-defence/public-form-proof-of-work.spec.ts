import {
	IPublicFormChallengeAnswer,
	IPublicFormChallengeContext,
	PUBLIC_FORM_PROOF_OF_WORK,
	PublicFormChallengeResult
} from '@gauzy/contracts';
import { leadingZeroBits, proofOfWorkDigest, PublicFormProofOfWork } from './public-form-proof-of-work';

const FORM = 'careers:acme:designer';
const ISSUED_AT = Date.UTC(2026, 10, 2, 9, 0, 0);

/** Finds the counter a visitor's browser would send for a challenge token. */
function solve(token: string, bits: number): IPublicFormChallengeAnswer {
	for (let counter = 0; ; counter++) {
		const answer = { token, solution: String(counter) };

		if (leadingZeroBits(proofOfWorkDigest(answer)) >= bits) {
			return answer;
		}
	}
}

/** A counter that does not answer the challenge. */
function wrongAnswer(token: string, bits: number): IPublicFormChallengeAnswer {
	for (let counter = 0; ; counter++) {
		const answer = { token, solution: String(counter) };

		if (leadingZeroBits(proofOfWorkDigest(answer)) < bits) {
			return answer;
		}
	}
}

describe('leadingZeroBits', () => {
	it('counts the zero bits before the first set bit', () => {
		expect(leadingZeroBits(Uint8Array.from([0x80]))).toBe(0);
		expect(leadingZeroBits(Uint8Array.from([0x01, 0xff]))).toBe(7);
		expect(leadingZeroBits(Uint8Array.from([0x00, 0x00, 0x10]))).toBe(19);
		expect(leadingZeroBits(Uint8Array.from([0x00, 0x00]))).toBe(16);
	});
});

describe('PublicFormProofOfWork', () => {
	let now: number;
	const proofOfWork = new PublicFormProofOfWork({ now: () => now });
	const context: IPublicFormChallengeContext = { formKey: FORM, difficultyBits: 8, lifetimeMs: 300_000 };

	beforeEach(() => {
		now = ISSUED_AT;
	});

	it('issues a signed challenge at the asked difficulty', async () => {
		const challenge = await proofOfWork.issue(context);

		expect(challenge.kind).toBe(PUBLIC_FORM_PROOF_OF_WORK);
		expect(challenge.difficultyBits).toBe(8);
		expect(challenge.token).toEqual(expect.any(String));
		expect((await proofOfWork.issue(context)).token).not.toBe(challenge.token);
	});

	it('accepts the work done', async () => {
		const challenge = await proofOfWork.issue(context);

		await expect(proofOfWork.verify(solve(challenge.token, 8), context)).resolves.toBe(
			PublicFormChallengeResult.SOLVED
		);
	});

	it('refuses work not done, a solution that is no counter and a challenge of another form', async () => {
		const challenge = await proofOfWork.issue(context);
		const otherForm = await proofOfWork.issue({ ...context, formKey: 'careers:acme:engineer' });

		await expect(proofOfWork.verify(wrongAnswer(challenge.token, 8), context)).resolves.toBe(
			PublicFormChallengeResult.WRONG
		);
		await expect(proofOfWork.verify({ token: challenge.token, solution: '12ab' }, context)).resolves.toBe(
			PublicFormChallengeResult.WRONG
		);
		await expect(proofOfWork.verify(solve(otherForm.token, 8), context)).resolves.toBe(
			PublicFormChallengeResult.WRONG
		);
		await expect(proofOfWork.verify({ token: 'junk', solution: '1' }, context)).resolves.toBe(
			PublicFormChallengeResult.WRONG
		);
	});

	it('asks again once the challenge is past its lifetime', async () => {
		const challenge = await proofOfWork.issue(context);
		const answer = solve(challenge.token, 8);

		now = ISSUED_AT + context.lifetimeMs + 1;

		await expect(proofOfWork.verify(answer, context)).resolves.toBe(PublicFormChallengeResult.EXPIRED);
	});

	it('asks again when the policy became harder than the challenge', async () => {
		const challenge = await proofOfWork.issue(context);
		const answer = solve(challenge.token, 8);

		await expect(proofOfWork.verify(answer, { ...context, difficultyBits: 12 })).resolves.toBe(
			PublicFormChallengeResult.EXPIRED
		);
	});

	it('keeps the expiry signed at issue, however long the policy later lets challenges live', async () => {
		const challenge = await proofOfWork.issue(context);
		const answer = solve(challenge.token, 8);

		now = ISSUED_AT + context.lifetimeMs + 1;

		await expect(proofOfWork.verify(answer, { ...context, lifetimeMs: 3_600_000 })).resolves.toBe(
			PublicFormChallengeResult.EXPIRED
		);
	});

	it('tells the expiry signed in a challenge, and nothing for a token not issued here', async () => {
		const challenge = await proofOfWork.issue(context);

		await expect(proofOfWork.expiresAt({ token: challenge.token, solution: '0' })).resolves.toBe(
			ISSUED_AT + context.lifetimeMs
		);
		await expect(proofOfWork.expiresAt({ token: 'junk', solution: '0' })).resolves.toBeNull();
	});
});

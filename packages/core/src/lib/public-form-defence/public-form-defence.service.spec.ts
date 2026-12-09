import { Inject, Injectable, Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createClient } from 'redis';
import {
	IPublicFormChallenge,
	IPublicFormChallengeAnswer,
	IPublicFormChallengeVerifier,
	IPublicFormDefence,
	IPublicFormDefencePolicy,
	IPublicFormDefenceVerdict,
	IPublicFormSubmission,
	PUBLIC_FORM_DEFENCE,
	PUBLIC_FORM_PROOF_OF_WORK,
	PublicFormBlockReason,
	PublicFormChallengeResult,
	PublicFormDefenceOutcome
} from '@gauzy/contracts';
import { IPublicFormDefenceClock, PUBLIC_FORM_DEFENCE_CLOCK } from './public-form-defence.clock';
import { PUBLIC_FORM_COUNTERS_MEMORY_MAX_ENTRIES } from './public-form-defence.counters';
import { PublicFormDefenceModule } from './public-form-defence.module';
import { PublicFormDefenceService } from './public-form-defence.service';
import { leadingZeroBits, proofOfWorkDigest } from './public-form-proof-of-work';

const FORM = 'careers:acme:designer';
const MARIE = '203.0.113.7';
const START = Date.UTC(2026, 10, 2, 9, 0, 0);

type RedisClient = ReturnType<typeof createClient>;

/** A clock the test moves by hand. */
class ControlledClock implements IPublicFormDefenceClock {
	current = START;

	now(): number {
		return this.current;
	}

	advance(milliseconds: number): void {
		this.current += milliseconds;
	}
}

/** Finds the counter a visitor's browser would send for a proof-of-work challenge. */
function solve(challenge: IPublicFormChallenge): IPublicFormChallengeAnswer {
	for (let counter = 0; ; counter++) {
		const answer = { token: challenge.token, solution: String(counter) };

		if (leadingZeroBits(proofOfWorkDigest(answer)) >= (challenge.difficultyBits ?? 0)) {
			return answer;
		}
	}
}

/** A counter that does not answer the challenge. */
function wrongAnswer(challenge: IPublicFormChallenge): IPublicFormChallengeAnswer {
	for (let counter = 0; ; counter++) {
		const answer = { token: challenge.token, solution: String(counter) };

		if (leadingZeroBits(proofOfWorkDigest(answer)) < (challenge.difficultyBits ?? 0)) {
			return answer;
		}
	}
}

const ACCEPT = { outcome: PublicFormDefenceOutcome.ACCEPT };

/** The verdict for a refusal without a wait. */
function blockedFor(reason: PublicFormBlockReason) {
	return { outcome: PublicFormDefenceOutcome.BLOCK, reason };
}

/** The challenge a verdict carries. */
function challengeIn(verdict: IPublicFormDefenceVerdict): IPublicFormChallenge {
	expect(verdict.outcome).toBe(PublicFormDefenceOutcome.CHALLENGE);

	return (verdict as { challenge: IPublicFormChallenge }).challenge;
}

describe('PublicFormDefenceService', () => {
	let clock: ControlledClock;
	let defence: PublicFormDefenceService;

	/** Marie's application, sent five seconds after the page was rendered. */
	function marieApplies(overrides: Partial<IPublicFormSubmission> = {}): IPublicFormSubmission {
		return {
			formKey: FORM,
			client: { ip: MARIE },
			fields: { name: 'Marie', email: 'marie@example.com', faxNumber: '' },
			renderToken: defence.issueRenderToken(FORM),
			emails: ['marie@example.com'],
			...overrides
		};
	}

	/** Renders the page, lets the visitor fill it in for five seconds, and checks the submission. */
	async function submitAfterFiveSeconds(
		overrides: Partial<IPublicFormSubmission> = {},
		policy?: IPublicFormDefencePolicy
	): Promise<IPublicFormDefenceVerdict> {
		const submission = marieApplies(overrides);

		clock.advance(5_000);

		return defence.check(submission, policy);
	}

	beforeEach(() => {
		clock = new ControlledClock();
		defence = new PublicFormDefenceService(null, null, clock);
	});

	afterEach(() => {
		defence.onApplicationShutdown();
		jest.restoreAllMocks();
	});

	it('accepts an honest submission', async () => {
		await expect(submitAfterFiveSeconds()).resolves.toEqual(ACCEPT);
	});

	it('blocks a submission that filled in the trap field', async () => {
		const fields = { name: 'Marie', faxNumber: '+1 555 0100' };

		await expect(submitAfterFiveSeconds({ fields })).resolves.toEqual(blockedFor(PublicFormBlockReason.TRAP_FIELD));
	});

	it('blocks a submission without a render token', async () => {
		await expect(submitAfterFiveSeconds({ renderToken: null })).resolves.toEqual(
			blockedFor(PublicFormBlockReason.RENDER_TOKEN)
		);
	});

	it('blocks a submission with the render token of another form', async () => {
		const renderToken = defence.issueRenderToken('careers:acme:engineer');

		await expect(submitAfterFiveSeconds({ renderToken })).resolves.toEqual(
			blockedFor(PublicFormBlockReason.RENDER_TOKEN)
		);
	});

	it('blocks a submission sent faster than the minimum fill time', async () => {
		const submission = marieApplies();

		clock.advance(1_500);

		await expect(defence.check(submission)).resolves.toEqual(blockedFor(PublicFormBlockReason.FILL_TIME));
	});

	it("follows the caller's own minimum fill time", async () => {
		const submission = marieApplies();

		clock.advance(5_000);

		await expect(defence.check(submission, { renderToken: { minimumFillMs: 8_000 } })).resolves.toEqual(
			blockedFor(PublicFormBlockReason.FILL_TIME)
		);
	});

	it('blocks a page left open longer than a day', async () => {
		const submission = marieApplies();

		clock.advance(24 * 60 * 60 * 1_000 + 1);

		await expect(defence.check(submission)).resolves.toEqual(blockedFor(PublicFormBlockReason.RENDER_TOKEN));
	});

	it('blocks a blocked address and a blocked email domain', async () => {
		const policy: IPublicFormDefencePolicy = {
			blockedAddresses: ['203.0.113.0/24'],
			blockedDomains: ['spam.example']
		};
		const fromBlockedRange = await submitAfterFiveSeconds({}, policy);
		const fromBlockedDomain = await submitAfterFiveSeconds(
			{ client: { ip: '198.51.100.20' }, emails: ['marie@mail.spam.example'] },
			policy
		);

		expect(fromBlockedRange).toEqual(blockedFor(PublicFormBlockReason.BLOCKED_ADDRESS));
		expect(fromBlockedDomain).toEqual(blockedFor(PublicFormBlockReason.BLOCKED_DOMAIN));
	});

	it('blocks the eleventh submission of a minute from one address, and tells when to come back', async () => {
		const policy: IPublicFormDefencePolicy = { challenge: false };
		const verdicts: IPublicFormDefenceVerdict[] = [];

		for (let submission = 0; submission < 11; submission++) {
			verdicts.push(await submitAfterFiveSeconds({}, policy));
		}

		expect(verdicts.slice(0, 10)).toEqual(new Array(10).fill(ACCEPT));
		expect(verdicts[10]).toEqual({
			outcome: PublicFormDefenceOutcome.BLOCK,
			reason: PublicFormBlockReason.ADDRESS_RATE,
			retryAfterSeconds: expect.any(Number)
		});
		expect((verdicts[10] as { retryAfterSeconds: number }).retryAfterSeconds).toBeGreaterThan(0);
	});

	it('counts each form apart: a second form of the same visitor keeps its own allowance', async () => {
		const policy: IPublicFormDefencePolicy = { perAddress: { limit: 1, windowMs: 60_000 }, challenge: false };
		const otherForm = 'careers:acme:engineer';

		await submitAfterFiveSeconds({}, policy);

		const second = await submitAfterFiveSeconds({}, policy);
		const onOtherForm = await submitAfterFiveSeconds(
			{ formKey: otherForm, renderToken: defence.issueRenderToken(otherForm) },
			policy
		);

		expect(second).toMatchObject({ reason: PublicFormBlockReason.ADDRESS_RATE });
		expect(onOtherForm).toEqual(ACCEPT);
	});

	it("blocks submissions over the form's own allowance, whoever sends them", async () => {
		const policy: IPublicFormDefencePolicy = { perForm: { limit: 2, windowMs: 3_600_000 } };

		await submitAfterFiveSeconds({ client: { ip: '198.51.100.1' } }, policy);
		await submitAfterFiveSeconds({ client: { ip: '198.51.100.2' } }, policy);

		const third = await submitAfterFiveSeconds({ client: { ip: '198.51.100.3' } }, policy);

		expect(third).toMatchObject({
			outcome: PublicFormDefenceOutcome.BLOCK,
			reason: PublicFormBlockReason.FORM_RATE
		});
	});

	it('blocks submissions over the limit of a value the caller counts, compared without case', async () => {
		const policy: IPublicFormDefencePolicy = { perIdentity: { email: { limit: 1, windowMs: 86_400_000 } } };

		await submitAfterFiveSeconds({ identities: { email: 'marie@example.com' } }, policy);

		const again = await submitAfterFiveSeconds(
			{ client: { ip: '198.51.100.9' }, identities: { email: ' Marie@Example.com ' } },
			policy
		);
		const someoneElse = await submitAfterFiveSeconds(
			{ client: { ip: '198.51.100.9' }, identities: { email: 'john@example.com' } },
			policy
		);

		expect(again).toMatchObject({ reason: PublicFormBlockReason.IDENTITY_RATE });
		expect(someoneElse).toEqual(ACCEPT);
	});

	it("never lets refused submissions use up an honest visitor's allowance", async () => {
		const policy: IPublicFormDefencePolicy = { perForm: { limit: 1, windowMs: 3_600_000 } };

		for (let attempt = 0; attempt < 5; attempt++) {
			await submitAfterFiveSeconds({ client: { ip: '198.51.100.66' }, renderToken: 'forged' }, policy);
		}

		await expect(submitAfterFiveSeconds({}, policy)).resolves.toEqual(ACCEPT);
	});

	describe('challenge', () => {
		const policy: IPublicFormDefencePolicy = { challenge: { afterAddressHits: 1, difficultyBits: 8 } };

		/** Sends one submission that the policy lets through without a challenge. */
		async function useFreeSubmission(): Promise<void> {
			await expect(submitAfterFiveSeconds({}, policy)).resolves.toEqual(ACCEPT);
		}

		async function askedChallenge(): Promise<IPublicFormChallenge> {
			const verdict = await submitAfterFiveSeconds({}, policy);

			expect(verdict.outcome).toBe(PublicFormDefenceOutcome.CHALLENGE);

			return (verdict as { challenge: IPublicFormChallenge }).challenge;
		}

		it('asks a proof of work past the number of submissions the policy allows freely', async () => {
			await useFreeSubmission();

			const challenge = await askedChallenge();

			expect(challenge).toEqual({
				kind: PUBLIC_FORM_PROOF_OF_WORK,
				token: expect.any(String),
				difficultyBits: 8
			});
		});

		it('accepts the submission sent again with the work done', async () => {
			await useFreeSubmission();

			const answer = solve(await askedChallenge());

			await expect(submitAfterFiveSeconds({ challengeAnswer: answer }, policy)).resolves.toEqual(ACCEPT);
		});

		it('lets one answer through once, and asks again when it is sent a second time', async () => {
			await useFreeSubmission();

			const answer = solve(await askedChallenge());

			await submitAfterFiveSeconds({ challengeAnswer: answer }, policy);

			const replay = await submitAfterFiveSeconds({ challengeAnswer: answer }, policy);

			expect(replay.outcome).toBe(PublicFormDefenceOutcome.CHALLENGE);
		});

		it('blocks a wrong answer', async () => {
			await useFreeSubmission();

			const answer = wrongAnswer(await askedChallenge());

			await expect(submitAfterFiveSeconds({ challengeAnswer: answer }, policy)).resolves.toEqual(
				blockedFor(PublicFormBlockReason.CHALLENGE_FAILED)
			);
		});

		it('asks again when the answer comes after the challenge expired', async () => {
			await useFreeSubmission();

			const answer = solve(await askedChallenge());

			clock.advance(5 * 60 * 1_000);

			const late = await submitAfterFiveSeconds({ challengeAnswer: answer }, policy);

			expect(late.outcome).toBe(PublicFormDefenceOutcome.CHALLENGE);
		});

		it('verifies an answer without spending it', async () => {
			await useFreeSubmission();

			const answer = solve(await askedChallenge());

			await expect(defence.verifyChallenge(FORM, answer, policy)).resolves.toBe(PublicFormChallengeResult.SOLVED);
			await expect(submitAfterFiveSeconds({ challengeAnswer: answer }, policy)).resolves.toEqual(ACCEPT);
		});

		it('uses a bound challenge verifier instead of the built-in proof of work', async () => {
			const verifier: IPublicFormChallengeVerifier = {
				issue: jest.fn(async () => ({ kind: 'TEST_CHALLENGE', token: 'issued' })),
				verify: jest.fn(async (answer: IPublicFormChallengeAnswer) => {
					if (answer.solution === 'right') {
						return PublicFormChallengeResult.SOLVED;
					}

					return PublicFormChallengeResult.WRONG;
				})
			};

			defence.onApplicationShutdown();
			defence = new PublicFormDefenceService(null, verifier, clock);

			await useFreeSubmission();

			await expect(submitAfterFiveSeconds({}, policy)).resolves.toEqual({
				outcome: PublicFormDefenceOutcome.CHALLENGE,
				challenge: { kind: 'TEST_CHALLENGE', token: 'issued' }
			});
			await expect(
				submitAfterFiveSeconds({ challengeAnswer: { token: 'issued', solution: 'right' } }, policy)
			).resolves.toEqual(ACCEPT);
		});

		describe('lifetime', () => {
			const shortLived: IPublicFormDefencePolicy = {
				challenge: { afterAddressHits: 0, difficultyBits: 8, lifetimeMs: 300_000 }
			};
			const longLived: IPublicFormDefencePolicy = {
				challenge: { afterAddressHits: 0, difficultyBits: 8, lifetimeMs: 3_600_000 }
			};

			it('never revives a spent answer when the policy later lets challenges live longer', async () => {
				const answer = solve(challengeIn(await submitAfterFiveSeconds({}, shortLived)));

				await expect(submitAfterFiveSeconds({ challengeAnswer: answer }, shortLived)).resolves.toEqual(ACCEPT);

				clock.advance(360_000);

				const replay = await submitAfterFiveSeconds({ challengeAnswer: answer }, longLived);

				expect(replay.outcome).toBe(PublicFormDefenceOutcome.CHALLENGE);
			});

			it('keeps a spent answer spent until its signed expiry, whatever the policy says when it is spent', async () => {
				const answer = solve(challengeIn(await submitAfterFiveSeconds({}, longLived)));

				await expect(submitAfterFiveSeconds({ challengeAnswer: answer }, shortLived)).resolves.toEqual(ACCEPT);

				clock.advance(360_000);

				const replay = await submitAfterFiveSeconds({ challengeAnswer: answer }, longLived);

				expect(replay.outcome).toBe(PublicFormDefenceOutcome.CHALLENGE);
			});
		});

		it('keeps a spent answer spent however many allowances are counted in the meantime', async () => {
			const everyoneChallenged: IPublicFormDefencePolicy = {
				challenge: { afterAddressHits: 0, difficultyBits: 8 }
			};
			const countEmailsOnly: IPublicFormDefencePolicy = {
				renderToken: false,
				perAddress: false,
				perForm: false,
				challenge: false,
				perIdentity: { email: { limit: 1, windowMs: 3_600_000 } }
			};
			const answer = solve(challengeIn(await submitAfterFiveSeconds({}, everyoneChallenged)));

			await expect(submitAfterFiveSeconds({ challengeAnswer: answer }, everyoneChallenged)).resolves.toEqual(
				ACCEPT
			);

			for (let visitor = 0; visitor <= PUBLIC_FORM_COUNTERS_MEMORY_MAX_ENTRIES; visitor++) {
				const identities = { email: `visitor-${visitor}@example.com` };

				await defence.check({ formKey: FORM, client: { ip: MARIE }, identities }, countEmailsOnly);
			}

			const replay = await submitAfterFiveSeconds({ challengeAnswer: answer }, everyoneChallenged);

			expect(replay.outcome).toBe(PublicFormDefenceOutcome.CHALLENGE);
		});

		it('asks a new challenge instead of accepting an answer the configured Redis cannot record', async () => {
			const redisThatFails = {
				isReady: true,
				multi: () => {
					throw new Error('Connection lost');
				},
				set: async () => {
					throw new Error('Connection lost');
				}
			};

			const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

			jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
			defence.onApplicationShutdown();
			defence = new PublicFormDefenceService(redisThatFails as unknown as RedisClient, null, clock);

			await useFreeSubmission();

			const answer = solve(await askedChallenge());
			const retry = await submitAfterFiveSeconds({ challengeAnswer: answer }, policy);

			expect(retry).toEqual({
				outcome: PublicFormDefenceOutcome.CHALLENGE,
				challenge: { kind: PUBLIC_FORM_PROOF_OF_WORK, token: expect.any(String), difficultyBits: 8 }
			});
			expect((retry as { challenge: IPublicFormChallenge }).challenge.token).not.toBe(answer.token);
			expect(warn).toHaveBeenCalledWith(expect.stringContaining('Could not record a solved challenge'));
		});
	});

	it("turns each rule off with the caller's policy", async () => {
		const policy: IPublicFormDefencePolicy = { trapField: false, renderToken: false };
		const fields = { name: 'Marie', faxNumber: 'filled' };

		await expect(defence.check({ formKey: FORM, client: { ip: MARIE }, fields }, policy)).resolves.toEqual(ACCEPT);
	});

	describe('a field the caller leaves undefined or null', () => {
		it('keeps the default minimum fill time', async () => {
			const submission = marieApplies();

			await expect(defence.check(submission, { renderToken: { minimumFillMs: undefined } })).resolves.toEqual(
				blockedFor(PublicFormBlockReason.FILL_TIME)
			);
		});

		it('keeps the default maximum age of a rendered page', async () => {
			const policy: IPublicFormDefencePolicy = { renderToken: { maxAgeMs: null } };
			const leftOpen = marieApplies();

			await expect(submitAfterFiveSeconds({}, policy)).resolves.toEqual(ACCEPT);

			clock.advance(24 * 60 * 60 * 1_000);

			await expect(defence.check(leftOpen, policy)).resolves.toEqual(
				blockedFor(PublicFormBlockReason.RENDER_TOKEN)
			);
		});

		it('keeps the default lifetime of a challenge', async () => {
			const policy: IPublicFormDefencePolicy = {
				challenge: { afterAddressHits: 0, difficultyBits: 8, lifetimeMs: undefined }
			};
			const answer = solve(challengeIn(await submitAfterFiveSeconds({}, policy)));

			await expect(submitAfterFiveSeconds({ challengeAnswer: answer }, policy)).resolves.toEqual(ACCEPT);
		});

		it('keeps the default number of submissions allowed without a challenge', async () => {
			const policy: IPublicFormDefencePolicy = { challenge: { afterAddressHits: undefined, difficultyBits: 8 } };

			await expect(submitAfterFiveSeconds({}, policy)).resolves.toEqual(ACCEPT);
		});
	});

	describe('allowances', () => {
		const everyoneChallenged: IPublicFormDefencePolicy = {
			perIdentity: { email: { limit: 1, windowMs: 86_400_000 } },
			challenge: { afterAddressHits: 0, difficultyBits: 8 }
		};
		const marieEmail = { email: 'marie@example.com' };

		it("accepts the answered retry: a challenged submission takes no use of the email's allowance", async () => {
			const first = await submitAfterFiveSeconds({ identities: marieEmail }, everyoneChallenged);
			const answer = solve(challengeIn(first));

			await expect(
				submitAfterFiveSeconds({ identities: marieEmail, challengeAnswer: answer }, everyoneChallenged)
			).resolves.toEqual(ACCEPT);
		});

		it("never lets unanswered challenges from someone else spend Marie's allowance", async () => {
			for (let attempt = 0; attempt < 5; attempt++) {
				const verdict = await submitAfterFiveSeconds(
					{ client: { ip: '198.51.100.66' }, identities: marieEmail },
					everyoneChallenged
				);

				expect(verdict.outcome).toBe(PublicFormDefenceOutcome.CHALLENGE);
			}

			const marie = await submitAfterFiveSeconds({ identities: marieEmail }, everyoneChallenged);
			const answer = solve(challengeIn(marie));

			await expect(
				submitAfterFiveSeconds({ identities: marieEmail, challengeAnswer: answer }, everyoneChallenged)
			).resolves.toEqual(ACCEPT);
		});

		it("gives back the email's use when the form's allowance refuses the submission", async () => {
			const policy: IPublicFormDefencePolicy = {
				perIdentity: { email: { limit: 1, windowMs: 86_400_000 } },
				perForm: { limit: 1, windowMs: 3_600_000 }
			};

			await submitAfterFiveSeconds({ client: { ip: '198.51.100.9' } }, policy);

			const refused = await submitAfterFiveSeconds({ identities: marieEmail }, policy);

			clock.advance(3_600_000);

			const later = await submitAfterFiveSeconds({ identities: marieEmail }, policy);

			expect(refused).toMatchObject({ reason: PublicFormBlockReason.FORM_RATE });
			expect(later).toEqual(ACCEPT);
		});

		it("never spends the form's allowance on a challenged submission", async () => {
			const policy: IPublicFormDefencePolicy = {
				perForm: { limit: 1, windowMs: 3_600_000 },
				challenge: { afterAddressHits: 0, difficultyBits: 8 }
			};

			for (let attempt = 0; attempt < 3; attempt++) {
				await submitAfterFiveSeconds({ client: { ip: '198.51.100.66' } }, policy);
			}

			const marie = await submitAfterFiveSeconds({}, policy);
			const answer = solve(challengeIn(marie));

			await expect(submitAfterFiveSeconds({ challengeAnswer: answer }, policy)).resolves.toEqual(ACCEPT);
		});
	});
});

/** A feature's public route that uses the shared defence, the way any other plugin would. */
@Injectable()
class StubApplyRoute {
	constructor(@Inject(PUBLIC_FORM_DEFENCE) private readonly defence: IPublicFormDefence) {}

	renderPage(): string {
		return this.defence.issueRenderToken(FORM);
	}

	submit(submission: IPublicFormSubmission): Promise<IPublicFormDefenceVerdict> {
		return this.defence.check(submission, {
			perAddress: { limit: 2, windowMs: 60_000 },
			challenge: false,
			blockedDomains: ['spam.example']
		});
	}
}

describe('PublicFormDefenceModule', () => {
	/**
	 * The same story told to a defence: an honest application, a filled trap, a missing token, a fast
	 * fill, a blocked domain and one application too many.
	 */
	async function story(
		renderPage: () => string,
		submit: typeof StubApplyRoute.prototype.submit,
		clock: ControlledClock
	) {
		const verdicts: IPublicFormDefenceVerdict[] = [];
		const base = { formKey: FORM, client: { ip: MARIE }, emails: ['marie@example.com'] };
		const fastToken = renderPage();

		clock.advance(5_000);
		verdicts.push(await submit({ ...base, renderToken: renderPage(), fields: { faxNumber: 'x' } }));
		verdicts.push(await submit({ ...base, renderToken: null }));
		verdicts.push(await submit({ ...base, renderToken: fastToken, emails: ['marie@spam.example'] }));

		const freshToken = renderPage();

		verdicts.push(await submit({ ...base, renderToken: freshToken }));
		clock.advance(5_000);
		verdicts.push(await submit({ ...base, renderToken: freshToken }));
		verdicts.push(await submit({ ...base, renderToken: freshToken }));
		verdicts.push(await submit({ ...base, renderToken: freshToken }));

		return verdicts;
	}

	it('gives a stub caller the same verdicts with no other feature loaded', async () => {
		const moduleClock = new ControlledClock();
		const moduleRef = await Test.createTestingModule({
			imports: [PublicFormDefenceModule],
			providers: [StubApplyRoute]
		})
			.overrideProvider(PUBLIC_FORM_DEFENCE_CLOCK)
			.useValue(moduleClock)
			.compile();
		const route = moduleRef.get(StubApplyRoute);

		const directClock = new ControlledClock();
		const direct = new PublicFormDefenceService(null, null, directClock);
		const directRoute = new StubApplyRoute(direct);

		const throughModule = await story(
			() => route.renderPage(),
			(submission) => route.submit(submission),
			moduleClock
		);
		const throughService = await story(
			() => directRoute.renderPage(),
			(submission) => directRoute.submit(submission),
			directClock
		);

		expect(throughModule.map((verdict) => verdict.outcome)).toEqual([
			PublicFormDefenceOutcome.BLOCK,
			PublicFormDefenceOutcome.BLOCK,
			PublicFormDefenceOutcome.BLOCK,
			PublicFormDefenceOutcome.BLOCK,
			PublicFormDefenceOutcome.ACCEPT,
			PublicFormDefenceOutcome.ACCEPT,
			PublicFormDefenceOutcome.BLOCK
		]);
		expect(throughModule).toEqual(throughService);
		expect(moduleRef.get(PUBLIC_FORM_DEFENCE)).toBe(moduleRef.get(PublicFormDefenceService));

		direct.onApplicationShutdown();
		await moduleRef.close();
	});
});

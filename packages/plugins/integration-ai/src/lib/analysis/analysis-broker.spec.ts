import { generateKeyPairSync } from 'node:crypto';
import { AnalysisBroker } from './analysis-broker';
import { checked, type Grant, sha, signed, timestamp } from './analysis-wire';

describe('review-only analysis delegation', () => {
	const owner = { tenant: 'a', org: 'org', actor: 'alice' };
	const input = { employee: 'staff', purpose: 'proposal', confirm: true, brief: 'Test brief' };
	const env = process.env;
	const request = global.fetch;
	let broker: AnalysisBroker;
	let grant: Grant;
	let digest: string;
	let version: string;
	let job: string;
	const read = () => ({ job });
	const returned = () => ({ job, result: { draft: 'For review' } });
	const proof = (action: string, data: object, iat = timestamp()) =>
		signed(
			{ iss: 'gauzy-ai', aud: 'gauzy', job, grant: digest, action, digest: sha(data), iat },
			'gauzy-analysis-proof'
		);

	beforeEach(() => {
		const pair = generateKeyPairSync('ed25519');
		process.env = {
			...env,
			GAUZY_ANALYSIS_ENABLED: 'true',
			GAUZY_REVIEW_HANDOFF_ENABLED: 'false',
			GAUZY_ANALYSIS_PEER_ORIGIN: 'https://ai.example',
			GAUZY_ANALYSIS_RULES: JSON.stringify([
				{
					...owner,
					employee: 'staff',
					revision: 4,
					expires: timestamp() + 500,
					purposes: ['proposal', 'image']
				}
			]),
			GAUZY_ANALYSIS_SIGNING_KEY: pair.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64url'),
			GAUZY_ANALYSIS_PEER_KEY: pair.publicKey.export({ format: 'der', type: 'spki' }).toString('base64url')
		};
		version = 'active membership';
		broker = new AnalysisBroker({ load: async () => ({ version, profile: 'Test skills' }) });
		global.fetch = jest.fn(async (_url: unknown, init?: RequestInit) => {
			const { grant: token } = JSON.parse(String(init?.body));
			grant = checked(token, 'gauzy-analysis-grant') as Grant;
			job = grant.job;
			digest = sha(token);
			return Response.json({ job, state: 'queued' });
		});
	});
	afterEach(() => {
		process.env = env;
		global.fetch = request;
	});

	it.each(['disabled', 'policy', 'peer'])(
		'does not send a stale grant after a roster lookup (%s)',
		async (change) => {
			broker = new AnalysisBroker({
				load: async () => {
					if (change === 'disabled') process.env.GAUZY_ANALYSIS_ENABLED = 'false';
					if (change === 'peer') process.env.GAUZY_ANALYSIS_PEER_ORIGIN = 'https://other.example';
					if (change === 'policy') {
						process.env.GAUZY_ANALYSIS_RULES = JSON.stringify([
							{
								...owner,
								employee: 'staff',
								revision: 5,
								expires: timestamp() + 500,
								purposes: ['proposal']
							}
						]);
					}
					return { version, profile: 'Test skills' };
				}
			});
			await expect(broker.submit(owner, input)).rejects.toThrow('Analysis unavailable');
			expect(global.fetch).not.toHaveBeenCalled();
		}
	);

	it('issues one short scoped grant and only releases the signed result to its owner', async () => {
		await broker.submit(owner, input);
		expect(grant).toMatchObject({
			...owner,
			purpose: 'proposal',
			employee: 'staff',
			revision: 4,
			fields: ['brief', 'profile'],
			prompt: 'review-proposal-1'
		});
		expect(grant.exp - grant.iat).toBe(120);
		expect(JSON.stringify(grant)).not.toContain('Test');
		const token = proof('read', read());
		const attempts = await Promise.allSettled([broker.read(token, read()), broker.read(token, read())]);
		expect(attempts.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
		expect(attempts[0]).toMatchObject({ value: { fields: { brief: 'Test brief', profile: 'Test skills' } } });
		const receipt = proof('return', returned());
		await expect(broker.write(receipt, { job, result: { draft: 'Changed' } })).rejects.toThrow();
		await broker.write(receipt, returned());
		await expect(broker.write(receipt, returned())).rejects.toThrow();
		await expect(broker.review({ ...owner, actor: 'other' }, job)).rejects.toThrow();
		await expect(broker.review({ ...owner, org: 'other' }, job)).rejects.toThrow();
		await expect(broker.review(owner, job)).resolves.toEqual({ ...returned(), state: 'returned' });
		version = 'transferred';
		await expect(broker.review(owner, job)).rejects.toThrow();
	});
	it('keeps a completed result when the post-receipt lookup fails temporarily', async () => {
		const load = jest.fn(async () => ({ version, profile: 'Test skills' }));
		broker = new AnalysisBroker({ load });
		const peer = global.fetch;
		global.fetch = async (url, options) => {
			await peer(url, options);
			await broker.read(proof('read', read()), read());
			await broker.write(proof('return', returned()), returned());
			load.mockRejectedValueOnce(new Error('database busy'));
			return Response.json({ job, state: 'returned' });
		};
		await expect(broker.submit(owner, input)).rejects.toThrow('Analysis unavailable');
		await expect(broker.review(owner, job)).resolves.toEqual({ ...returned(), state: 'returned' });
	});

	it('preserves a returned review on a failed lookup but permanently denies verified loss of access', async () => {
		const load = jest.fn<ReturnType<import('./analysis-broker').LiveAccess['load']>, []>(async () => ({
			version,
			profile: 'Test skills'
		}));
		broker = new AnalysisBroker({ load });
		await broker.submit(owner, input);
		await broker.read(proof('read', read()), read());
		await broker.write(proof('return', returned()), returned());
		load.mockRejectedValueOnce(new Error('database busy'));
		await expect(broker.review(owner, job)).rejects.toThrow('Analysis unavailable');
		await expect(broker.review(owner, job)).resolves.toEqual({ ...returned(), state: 'returned' });
		load.mockResolvedValueOnce(null);
		await expect(broker.review(owner, job)).rejects.toThrow();
		await expect(broker.review(owner, job)).rejects.toThrow();
	});

	it.each(['read', 'return'])('denies a %s callback after the approved peer is withdrawn', async (action) => {
		await broker.submit(owner, input);
		if (action === 'return') await broker.read(proof('read', read()), read());
		delete process.env.GAUZY_ANALYSIS_PEER_ORIGIN;
		const callback =
			action === 'read'
				? broker.read(proof('read', read()), read())
				: broker.write(proof('return', returned()), returned());
		await expect(callback).rejects.toThrow('Analysis unavailable');
		process.env.GAUZY_ANALYSIS_PEER_ORIGIN = 'https://ai.example';
		await expect(broker.review(owner, job)).rejects.toThrow('Analysis unavailable');
	});

	it('rejects a transfer in the queue, even after the employee returns', async () => {
		await broker.submit(owner, input);
		version = 'transferred';
		await expect(broker.read(proof('read', read()), read())).rejects.toThrow();
		version = 'active membership';
		await expect(broker.read(proof('read', read()), read())).rejects.toThrow();
	});
	it('rejects revocation at writeback and never stores the result', async () => {
		await broker.submit(owner, input);
		await broker.read(proof('read', read()), read());
		process.env.GAUZY_ANALYSIS_RULES = '[]';
		await expect(broker.write(proof('return', returned()), returned())).rejects.toThrow();
		await expect(broker.review(owner, job)).rejects.toThrow();
	});
	it('requires the current signed action and proof of this exact grant', async () => {
		await broker.submit(owner, input);
		for (const token of ['tenant', proof('return', read()), proof('read', read(), timestamp() - 45)]) {
			await expect(broker.read(token, read())).rejects.toThrow();
		}
		digest = sha('other grant');
		await expect(broker.read(proof('read', read()), read())).rejects.toThrow();
	});
	it('fails closed on extra source fields, missing consent, images without explicit consent and disabled service', async () => {
		for (const value of [
			{ ...input, actor: 'alice' },
			{ ...input, confirm: false },
			{ ...input, employee: 'other' },
			{ ...input, brief: 'https://internal.example' },
			{ ...input, purpose: 'screening' },
			{ employee: 'staff', purpose: 'image', confirm: true, image: 'not a png' }
		]) {
			await expect(broker.submit(owner, value)).rejects.toThrow();
		}
		process.env.GAUZY_ANALYSIS_ENABLED = 'false';
		await expect(broker.submit(owner, input)).rejects.toThrow();
		expect(global.fetch).not.toHaveBeenCalled();
	});
	it('requires explicit image approval for a valid one-pixel RGB PNG', async () => {
		const request = {
			employee: 'staff',
			purpose: 'image',
			confirm: true,
			image: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYGAAAAAEAAH2FzhVAAAAAElFTkSuQmCC'
		};
		await expect(broker.submit(owner, request)).rejects.toThrow();
		expect(global.fetch).not.toHaveBeenCalled();
		const rules = JSON.parse(process.env.GAUZY_ANALYSIS_RULES!);
		rules[0].images = true;
		process.env.GAUZY_ANALYSIS_RULES = JSON.stringify(rules);
		await expect(broker.submit(owner, request)).resolves.toMatchObject({ state: 'queued' });
	});

	it('hides malformed policy input and does not contact the peer', async () => {
		for (const value of ['[sensitive-policy-fragment', '[null]', 'null']) {
			process.env.GAUZY_ANALYSIS_RULES = value;
			await expect(broker.submit(owner, input)).rejects.toThrow(/^Analysis unavailable$/);
		}
		expect(global.fetch).not.toHaveBeenCalled();
	});

	it('counts failed peer requests against the same per-employee limit', async () => {
		jest.mocked(global.fetch).mockRejectedValue(new Error('offline'));
		for (let i = 0; i < 4; i++) await expect(broker.submit(owner, input)).rejects.toThrow('Analysis unavailable');
		expect(global.fetch).toHaveBeenCalledTimes(3);
	});

	it('bounds per-employee work, including jobs still waiting for a worker', async () => {
		for (let i = 0; i < 3; i++) await broker.submit(owner, input);
		await expect(broker.submit(owner, input)).rejects.toThrow();
		expect(global.fetch).toHaveBeenCalledTimes(3);
	});

	const finished = async () => {
		await broker.submit(owner, input);
		await broker.read(proof('read', read()), read());
		await broker.write(proof('return', returned()), returned());
		return broker.review(owner, job);
	};

	it('lists only live unclaimed versions for the signed-in employee without disclosing samples or results', async () => {
		await expect(broker.inbox(owner, 'staff')).rejects.toThrow();
		process.env.GAUZY_REVIEW_HANDOFF_ENABLED = 'true';
		const { target } = await finished();
		const mine = () => broker.inbox(owner, 'staff');
		expect(await mine()).toEqual({ reviews: [{ purpose: 'proposal', expiresAt: grant.exp, target }] });
		for (const change of [{ org: 'other' }, { actor: 'someone' }, { tenant: 'elsewhere' }]) {
			expect(await broker.inbox({ ...owner, ...change }, 'staff')).toEqual({ reviews: [] });
		}
		expect(await broker.inbox(owner, 'other')).toEqual({ reviews: [] });
		await broker.approveReview(owner, job, { target, confirm: true });
		expect(await mine()).toEqual({ reviews: [] });
		await finished();
		version = 'moved';
		expect(await mine()).toEqual({ reviews: [] });
		await expect(broker.review(owner, job)).rejects.toThrow();
	});
	it('never lists pending or expired reviews and honors the disabled switch', async () => {
		process.env.GAUZY_REVIEW_HANDOFF_ENABLED = 'true';
		await broker.submit(owner, input);
		expect(await broker.inbox(owner, 'staff')).toEqual({ reviews: [] });
		await finished();
		const clock = jest.spyOn(Date, 'now').mockReturnValue(grant.exp * 1000);
		try {
			expect(await broker.inbox(owner, 'staff')).toEqual({ reviews: [] });
		} finally {
			clock.mockRestore();
		}
		process.env.GAUZY_ANALYSIS_ENABLED = 'false';
		await expect(broker.inbox(owner, 'staff')).rejects.toThrow();
	});

	it('rejects invalid envelopes and a fabricated ticket before owner approval', async () => {
		for (const value of [null, undefined, 'brief', []]) {
			await expect(broker.submit(owner, value)).rejects.toThrow('Analysis unavailable');
		}
		expect(global.fetch).not.toHaveBeenCalled();
		process.env.GAUZY_REVIEW_HANDOFF_ENABLED = 'true';
		const { target } = await finished();
		await expect(
			broker.openReview(owner, job, { target, nonce: 'X'.repeat(43), expiresAt: timestamp() + 20 })
		).rejects.toThrow('Analysis unavailable');
	});

	it('keeps handoff off by default and rejects a suggestion without explicit owner approval', async () => {
		expect(await finished()).not.toHaveProperty('target');
		await expect(broker.approveReview(owner, job, { confirm: true, target: {} })).rejects.toThrow();
		process.env.GAUZY_REVIEW_HANDOFF_ENABLED = 'true';
		const { target } = await broker.review(owner, job);
		await expect(broker.approveReview(owner, job, { target, confirm: false })).rejects.toThrow();
		await expect(broker.approveReview(owner, job, { target, confirm: true, command: 'apply' })).rejects.toThrow();
		await expect(broker.openReview(owner, job, returned())).rejects.toThrow();
	});
	it('binds a one-use review to the owner, current object and returned result', async () => {
		process.env.GAUZY_REVIEW_HANDOFF_ENABLED = 'true';
		const { target } = await finished();
		const issue = () => broker.approveReview(owner, job, { confirm: true, target });
		await expect(
			broker.approveReview(owner, job, { confirm: true, target: { ...target, version: '0'.repeat(64) } })
		).rejects.toThrow();
		const [ticket, race] = await Promise.allSettled([issue(), issue()]);
		expect(race.status).toBe('rejected');
		if (ticket.status !== 'fulfilled') throw new Error();
		const receipt = ticket.value;
		expect(JSON.stringify(receipt)).not.toContain('For review');
		expect(receipt.expiresAt).toBeLessThanOrEqual(timestamp() + 30);
		for (const change of [{ org: 'elsewhere' }, { actor: 'other' }, { tenant: 'b' }]) {
			await expect(broker.openReview({ ...owner, ...change }, job, receipt)).rejects.toThrow();
		}
		await expect(broker.openReview(owner, job, { ...receipt, nonce: 'X'.repeat(43) })).rejects.toThrow();
		await expect(
			broker.openReview(owner, job, { ...receipt, target: { ...target, revision: 99 } })
		).rejects.toThrow();
		const open = () => broker.openReview(owner, job, receipt);
		const attempts = await Promise.allSettled([open(), open()]);
		expect(attempts.filter((x) => x.status === 'fulfilled')).toEqual([
			{ status: 'fulfilled', value: { opened: true, target, expiresAt: receipt.expiresAt } }
		]);
		await expect(open()).rejects.toThrow();
		await expect(issue()).rejects.toThrow();
	});
	it.each(['expired', 'transfer', 'rule'] as const)('rejects a stale handoff after %s', async (change) => {
		process.env.GAUZY_REVIEW_HANDOFF_ENABLED = 'true';
		const { target } = await finished();
		const receipt = await broker.approveReview(owner, job, { confirm: true, target });
		const clock = jest.spyOn(Date, 'now');
		try {
			if (change === 'expired') clock.mockReturnValue(receipt.expiresAt * 1000);
			if (change === 'transfer') version = 'other membership';
			if (change === 'rule') process.env.GAUZY_REVIEW_HANDOFF_ENABLED = 'false';
			await expect(broker.openReview(owner, job, receipt)).rejects.toThrow();
		} finally {
			clock.mockRestore();
		}
	});
});

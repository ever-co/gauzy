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
	it('bounds per-employee work, including jobs still waiting for a worker', async () => {
		for (let i = 0; i < 3; i++) await broker.submit(owner, input);
		await expect(broker.submit(owner, input)).rejects.toThrow();
		expect(global.fetch).toHaveBeenCalledTimes(3);
	});
});

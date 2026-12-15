import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { consult, consultationSettings, currentGrant, type ConsultationGrant } from './consultation';

jest.mock('node:fs/promises', () => ({ readFile: jest.fn() }));

const settings = { file: resolve('test-bindings'), allowLoopback: false };
const scope = {
	tenantId: 'tenantA',
	organizationId: 'orgA',
	memberId: 'membershipA',
	linkId: 'linkA',
	instanceId: 'instanceA'
};
const now = () => Math.floor(Date.now() / 1000);
const grant = (): ConsultationGrant => ({
	...scope,
	credential: 'x'.repeat(40),
	apiOrigin: 'https://company.example',
	platformOrigin: 'https://issuer.example',
	consentRef: 'approval',
	sources: ['catalog'],
	expiresAt: now() + 120
});
const run = '01234567-aaaa-4444-aaaa-aaaaaaaaaaaa';
const token = { token: 'signed.test.grant', api_url: 'https://company.example', expires_at: now() + 240 };
const answer = {
	run,
	status: 'completed',
	answer: 'Amber',
	evidence: [{ source: 'catalog', record_id: 'record1', observed_at: 10 }]
};

function fake(...replies: unknown[]) {
	let index = 0;
	return jest.fn(async (_url: string, _options: RequestInit) => {
		const i = index++;
		return Response.json(replies[i], { status: i === 1 ? 202 : 200 });
	});
}

const initialGrant = grant();
const ask = (send: ReturnType<typeof fake>, refresh = async () => initialGrant) =>
	consult(refresh, 'Which colour?', run, send as unknown as typeof fetch, AbortSignal.timeout(3000));

describe('company consultation', () => {
	it('is default-off, exact opt-in and subordinate to both master switches', () => {
		const env = {
			EVER_CONNECT_ENABLED: 'true',
			GAUZY_SI_CHAT_ENABLED: 'true',
			GAUZY_SI_CHAT_BINDINGS_FILE: settings.file
		};
		expect(consultationSettings({})).toBeNull();
		expect(consultationSettings({ ...env, GAUZY_SI_CHAT_ENABLED: 'True' })).toBeNull();
		expect(consultationSettings({ ...env, EVER_CONNECT_ENABLED: 'false' })).toBeNull();
		expect(consultationSettings({ ...env, GAUZY_AI_CHAT_ENABLED: 'false' })).toBeNull();
		expect(consultationSettings(env)).toEqual(settings);
	});

	it('requires the current tenant, organization, instance, link, approved origin and grant', async () => {
		const mockFile = readFile as jest.Mock;
		for (const change of [
			{ tenantId: 'tenantB' },
			{ organizationId: 'orgB' },
			{ instanceId: 'other' },
			{ linkId: 'previous' },
			{ consentRef: '' },
			{ credential: '' },
			{ expiresAt: 0 },
			{ sources: [] },
			{ apiOrigin: 'https://user@other.example' },
			{ platformOrigin: 'https://issuer.example/extra' },
			{ apiOrigin: 'http://127.0.0.1:8080' }
		]) {
			mockFile.mockResolvedValue(Buffer.from(JSON.stringify([{ ...grant(), ...change }])));
			await expect(currentGrant(settings, scope)).rejects.toThrow();
		}
		mockFile.mockResolvedValue(Buffer.from(JSON.stringify([grant(), { ...grant(), linkId: 'other' }])));
		await expect(currentGrant(settings, scope)).rejects.toThrow();
		mockFile.mockResolvedValue(Buffer.from(JSON.stringify([{ ...grant(), memberId: 'wrong' }])));
		expect((await currentGrant(settings, scope)).memberId).toBe(scope.memberId);
	});

	it('sends only an approved question, binds one member and treats evidence as structured data', async () => {
		const send = fake(token, { run, stream: 'https://untrusted.example' }, { run, status: 'running' }, answer);
		const result = await ask(send);
		expect(result).toEqual({
			answer: 'Amber',
			evidence: [{ source: 'catalog', recordId: 'record1', observedAt: 10 }]
		});
		const calls = send.mock.calls;
		expect(calls[0][0]).toBe('https://issuer.example/v1/instances/me/tenant-links/linkA/si-app-tokens');
		expect(JSON.parse(String(calls[0][1].body))).toEqual({
			person: { local: { member_id: 'membershipA' } },
			scopes: ['si:ask']
		});
		expect(calls[1][0]).toBe('https://company.example/v1/app-clients/runs');
		expect(JSON.parse(String(calls[1][1].body))).toEqual({ input: 'Which colour?' });
		expect(calls[1][1].headers).toMatchObject({
			Authorization: 'Bearer signed.test.grant',
			'Idempotency-Key': expect.stringMatching(/^[\da-f]{64}$/)
		});
		expect(calls[3][0]).toBe('https://company.example/v1/app-clients/runs/' + run);
		expect(calls.every(([, init]) => init.redirect === 'error' && init.credentials === 'omit')).toBe(true);
		expect(JSON.stringify(calls.slice(1))).not.toContain(grant().credential);
	});

	it('rejects stale grants, a foreign URL and unsafe run paths before forwarding anything further', async () => {
		for (const bad of [
			{ ...token, expires_at: now() + 600 },
			{ ...token, expires_at: 0 },
			{ ...token, api_url: 'https://other.example' }
		]) {
			const send = fake(bad);
			await expect(ask(send)).rejects.toThrow();
			expect(send).toHaveBeenCalledTimes(1);
		}
		const send = fake(token, { run: '../foreign' });
		await expect(ask(send)).rejects.toThrow();
		expect(send).toHaveBeenCalledTimes(2);
	});

	it('refuses mismatched, unapproved and oversized responses and never projects ungrounded text', async () => {
		for (const result of [
			{ ...answer, run: 'another' },
			{ ...answer, evidence: [{ ...answer.evidence[0], source: 'hr' }] },
			{ ...answer, answer: 'x'.repeat(66000) },
			{ ...answer, status: 'failed' }
		]) {
			await expect(ask(fake(token, { run }, result))).rejects.toThrow();
		}
		expect(await ask(fake(token, { run }, { ...answer, evidence: [] }))).toEqual({ answer: null, evidence: [] });
	});

	it('rechecks the membership and grant before releasing an in-flight answer', async () => {
		const initial = grant();
		let count = 0;
		const refresh = async () => (++count < 4 ? initial : { ...initial, memberId: 'replacement' });
		await expect(ask(fake(token, { run }, answer), refresh)).rejects.toThrow();
	});

	it('stops only the observed run when the caller disconnects during a read', async () => {
		const abort = new AbortController();
		const send = fake(token, { run });
		send.mockImplementationOnce(async () => Response.json(token))
			.mockImplementationOnce(async () => Response.json({ run }, { status: 202 }))
			.mockImplementationOnce(async () => {
				abort.abort();
				throw new Error('disconnected');
			})
			.mockImplementationOnce(async () => Response.json({ status: 'stopped' }));
		await expect(
			consult(async () => initialGrant, 'Question', run, send as unknown as typeof fetch, abort.signal)
		).rejects.toThrow();
		expect(send.mock.calls[3][0]).toBe(initialGrant.apiOrigin + '/v1/app-clients/runs/' + run + '/stop');
		expect(send.mock.calls[3][1].signal?.aborted).toBe(false);
	});

	it('does no work after cancellation or a denied first check', async () => {
		const send = fake();
		await expect(
			ask(send, async () => {
				throw new Error('denied');
			})
		).rejects.toThrow();
		await expect(
			consult(async () => grant(), 'Question', run, send as unknown as typeof fetch, AbortSignal.abort())
		).rejects.toThrow();
		expect(send).not.toHaveBeenCalled();
	});
});

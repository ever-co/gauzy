import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
	approvedTitle,
	companyProfiles,
	consult,
	consultationSettings,
	currentGrant,
	DeniedApproval,
	StaleApproval,
	type ConsultationGrant
} from './consultation';
import { reviewedDocumentTitle } from './document-title';
import { publishedTitle } from './public-title';

jest.mock('node:fs/promises', () => ({ readFile: jest.fn() }));

const settings = {
	file: resolve('test-bindings'),
	allowLoopback: false,
	profiles: false,
	evidence: false,
	documents: false
};
const scope = {
	tenantId: 'tenantA',
	organizationId: 'orgA',
	memberId: 'membershipA',
	linkId: 'linkA',
	everOrgId: 'companyA',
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

	it('releases the slot when the access refresh after acceptance stalls', async () => {
		const controller = new AbortController();
		const send = fake(token, { run }, { status: 'stopped' });
		const refresh = async () => {
			if (send.mock.calls.length < 2) return initialGrant;
			queueMicrotask(() => controller.abort(new Error('deadline')));
			return new Promise<ConsultationGrant>(() => {});
		};
		await expect(
			consult(
				refresh,
				'Question',
				run,
				send as unknown as typeof fetch,
				controller.signal,
				undefined,
				async () => initialGrant
			)
		).rejects.toThrow('deadline');
		expect(send.mock.calls[2][0]).toBe(initialGrant.apiOrigin + '/v1/app-clients/runs/' + run + '/stop');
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

const adminGrant = (): ConsultationGrant => {
	const permission = {
		org: 'companyA',
		credential: 'a'.repeat(40),
		consentRef: 'admin-consent',
		expiresAt: now() + 120
	};
	return {
		...grant(),
		sources: ['gauzy'],
		administration: permission,
		evidence: {
			...permission,
			credential: 'b'.repeat(40),
			consentRef: 'source-consent',
			roles: ['editor'],
			articleId: run
		}
	};
};
const admin = adminGrant();
const refresh = async () => admin;
const work = { scope: 'work:memberA', profile: 'work' };
const product = { scope: 'company:companyA', profile: 'product' };
const catalog = {
	policy: 'a'.repeat(64),
	revision: 5,
	available: { profiles: [work, product], links: ['other', 'linkA'] },
	selected: { profiles: [work], links: ['other'] }
};
const change = { revision: 5, policy: catalog.policy, enabled: true, profiles: ['product'] };
function transport(...replies: unknown[]) {
	let index = 0;
	const mock = jest.fn(async (_url: string, _init: RequestInit) => {
		const reply = replies[index++];
		return reply instanceof Response ? reply : Response.json(reply);
	});
	return { mock, send: mock as unknown as typeof fetch };
}
describe('administrator approvals', () => {
	it('requires separate opt-ins, current grants and credentials dedicated to this organization and operation', async () => {
		const mounted = (row: ConsultationGrant) =>
			(readFile as jest.Mock).mockResolvedValue(Buffer.from(JSON.stringify([row])));
		mounted(admin);
		expect((await currentGrant(settings, scope)).administration).toBeUndefined();
		expect((await currentGrant(settings, scope)).evidence).toBeUndefined();
		const on = { ...settings, profiles: true, evidence: true };
		expect((await currentGrant(on, scope)).evidence?.roles).toEqual(['editor']);
		for (const invalid of [{ org: 'other' }, { credential: admin.evidence!.credential }, { expiresAt: 0 }]) {
			mounted({ ...admin, administration: { ...admin.administration!, ...invalid } });
			expect((await currentGrant(on, scope)).administration).toBeUndefined();
		}
		mounted({ ...admin, evidence: { ...admin.evidence!, roles: [] } });
		expect((await currentGrant(on, scope)).evidence).toBeUndefined();
		const { send, mock } = transport();
		await expect(companyProfiles(async () => grant(), send)).rejects.toThrow();
		await expect(
			approvedTitle(
				async () => grant(),
				async () => null,
				send
			)
		).rejects.toThrow();
		expect(mock).not.toHaveBeenCalled();
	});

	it('projects only company controls and preserves Work profiles and unrelated application links on update and disconnect', async () => {
		const selected = { profiles: [work, product], links: ['other', 'linkA'] };
		const connected = { ...catalog, revision: 6, selected };
		const detached = { ...connected, revision: 7, selected: { ...selected, links: ['other'] } };
		const { mock, send } = transport(catalog, catalog, connected, connected, detached);
		expect(await companyProfiles(refresh, send)).toEqual({
			...change,
			enabled: false,
			profiles: [],
			available: ['product']
		});
		const view = await companyProfiles(refresh, send, change);
		expect(view).toEqual({ ...change, revision: 6, available: ['product'] });
		await companyProfiles(refresh, send, { ...change, revision: 6, enabled: false, profiles: [] });
		const calls = mock.mock.calls;
		expect(calls.map(([, init]) => init.method)).toEqual(['GET', 'GET', 'PUT', 'GET', 'PUT']);
		for (const [url, init] of calls) {
			expect(url).toBe('https://issuer.example/v1/inference/organizations/companyA');
			expect(init.headers).toMatchObject({ Authorization: 'Bearer ' + admin.administration!.credential });
			expect(init.redirect).toEqual('error');
		}
		expect(JSON.parse(String(calls[2][1].body))).toEqual({ policy: catalog.policy, revision: 5, selected });
		expect(JSON.parse(String(calls[4][1].body))).toEqual({
			policy: catalog.policy,
			revision: 6,
			selected: detached.selected
		});
	});

	it('refuses missing approval before dispatch and missing catalog selections before any write', async () => {
		const denied = transport(catalog);
		await expect(
			companyProfiles(async () => ({ ...admin, administration: undefined }), denied.send)
		).rejects.toThrow('company_consultation_unavailable');
		expect(denied.mock).not.toHaveBeenCalled();
		for (const missing of [{ available: null }, { selected: null }, { selected: [] }]) {
			const invalid = transport({ ...catalog, ...missing });
			await expect(companyProfiles(refresh, invalid.send, change)).rejects.toThrow(
				'company_consultation_unavailable'
			);
			expect(invalid.mock).toHaveBeenCalledTimes(1);
		}
	});

	it('rejects stale input, foreign selections, changed authority and concurrent writes without retry', async () => {
		for (const edit of [
			{ revision: 3 },
			{ policy: 'b'.repeat(64) },
			{ profiles: ['work'] },
			{ profiles: ['other'] },
			{ profiles: ['product', 'product'] }
		]) {
			const { mock, send } = transport(catalog);
			await expect(companyProfiles(refresh, send, { ...change, ...edit })).rejects.toThrow();
			expect(mock).toHaveBeenCalledTimes(1);
		}
		const foreign = transport(catalog);
		await expect(companyProfiles(refresh, foreign.send, { ...change, profiles: ['work'] })).rejects.toBeInstanceOf(
			DeniedApproval
		);
		const denied = transport(new Response(null, { status: 403 }));
		await expect(companyProfiles(refresh, denied.send)).rejects.toBeInstanceOf(DeniedApproval);
		const conflict = transport(catalog, new Response(null, { status: 409 }));
		await expect(companyProfiles(refresh, conflict.send, change)).rejects.toBeInstanceOf(StaleApproval);
		expect(conflict.mock).toHaveBeenCalledTimes(2);
		let n = 0;
		const revoked = transport(catalog);
		await expect(
			companyProfiles(async () => (++n < 4 ? admin : { ...admin, linkId: 'other' }), revoked.send, change)
		).rejects.toThrow();
		expect(revoked.mock).toHaveBeenCalledTimes(1);
	});

	it('rechecks the grant and title before retrying identical bytes on a bounded clock refusal', async () => {
		const refusal = () =>
			Response.json({ code: 'future_observation' }, { status: 422, headers: { 'retry-after': '1' } });
		const read = jest.fn(async () => 'Public guide');
		const preview = await approvedTitle(refresh, read, undefined);
		if (!('approval' in preview)) throw new Error();
		const change = { action: 'publish' as const, approval: preview.approval };
		const retry = transport(refusal(), { accepted: true });
		const register = jest.fn(async () => undefined);
		const different = transport(refusal(), { accepted: true });
		const twice = transport(refusal(), refusal(), { accepted: true });
		const edited = jest
			.fn(async () => 'Private title')
			.mockResolvedValueOnce('Public guide')
			.mockResolvedValueOnce('Public guide');
		const lost = transport(refusal(), { accepted: true });
		const moved = async () => (lost.mock.mock.calls.length ? { ...admin, linkId: 'other' } : admin);
		const revoked = transport(refusal(), { accepted: true });
		let active = admin;
		const readDuringRetry = async () => {
			if (revoked.mock.mock.calls.length) active = { ...admin, evidence: undefined };
			return 'Public guide';
		};
		await Promise.all([
			expect(approvedTitle(refresh, read, retry.send, change, 'evidence', register)).resolves.toEqual({
				accepted: true
			}),
			expect(approvedTitle(refresh, edited, different.send, change)).rejects.toBeInstanceOf(StaleApproval),
			expect(approvedTitle(refresh, read, twice.send, change)).rejects.toThrow(),
			expect(approvedTitle(moved, read, lost.send, change)).rejects.toThrow(),
			expect(approvedTitle(async () => active, readDuringRetry, revoked.send, change)).rejects.toThrow(
				'company_consultation_unavailable'
			)
		]);
		expect(retry.mock).toHaveBeenCalledTimes(2);
		expect(register).toHaveBeenCalledTimes(1);
		expect(active.evidence).toBeUndefined();
		expect(retry.mock.mock.calls[0][1].body).toBe(retry.mock.mock.calls[1][1].body);
		expect(retry.mock.mock.calls[0][1].signal).toBe(retry.mock.mock.calls[1][1].signal);
		expect(different.mock).toHaveBeenCalledTimes(1);
		expect(lost.mock).toHaveBeenCalledTimes(1);
		expect(revoked.mock).toHaveBeenCalledTimes(1);
		expect(twice.mock).toHaveBeenCalledTimes(2);
	});

	it('rejects invalid time hints, ordinary input errors and profile retries', async () => {
		const read = async () => 'Public guide';
		const preview = await approvedTitle(refresh, read, undefined);
		if (!('approval' in preview)) throw new Error();
		for (const [seconds, code] of [
			['1', 'invalid'],
			['01', 'future_observation'],
			['4', 'future_observation']
		]) {
			const denied = transport(Response.json({ code }, { status: 422, headers: { 'retry-after': seconds } }));
			await expect(
				approvedTitle(refresh, read, denied.send, { action: 'publish', approval: preview.approval })
			).rejects.toThrow();
			expect(denied.mock).toHaveBeenCalledTimes(1);
		}
		const profile = transport(
			Response.json({ code: 'future_observation' }, { status: 422, headers: { 'retry-after': '1' } })
		);
		await expect(companyProfiles(refresh, profile.send)).rejects.toThrow();
		expect(profile.mock).toHaveBeenCalledTimes(1);
	});

	it('requires fresh review of the exact source, title, member and audience before any delivery', async () => {
		const { mock, send } = transport();
		const preview = await approvedTitle(refresh, async () => 'Public guide', send);
		if (!('approval' in preview)) throw new Error();
		const edit = { action: 'publish' as const, approval: preview.approval };
		for (const row of [
			{ ...admin, organizationId: 'foreign' },
			{ ...admin, memberId: 'other' },
			{ ...admin, evidence: { ...admin.evidence!, roles: ['other'] } }
		]) {
			await expect(
				approvedTitle(
					async () => row,
					async () => 'Public guide',
					send,
					edit
				)
			).rejects.toBeInstanceOf(StaleApproval);
		}
		for (const title of ['Changed guide', null, 'secret token', 'https://invalid', 'a@example.org', '<img>']) {
			await expect(approvedTitle(refresh, async () => title, send, edit)).rejects.toThrow();
		}
		await expect(
			approvedTitle(refresh, async () => 'Public guide', send, { ...edit, approval: '1.bad' })
		).rejects.toBeInstanceOf(StaleApproval);
		expect(mock).not.toHaveBeenCalled();
	});

	it('sends only reviewed titles and higher revision replacements and tombstones from the source grant', async () => {
		const { mock, send } = transport(...Array(3).fill({ accepted: true }));
		const clock = jest.spyOn(Date, 'now').mockReturnValue(Date.now());
		try {
			for (const title of ['Public guide', 'Updated guide', null]) {
				clock.mockReturnValue(Date.now() + 1);
				const read = async () => title;
				const preview = await approvedTitle(refresh, read, send);
				if (!('approval' in preview)) throw new Error();
				expect(preview.title).toBe(title);
				const action = title ? 'publish' : 'withdraw';
				if (!title)
					await expect(
						approvedTitle(refresh, read, send, { action: 'publish', approval: preview.approval })
					).rejects.toThrow();
				await approvedTitle(refresh, read, send, { action, approval: preview.approval });
			}
			const bodies = mock.mock.calls.map(([url, init]) => {
				expect(url).toBe('https://company.example/v1/ingest/deliveries');
				expect(init.headers).toMatchObject({ Authorization: 'Bearer ' + admin.evidence!.credential });
				const body = JSON.parse(String(init.body));
				expect(body).toEqual({
					source: 'gauzy',
					kind: 'help-center-title',
					record_id: run,
					roles: ['editor'],
					revision: expect.any(Number),
					observed_at: expect.any(Number),
					expires_at: admin.evidence!.expiresAt,
					text: body.text
				});
				return body;
			});
			expect(bodies.map((b) => b.text)).toEqual(['Public guide', 'Updated guide', null]);
			expect(bodies[2].revision).toBeGreaterThan(bodies[1].revision);
			expect(bodies[1].revision).toBeGreaterThan(bodies[0].revision);
		} finally {
			clock.mockRestore();
		}
	});
});

describe('public title projection', () => {
	it('queries one published title and excludes foreign, private, nested, project, draft, archived and removed rows', async () => {
		const db = new DatabaseSync(':memory:');
		const sql = {
			dialect: 'sqlite',
			q: (column: string) => '"' + column + '"',
			ph: () => '?',
			run: async (query: string, params: string[]) => ({ rows: db.prepare(query).all(...params) })
		};
		const read = (tenant = 'tenant', org = 'org', id = 'item') => publishedTitle(sql, tenant, org, id);
		try {
			const common =
				'id TEXT, tenantId TEXT, organizationId TEXT, parentId TEXT, deletedAt TEXT, isActive INTEGER, isArchived INTEGER';
			db.exec('CREATE TABLE knowledge_base (' + common + ', privacy TEXT)');
			db.exec(
				'CREATE TABLE knowledge_base_article (' +
					common +
					', categoryId TEXT, name TEXT, privacy INTEGER, draft INTEGER)'
			);
			db.exec('CREATE TABLE knowledge_base_article_project (knowledgeBaseArticleId TEXT)');
			db.exec("INSERT INTO knowledge_base VALUES ('cat','tenant','org',NULL,NULL,1,0,'eye-outline')");
			db.exec(
				"INSERT INTO knowledge_base_article VALUES ('item','tenant','org',NULL,NULL,1,0,'cat','Public title',0,0)"
			);
			expect(await read()).toBe('Public title');
			expect(await read('other')).toBeNull();
			expect(await read('tenant', 'other')).toBeNull();
			expect(await read('tenant', 'org', "' OR 1=1")).toBeNull();
			for (const statement of [
				"UPDATE knowledge_base SET privacy='eye-off-outline'",
				"UPDATE knowledge_base SET organizationId='other'",
				'UPDATE knowledge_base SET isActive=0',
				"UPDATE knowledge_base SET parentId='other'",
				'UPDATE knowledge_base_article SET privacy=1',
				'UPDATE knowledge_base_article SET draft=1',
				"UPDATE knowledge_base_article SET parentId='other'",
				'UPDATE knowledge_base_article SET isArchived=1',
				"UPDATE knowledge_base_article SET deletedAt='yesterday'",
				"INSERT INTO knowledge_base_article_project VALUES ('item')"
			]) {
				db.exec('SAVEPOINT mutation');
				db.exec(statement);
				expect(await read()).toBeNull();
				db.exec('ROLLBACK TO mutation; RELEASE mutation');
			}
		} finally {
			db.close();
		}
	});
});

describe('independent Docs approvals', () => {
	const documents = {
		org: 'companyA',
		documentId: run,
		contentRevision: 7,
		credential: 'd'.repeat(40),
		consentRef: 'docs-approval',
		expiresAt: now() + 120,
		roles: ['editor']
	};
	it('never infers Docs access from Help Center consent, or vice versa', async () => {
		const enable = { ...settings, documents: true, evidence: true };
		const read = async (delta: object, opts = enable) => {
			(readFile as jest.Mock).mockResolvedValue(Buffer.from(JSON.stringify([{ ...admin, documents, ...delta }])));
			return currentGrant(opts, scope);
		};
		expect((await read({}, { ...enable, documents: false })).documents).toBeUndefined();
		expect((await read({}, { ...enable, evidence: false })).evidence).toBeUndefined();
		expect((await read({}, { ...enable, evidence: false })).documents).toEqual(documents);
		for (const invalid of [
			{ org: 'other' },
			{ contentRevision: 0 },
			{ contentRevision: 1.5 },
			{ documentId: 'bad' },
			{ expiresAt: 0 },
			{ roles: [] },
			{ roles: ['editor', 'editor'] }
		]) {
			const result = await read({ documents: { ...documents, ...invalid } });
			expect(result.documents).toBeUndefined();
			expect(result.evidence).toEqual(admin.evidence);
		}
		const duplicate = await read({ documents: { ...documents, credential: admin.evidence!.credential } });
		expect(duplicate.documents).toBeUndefined();
		expect(duplicate.evidence).toBeUndefined();
	});

	it('selects only the name of the approved revision and refuses restricted or linked pages', async () => {
		const db = new DatabaseSync(':memory:');
		const sql = {
			dialect: 'sqlite',
			q: (name: string) => '"' + name + '"',
			ph: () => '?',
			run: async (query: string, params: string[]) => ({ rows: db.prepare(query).all(...params) })
		};
		const read = (tenant = 'tenant', org = 'org', id = 'item', revision = 7) =>
			reviewedDocumentTitle(sql, tenant, org, id, revision);
		try {
			db.exec(`CREATE TABLE document (tenantId TEXT, organizationId TEXT, id TEXT, name TEXT, contentRevision INTEGER,
                kind TEXT, source TEXT, visibility TEXT, status TEXT, reviewStatus TEXT, knowledgeStatus TEXT, reviewedAt TEXT,
                isActive INTEGER, isArchived INTEGER, searchable INTEGER, deletedAt TEXT, parentId TEXT, organizationTeamId TEXT,
                storageKey TEXT, storageProvider TEXT, externalSource TEXT, externalId TEXT, contentHtml TEXT);
                CREATE TABLE document_link(documentId TEXT);
                CREATE TABLE document_share(documentId TEXT);
                CREATE TABLE document_version(documentId TEXT, name TEXT);
                INSERT INTO document_version VALUES ('item','Hidden revision');
                INSERT INTO document VALUES ('tenant','org','item','Time policy',7,'PAGE','EDITOR','ORGANIZATION','READY',
                'APPROVED','INDEXED','2026-01-01',1,0,1,NULL,NULL,NULL,NULL,NULL,NULL,NULL,'Employee attachment');`);
			expect(await read()).toBe('Time policy');
			expect(await read('other')).toBeNull();
			expect(await read('tenant', 'other')).toBeNull();
			expect(await read('tenant', 'org', 'other')).toBeNull();
			expect(await read('tenant', 'org', 'item', 6)).toBeNull();
			for (const clause of [
				"kind='FILE'",
				"source='IMPORT'",
				"source='CHAT'",
				"visibility='PRIVATE'",
				"visibility='TEAM'",
				"status='FAILED'",
				"knowledgeStatus='EXCLUDED'",
				"reviewStatus='PENDING'",
				'reviewedAt=NULL',
				'searchable=0',
				'isArchived=1',
				'isActive=0',
				"parentId='nested'",
				"organizationTeamId='team'",
				"deletedAt='today'",
				"storageKey='file'",
				"storageProvider='LOCAL'",
				"externalId='employee'",
				"externalSource='upload'"
			]) {
				db.exec('SAVEPOINT document_case');
				db.exec('UPDATE document SET ' + clause);
				expect(await read()).toBeNull();
				db.exec('ROLLBACK TO document_case; RELEASE document_case');
			}
			for (const table of ['document_share', 'document_link']) {
				db.exec('SAVEPOINT link_case');
				db.exec('INSERT INTO ' + table + " VALUES ('item')");
				expect(await read()).toBeNull();
				db.exec('ROLLBACK TO link_case; RELEASE link_case');
			}
		} finally {
			db.close();
		}
	});

	it.each(['preview', 'initial read', 'registration', 'final read'])(
		'refuses an in-place grant change during %s even with fresh objects and a valid title digest',
		async (phase) => {
			const original = adminGrant();
			const lookup = async () => ({ ...original });
			const preview = await approvedTitle(lookup, async () => 'Reviewed guide', undefined);
			if (!('approval' in preview)) throw new Error();
			const { send, mock } = transport({ accepted: true });
			let registered = false;
			const register = async (grant: ConsultationGrant) => {
				registered = true;
				if (phase === 'registration') grant.administration = undefined;
			};
			const read = async (grant: ConsultationGrant) => {
				if (phase === 'preview' || phase === (registered ? 'final read' : 'initial read')) {
					grant.administration = undefined;
				}
				return 'Reviewed guide';
			};
			const change = phase === 'preview' ? undefined : { action: 'publish' as const, approval: preview.approval };
			await expect(approvedTitle(lookup, read, send, change, 'evidence', register)).rejects.toThrow(
				'company_consultation_unavailable'
			);
			expect(registered).toBe(phase === 'registration' || phase === 'final read');
			expect(mock).not.toHaveBeenCalled();
		}
	);

	it('honors cancellation during a clock refusal before any retry or second registration', async () => {
		const preview = await approvedTitle(refresh, async () => 'Reviewed guide', undefined);
		if (!('approval' in preview)) throw new Error();
		const controller = new AbortController();
		const changed = { action: 'publish' as const, approval: preview.approval };
		const register = jest.fn(async () => undefined);
		const send = jest.fn(async () => {
			setImmediate(() => controller.abort());
			return Response.json({ code: 'future_observation' }, { status: 422, headers: { 'retry-after': '3' } });
		});
		const timer = jest.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal);
		try {
			await expect(
				approvedTitle(
					refresh,
					async () => 'Reviewed guide',
					send as unknown as typeof fetch,
					changed,
					'evidence',
					register
				)
			).rejects.toMatchObject({ name: 'AbortError' });
			expect(send).toHaveBeenCalledTimes(1);
			expect(register).toHaveBeenCalledTimes(1);
			expect(timer).toHaveBeenCalledTimes(1);
		} finally {
			timer.mockRestore();
		}
	});

	it.each(['initial grant', 'initial read', 'registration', 'final read', 'final grant'])(
		'uses one deadline and never delivers late when the %s stalls',
		async (phase) => {
			const preview = await approvedTitle(refresh, async () => 'Reviewed guide', undefined);
			if (!('approval' in preview)) throw new Error();
			const change = { action: 'publish' as const, approval: preview.approval };
			const { send, mock } = transport({ accepted: true });
			const controller = new AbortController();
			let release: () => void = () => undefined;
			const hold = <T>(value: T) =>
				new Promise<T>((resolve) => {
					release = () => resolve(value);
					queueMicrotask(() => controller.abort(new Error('deadline')));
				});
			let registered = false;
			let readAfterRegistration = false;
			const lookup = async () =>
				phase === 'initial grant' || (readAfterRegistration && phase === 'final grant') ? hold(admin) : admin;
			const register = async () => {
				if (phase === 'registration') await hold(undefined);
				registered = true;
			};
			const read = async () => {
				readAfterRegistration = registered;
				return phase === (registered ? 'final read' : 'initial read')
					? hold('Reviewed guide')
					: 'Reviewed guide';
			};
			const timer = jest.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal);
			try {
				const result = approvedTitle(lookup, read, send, change, 'evidence', register).then(
					() => 'sent',
					(error) => error.message
				);
				await new Promise<void>((resolve) => setImmediate(resolve));
				const outcome = await Promise.race([result, Promise.resolve('still waiting')]);
				release();
				await new Promise<void>((resolve) => setImmediate(resolve));
				expect(await result).toBe('deadline');
				expect(outcome).toBe('deadline');
				expect(timer).toHaveBeenCalledTimes(1);
				expect(timer).toHaveBeenCalledWith(8000);
				expect(mock).not.toHaveBeenCalled();
			} finally {
				release();
				timer.mockRestore();
			}
		}
	);

	it.each(['documents', 'evidence'] as const)(
		'refuses %s delivery if authority changes during the last source read',
		async (source) => {
			const original = { ...admin, documents };
			const preview = await approvedTitle(
				async () => original,
				async () => 'Reviewed guide',
				undefined,
				undefined,
				source
			);
			if (!('approval' in preview)) throw new Error();
			const change = { action: 'publish' as const, approval: preview.approval };
			for (const replacement of [
				{ ...original, linkId: 'other' },
				{ ...original, memberId: 'other' },
				{ ...original, [source]: undefined }
			]) {
				const { send, mock } = transport({ accepted: true });
				let current: ConsultationGrant = original;
				let registered = false;
				const register = jest.fn(async () => {
					registered = true;
				});
				const read = async () => {
					if (registered) current = replacement;
					return 'Reviewed guide';
				};
				await expect(approvedTitle(async () => current, read, send, change, source, register)).rejects.toThrow(
					'company_consultation_unavailable'
				);
				expect(current).toBe(replacement);
				expect(register).toHaveBeenCalledTimes(1);
				expect(mock.mock.calls.length).toBe(0);
			}
		}
	);

	it('binds the document approval to its revision, source and audience and uses only its own grant', async () => {
		const { mock, send } = transport({ accepted: true }, { accepted: true });
		const grant = { ...admin, documents };
		const refreshDoc = async () => grant;
		const read = async () => 'Time policy';
		const preview = await approvedTitle(refreshDoc, read, send, undefined, 'documents');
		if (!('approval' in preview)) throw new Error();
		const change = { action: 'publish' as const, approval: preview.approval };
		await expect(approvedTitle(refreshDoc, read, send, change, 'evidence')).rejects.toBeInstanceOf(StaleApproval);
		await expect(
			approvedTitle(
				async () => ({ ...grant, documents: { ...documents, contentRevision: 8 } }),
				read,
				send,
				change,
				'documents'
			)
		).rejects.toBeInstanceOf(StaleApproval);
		await expect(approvedTitle(refreshDoc, async () => null, send, change, 'documents')).rejects.toBeInstanceOf(
			StaleApproval
		);
		let reads = 0;
		const restrictedDuringRefresh = async () => (++reads === 1 ? 'Time policy' : null);
		await expect(
			approvedTitle(refreshDoc, restrictedDuringRefresh, send, change, 'documents')
		).rejects.toBeInstanceOf(StaleApproval);
		expect(reads).toBe(2);
		expect(mock).not.toHaveBeenCalled();
		await approvedTitle(refreshDoc, read, send, change, 'documents');
		const withdrawn = await approvedTitle(refreshDoc, async () => null, send, undefined, 'documents');
		if (!('approval' in withdrawn)) throw new Error();
		await approvedTitle(
			refreshDoc,
			async () => null,
			send,
			{ action: 'withdraw', approval: withdrawn.approval },
			'documents'
		);
		for (const [i, [url, init]] of mock.mock.calls.entries()) {
			expect(url).toBe(grant.apiOrigin + '/v1/ingest/deliveries');
			expect(init.headers).toMatchObject({ Authorization: 'Bearer ' + documents.credential });
			expect(JSON.parse(String(init.body))).toEqual({
				source: 'gauzy',
				kind: 'docs-title',
				record_id: 'doc-' + run,
				roles: ['editor'],
				revision: expect.any(Number),
				observed_at: expect.any(Number),
				expires_at: expect.any(Number),
				text: i === 0 ? 'Time policy' : null
			});
		}
	});
});

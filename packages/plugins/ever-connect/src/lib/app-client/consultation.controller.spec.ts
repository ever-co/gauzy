import { readFile } from 'node:fs/promises';
import { ForbiddenException } from '@nestjs/common';
import { RequestContext } from '@gauzy/core';
import { AiChatToolRegistry } from '@gauzy/plugin-ai-chat';
import { PermissionsEnum, RolesEnum } from '@gauzy/contracts';
import type { EverConnectStore } from '../ever-connect.store';
import type { EverConnectOperatorService } from '../ever-connect-operator.service';
import { ConsultationController } from './consultation.controller';

jest.mock('node:fs/promises', () => ({ ...jest.requireActual('node:fs/promises'), readFile: jest.fn() }));
jest.mock('../ever-connect.store', () => ({ EverConnectStore: class {} }));
jest.mock('../ever-connect-operator.service', () => ({ EverConnectOperatorService: class {} }));

const org = '11111111-1111-4111-8111-111111111111';
const foreign = '22222222-2222-4222-8222-222222222222';
const consent = { org: 'platform-org', expiresAt: Math.floor(Date.now() / 1000) + 240, consentRef: 'approval' };
const row = {
	tenantId: 'tenant',
	organizationId: org,
	linkId: 'current',
	instanceId: 'installation',
	credential: 'c'.repeat(40),
	apiOrigin: 'https://company.example',
	platformOrigin: 'https://issuer.example',
	consentRef: 'member',
	expiresAt: consent.expiresAt,
	sources: ['gauzy'],
	administration: { ...consent, credential: 'a'.repeat(40) },
	evidence: {
		...consent,
		credential: 'e'.repeat(40),
		roles: ['viewer'],
		articleId: '33333333-3333-4333-8333-333333333333'
	}
};
function setup(watchTitles = false) {
	(readFile as jest.Mock).mockResolvedValue(Buffer.from(JSON.stringify([row])));
	const store = {
		sql: {
			q: (key: string) => key,
			ph: () => '?',
			run: jest.fn(async () => ({ rows: [] })),
			insertIgnore: jest.fn(async (_table: string, _values: unknown) => true)
		},
		isMember: jest.fn(
			async (tenant: string, organization: string, user: string) =>
				tenant === 'tenant' && organization === org && user === 'local'
		),
		connection: async () => ({ status: 'connected', platformInstanceId: 'installation' }),
		linkOf: async () => ({
			tenantId: 'tenant',
			organizationId: org,
			everOrgId: 'platform-org',
			status: 'linked',
			linkId: 'current'
		}),
		consultationMember: jest.fn(async (): Promise<string | null> => 'membership'),
		consultationDocumentTitle: jest.fn(async (): Promise<string | null> => 'Employee handbook'),
		consultationTitle: jest.fn(async () => 'Public guide')
	};
	const operator = { isOperator: async () => false };
	const send = jest.fn(async (_url: string, _init: RequestInit) => Response.json({ accepted: true }));
	const controller = new ConsultationController(
		store as unknown as EverConnectStore,
		operator as unknown as EverConnectOperatorService,
		{ file: __filename, allowLoopback: false, profiles: true, evidence: true, documents: true, watchTitles },
		send as unknown as typeof fetch,
		{ EVER_CONNECT_ENABLED: 'true', GAUZY_SI_CHAT_ENABLED: 'true' }
	);
	controller.onModuleInit();
	const req = (role: RolesEnum = RolesEnum.ADMIN, headers: Record<string, string> = {}) =>
		({
			user: { id: 'local', tenantId: 'tenant', role: { name: role } },
			headers
		}) as unknown as Parameters<ConsultationController['available']>[0];
	return { controller, store, send, req };
}

describe('organization consultation access', () => {
	afterEach(() => {
		AiChatToolRegistry.clear();
		jest.restoreAllMocks();
	});

	it('registers only an explicit tool and rechecks the approved member and grant before releasing a result', async () => {
		const { controller, store, send } = setup();
		const tool = AiChatToolRegistry.resolveConsultation()!;
		expect((await AiChatToolRegistry.resolveAll({})).tools).toEqual({});
		const run = '44444444-4444-4444-8444-444444444444';
		send.mockResolvedValueOnce(
			Response.json({
				token: 'signed.test.grant',
				api_url: row.apiOrigin,
				expires_at: Math.floor(Date.now() / 1000) + 240
			})
		)
			.mockResolvedValueOnce(Response.json({ run }, { status: 202 }))
			.mockResolvedValueOnce(
				Response.json({
					run,
					status: 'completed',
					answer: 'Public guide',
					evidence: [{ source: 'gauzy', record_id: 'one', observed_at: 20 }]
				})
			);
		const turn = {
			tenantId: row.tenantId,
			organizationId: org,
			userId: 'local',
			conversationId: foreign,
			requestId: run,
			question: 'Explicit question',
			signal: AbortSignal.timeout(3000),
			checkAccess: jest.fn(async () => {})
		};
		expect(await tool(turn)).toEqual({
			answer: 'Public guide',
			evidence: [{ source: 'gauzy', recordId: 'one', observedAt: 20 }]
		});
		expect(turn.checkAccess).toHaveBeenCalledTimes(4);
		expect(store.consultationMember).toHaveBeenCalledTimes(4);
		expect(JSON.parse(String(send.mock.calls[0][1].body))).toEqual({
			person: { local: { member_id: 'membership' } },
			scopes: ['si:ask']
		});
		expect(JSON.parse(String(send.mock.calls[1][1].body))).toEqual({ input: 'Explicit question' });
		await expect(tool(turn)).rejects.toMatchObject({ status: 429 });
		expect(send).toHaveBeenCalledTimes(3);
		controller.onModuleDestroy();
		expect(AiChatToolRegistry.resolveConsultation()).toBeUndefined();
	});

	it('keeps no request id of a caller who may not consult', async () => {
		const { controller, store, send } = setup();
		const tool = AiChatToolRegistry.resolveConsultation()!;
		store.consultationMember.mockResolvedValue(null);
		const turn = {
			tenantId: row.tenantId,
			organizationId: org,
			userId: 'outsider',
			conversationId: foreign,
			requestId: '55555555-5555-4555-8555-555555555555',
			question: 'Explicit question',
			signal: AbortSignal.timeout(3000),
			checkAccess: async () => {}
		};
		await expect(tool(turn)).rejects.toMatchObject({ status: 503 });
		await expect(tool(turn)).rejects.toMatchObject({ status: 503 });
		expect((controller as unknown as { used: Map<string, number> }).used.size).toBe(0);
		expect(send).not.toHaveBeenCalled();
	});

	it('discards the protected answer when the source list narrows before delivery', async () => {
		const { send } = setup();
		const run = '44444444-4444-4444-8444-444444444444';
		send.mockResolvedValueOnce(
			Response.json({
				token: 'signed.test.grant',
				api_url: row.apiOrigin,
				expires_at: Math.floor(Date.now() / 1000) + 240
			})
		)
			.mockResolvedValueOnce(Response.json({ run }, { status: 202 }))
			.mockImplementationOnce(async () => {
				(readFile as jest.Mock).mockResolvedValue(
					Buffer.from(JSON.stringify([{ ...row, sources: ['other'] }]))
				);
				return Response.json({
					run,
					status: 'completed',
					answer: 'do-not-release',
					evidence: [{ source: 'gauzy', record_id: 'one', observed_at: 20 }]
				});
			});
		const tool = AiChatToolRegistry.resolveConsultation()!;
		await expect(
			tool({
				tenantId: row.tenantId,
				organizationId: org,
				userId: 'local',
				conversationId: foreign,
				requestId: run,
				question: 'Explicit question',
				signal: AbortSignal.timeout(3000),
				checkAccess: async () => {}
			})
		).rejects.toMatchObject({ status: 503 });
		expect(send).toHaveBeenCalledTimes(3);
	});
	it('keeps administration hidden for ordinary members and checks both current permissions', async () => {
		const access = jest.spyOn(RequestContext, 'hasPermissions').mockReturnValue(false);
		const { controller, req, send } = setup();
		expect(await controller.available(req(RolesEnum.EMPLOYEE), org)).toEqual({ available: true });
		expect(await controller.available(req(), org)).toEqual({ available: true });
		await expect(controller.profiles(req(), org)).rejects.toBeInstanceOf(ForbiddenException);
		expect(access).toHaveBeenCalledWith([PermissionsEnum.AI_CHAT_ACCESS, PermissionsEnum.INTEGRATION_EDIT]);
		access.mockReturnValue(true);
		expect(await controller.available(req(), org)).toEqual({ available: true, profiles: true, evidence: true });
		await expect(controller.title(req(RolesEnum.EMPLOYEE), org)).rejects.toBeInstanceOf(ForbiddenException);
		expect(send).not.toHaveBeenCalled();
	});
	it('blocks foreign organizations and mismatched headers before accessing the approved article or any service', async () => {
		jest.spyOn(RequestContext, 'hasPermissions').mockReturnValue(true);
		const { controller, req, store, send } = setup();
		await expect(controller.profiles(req(), foreign)).rejects.toBeInstanceOf(ForbiddenException);
		await expect(controller.title(req(RolesEnum.ADMIN, { 'tenant-id': 'other' }), org)).rejects.toBeInstanceOf(
			ForbiddenException
		);
		await expect(
			controller.title(req(RolesEnum.ADMIN, { 'organization-id': foreign }), org)
		).rejects.toBeInstanceOf(ForbiddenException);
		expect(store.consultationTitle).not.toHaveBeenCalled();
		expect(send).not.toHaveBeenCalled();
	});
	it.each([false, true])('registers obligations only while title monitoring is enabled (%s)', async (enabled) => {
		jest.spyOn(RequestContext, 'hasPermissions').mockReturnValue(true);
		const { controller, req, store, send } = setup(enabled);
		try {
			const preview = await controller.title(req(), org);
			if (!('approval' in preview)) throw new Error();
			await controller.updateTitle(req(), org, { action: 'publish', approval: preview.approval });
			expect(store.sql.insertIgnore).toHaveBeenCalledTimes(enabled ? 1 : 0);
			if (enabled) {
				expect(store.sql.insertIgnore).toHaveBeenCalledWith(
					'ever_connect_title_watch',
					expect.objectContaining({
						memberId: 'membership',
						organizationId: org,
						source: 'evidence',
						state: 'watch'
					})
				);
				expect(store.sql.insertIgnore.mock.invocationCallOrder[0]).toBeLessThan(
					send.mock.invocationCallOrder[0]
				);
			}
			expect(send).toHaveBeenCalledTimes(1);
		} finally {
			controller.onModuleDestroy();
		}
	});
	it('takes the article id from the mount and refuses to publish a preview after membership ends', async () => {
		jest.spyOn(RequestContext, 'hasPermissions').mockReturnValue(true);
		const { controller, req, store, send } = setup();
		const data = await controller.title(req(), org);
		expect(data).toMatchObject({ title: 'Public guide', roles: ['viewer'] });
		expect(store.consultationTitle).toHaveBeenCalledWith('tenant', org, row.evidence.articleId);
		if (!('approval' in data)) throw new Error();
		store.consultationMember.mockResolvedValue(null);
		await expect(
			controller.updateTitle(req(), org, { action: 'publish', approval: data.approval })
		).rejects.toThrow();
		expect(send).not.toHaveBeenCalled();
	});
	it('requires Docs read and manage independently of the Help Center permission', async () => {
		const allowed = jest
			.spyOn(RequestContext, 'hasPermissions')
			.mockImplementation((permissions) => !permissions.includes(PermissionsEnum.DOCS_MANAGE));
		const { controller, store, send, req } = setup();
		const documents = {
			...consent,
			documentId: row.evidence.articleId,
			credential: 'd'.repeat(40),
			contentRevision: 7,
			roles: ['editor']
		};
		(readFile as jest.Mock).mockResolvedValue(Buffer.from(JSON.stringify([{ ...row, documents }])));
		expect(await controller.available(req(), org)).not.toHaveProperty('documents');
		await expect(controller.documentTitle(req(), org)).rejects.toBeInstanceOf(ForbiddenException);
		expect(store.consultationDocumentTitle).not.toHaveBeenCalled();
		allowed.mockImplementation((permissions) => !permissions.includes(PermissionsEnum.ORG_HELP_CENTER_EDIT));
		expect(await controller.available(req(), org)).toEqual({ available: true, profiles: true, documents: true });
		await expect(controller.title(req(), org)).rejects.toBeInstanceOf(ForbiddenException);
		const preview = await controller.documentTitle(req(), org);
		if (!('approval' in preview)) throw new Error();
		expect(store.consultationDocumentTitle).toHaveBeenCalledWith('tenant', org, documents.documentId, 7);
		allowed.mockReturnValue(false);
		await expect(
			controller.updateDocumentTitle(req(), org, { action: 'publish', approval: preview.approval })
		).rejects.toBeInstanceOf(ForbiddenException);
		expect(send).not.toHaveBeenCalled();
		allowed.mockReturnValue(true);
		await controller.updateDocumentTitle(req(), org, { action: 'publish', approval: preview.approval });
		expect(send).toHaveBeenCalledTimes(1);
		expect(JSON.parse(String(send.mock.calls[0][1].body))).toMatchObject({
			kind: 'docs-title',
			text: 'Employee handbook'
		});
	});
});

import 'reflect-metadata';
import { DataSource, EntitySchema } from 'typeorm';
import { RequestContext } from '@gauzy/core';
import { AiChatService, type IStreamChatArgs } from '../ai-chat.service';
import { loadAiSdk } from '../esm-loader';
import { AiChatConversationController } from './ai-chat-conversation.controller';
import { AiChatConversationService } from './ai-chat-conversation.service';
import { currentHistoryOwner } from './history-owner';

// Keep the real stream entry point and stop before loading a provider or any tool.
jest.mock('../esm-loader', () => ({ loadAiSdk: jest.fn() }));
jest.mock('../tools/gauzy-api-client', () => ({ GauzyApiClient: class {} }));
jest.mock('../tools/gauzy-tools', () => ({ buildGauzyTools: jest.fn(), GAUZY_TOOLS_REQUIRING_APPROVAL: [] }));
jest.mock('../tools/client-tools', () => ({ buildClientTools: jest.fn() }));
jest.mock('../tools/mcp-tools', () => ({ createMcpTools: jest.fn() }));
jest.mock('../credentials/ai-provider-credential.service', () => ({ AiProviderCredentialService: class {} }));

jest.mock('./ai-chat-conversation.entity', () => ({ AiChatConversation: class {} }));
jest.mock('./repositories/type-orm-ai-chat-conversation.repository', () => ({
	TypeOrmAiChatConversationRepository: class {}
}));
jest.mock('./repositories/mikro-orm-ai-chat-conversation.repository', () => ({
	MikroOrmAiChatConversationRepository: class {}
}));

// Exercise actual TypeORM predicates without booting the rest of Gauzy.
const conversation = new EntitySchema({
	name: 'AiChatConversation',
	columns: {
		id: { type: 'uuid', primary: true },
		tenantId: { type: String },
		userId: { type: String },
		organizationId: { type: String, nullable: true },
		title: { type: String },
		messages: { type: 'text' },
		updatedAt: { type: Date, updateDate: true },
		deletedAt: { type: Date, deleteDate: true, nullable: true }
	}
});

const orgA = '11111111-1111-4111-8111-111111111111';
const orgB = '22222222-2222-4222-8222-222222222222';
const tenantId = '33333333-3333-4333-8333-333333333333';
const userId = '44444444-4444-4444-8444-444444444444';
const threadA = '55555555-5555-4555-8555-555555555555';
const threadB = '66666666-6666-4666-8666-666666666666';
const personal = '77777777-7777-4777-8777-777777777777';
const scopes = [
	{ organizationId: orgA, title: 'A', conversationId: threadA },
	{ organizationId: orgB, title: 'B', conversationId: threadB },
	{ organizationId: null, title: 'Personal', conversationId: personal }
];

function transcript(text: string) {
	return [{ role: 'user', parts: [{ type: 'text', text }] }];
}

describe('Conversation history follows the active organization', () => {
	let db: DataSource;
	let active: string | null;
	let service: AiChatConversationService;
	let controller: AiChatConversationController;

	beforeEach(async () => {
		jest.spyOn(RequestContext, 'currentUserId').mockReturnValue(userId);
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(tenantId);
		jest.spyOn(RequestContext, 'currentOrganizationId').mockImplementation(() => active);
		jest.spyOn(RequestContext, 'currentRequest').mockReturnValue({ headers: {} });
		db = await new DataSource({
			type: 'better-sqlite3',
			database: ':memory:',
			entities: [conversation],
			synchronize: true
		}).initialize();
		service = Object.assign(Object.create(AiChatConversationService.prototype), {
			typeOrmAiChatConversationRepository: db.getRepository(conversation)
		});
		controller = new AiChatConversationController(service);
		for (const { organizationId, title, conversationId } of scopes) {
			active = organizationId;
			const turn = await service.prepareTurn(conversationId, currentHistoryOwner());
			expect(turn.state).toBe('new');
			await service.saveTurn({ ...turn, messages: transcript(title) });
		}
		active = orgA;
	});

	afterEach(async () => {
		if (db?.isInitialized) await db.destroy();
		jest.restoreAllMocks();
	});

	it.each(scopes)('shows only $title after switching', async ({ organizationId, conversationId, title }) => {
		active = organizationId;
		expect(await controller.findAll()).toEqual([{ id: conversationId, title, updatedAt: expect.any(Date) }]);
		expect(await controller.findById(conversationId)).toEqual({
			id: conversationId,
			title,
			messages: transcript(title)
		});
		for (const other of scopes.filter((entry) => entry.organizationId !== organizationId)) {
			await expect(controller.findById(other.conversationId)).rejects.toMatchObject({ status: 404 });
			await expect(controller.delete(other.conversationId)).rejects.toMatchObject({ status: 404 });
			await expect(service.prepareTurn(other.conversationId, currentHistoryOwner())).rejects.toMatchObject({
				status: 404
			});
		}
	});

	it('keeps an in-flight turn bound to its original organization across a switch', async () => {
		const turn = await service.prepareTurn(threadA, currentHistoryOwner());
		expect(turn.state).toBe('owned');
		active = orgB;
		const messages = transcript('Updated in A');
		await service.saveTurn({ ...turn, messages, title: 'Renamed' });
		expect((await controller.findById(threadB)).messages).toEqual(transcript('B'));
		await expect(
			service.saveTurn({ ...currentHistoryOwner(), conversationId: threadA, messages })
		).rejects.toMatchObject({ status: 404 });
		active = orgA;
		expect(await controller.findById(threadA)).toEqual({ id: threadA, messages, title: 'Renamed' });
		await controller.delete(threadA);
		await expect(service.saveTurn({ ...turn, messages })).rejects.toMatchObject({ status: 404 });
		expect(await controller.findAll()).toEqual([]);
	});

	it('uses an exact personal predicate when the optional organization is omitted', async () => {
		const owner = { tenantId, userId };
		expect(await service.getForUser(threadA, userId, tenantId)).toBeNull();
		expect(await service.deleteForUser(threadA, userId, tenantId)).toBe(false);
		await service.saveTurn({ ...owner, conversationId: personal, messages: transcript('Personal edit') });
		expect(await service.listForUser(userId, tenantId, 1)).toEqual([expect.objectContaining({ id: personal })]);
		expect((await service.getForUser(personal, userId, tenantId))?.messages).toEqual(transcript('Personal edit'));
		expect(await service.deleteForUser(personal, userId, tenantId)).toBe(true);
		expect(await service.listForUser(userId, tenantId)).toEqual([]);
		expect((await controller.findById(threadA)).messages).toEqual(transcript('A'));
	});

	it.each([
		{ userId: 'other', tenantId },
		{ userId, tenantId: 'other' }
	])('keeps tenant and member predicates on every operation', async (owner) => {
		const { userId: user, tenantId: tenant } = owner;
		expect(await service.listForUser(user, tenant, 50, orgA)).toEqual([]);
		expect(await service.getForUser(threadA, user, tenant, orgA)).toBeNull();
		expect(await service.deleteForUser(threadA, user, tenant, orgA)).toBe(false);
		await expect(service.prepareTurn(threadA, { ...owner, organizationId: orgA })).rejects.toMatchObject({
			status: 404
		});
	});

	it('refuses a stale selection without promoting a header into the active organization', async () => {
		jest.spyOn(RequestContext, 'currentRequest').mockReturnValue({ headers: { 'organization-id': orgB } });
		await expect(controller.findAll()).rejects.toMatchObject({ status: 404 });
		active = null;
		await expect(controller.findAll()).rejects.toMatchObject({ status: 404 });
		active = orgB;
		expect((await controller.findById(threadB)).title).toEqual('B');
	});

	it('does not upsert over a competing insert', async () => {
		const id = '88888888-8888-4888-8888-888888888888';
		const a = await service.prepareTurn(id, currentHistoryOwner());
		active = orgB;
		const b = await service.prepareTurn(id, currentHistoryOwner());
		await service.saveTurn({ ...b, messages: transcript('First') });
		await expect(service.saveTurn({ ...a, messages: transcript('Late') })).rejects.toMatchObject({
			status: 409,
			message: 'Conversation could not be created.'
		});
		expect((await controller.findById(id)).messages).toEqual(transcript('First'));
	});

	it.each([orgA, null])(
		'erases content and keeps a late insert from reviving a deleted UUID in %s',
		async (scope) => {
			active = scope;
			const id = '99999999-9999-4999-8999-999999999999';
			const owner = currentHistoryOwner();
			const [first, late] = await Promise.all([service.prepareTurn(id, owner), service.prepareTurn(id, owner)]);
			expect([first.state, late.state]).toEqual(['new', 'new']);
			const messages = transcript('Private transcript');
			await service.saveTurn({ ...first, messages, title: 'Private title' });
			const update = await service.prepareTurn(id, owner);
			expect(update.state).toBe('owned');
			expect(await service.deleteForUser(id, userId, tenantId, orgB)).toBe(false);
			expect(await service.deleteForUser(id, orgB, tenantId, scope)).toBe(false);
			expect(await service.deleteForUser(id, userId, orgB, scope)).toBe(false);
			expect(await controller.findById(id)).toEqual({ id, title: 'Private title', messages });

			await controller.delete(id);
			await expect(service.saveTurn({ ...late, messages })).rejects.toMatchObject({ status: 409 });
			await expect(service.saveTurn({ ...update, messages })).rejects.toMatchObject({ status: 404 });
			await expect(service.prepareTurn(id, owner)).rejects.toMatchObject({ status: 404 });
			await expect(controller.delete(id)).rejects.toMatchObject({ status: 404 });
			await expect(controller.findById(id)).rejects.toMatchObject({ status: 404 });
			expect((await controller.findAll()).some((row) => row.id === id)).toBe(false);
			const deleted = await db.getRepository(conversation).findOne({ where: { id }, withDeleted: true });
			expect(deleted).toMatchObject({
				id,
				userId,
				tenantId,
				organizationId: scope,
				deletedAt: expect.any(Date),
				title: '[deleted]',
				messages: '[]'
			});
		}
	);

	it('preserves unrelated database failures during insertion', async () => {
		const failure = new Error('Storage unavailable');
		jest.spyOn(service.typeOrmAiChatConversationRepository, 'insert').mockRejectedValueOnce(failure);
		await expect(service.saveTurn({ ...currentHistoryOwner(), messages: transcript('A') })).rejects.toBe(failure);
	});

	it('refuses a stale conversation before starting a model stream', async () => {
		const previous = process.env.GAUZY_AI_CHAT_ENABLED;
		try {
			process.env.GAUZY_AI_CHAT_ENABLED = 'true';
			jest.spyOn(RequestContext, 'currentUser').mockReturnValue(null);
			jest.spyOn(RequestContext, 'currentEmployeeId').mockReturnValue(null);
			const chat = new AiChatService(null as never, service);
			await expect(
				chat.streamChat({
					conversationId: threadB,
					messages: [{ id: 'm', role: 'user', parts: [{ type: 'text', text: 'Question' }] }],
					authorizationHeader: '',
					response: {} as IStreamChatArgs['response']
				})
			).rejects.toMatchObject({ status: 404 });
			expect(loadAiSdk).not.toHaveBeenCalled();
		} finally {
			if (previous === undefined) delete process.env.GAUZY_AI_CHAT_ENABLED;
			else process.env.GAUZY_AI_CHAT_ENABLED = previous;
		}
	});
});

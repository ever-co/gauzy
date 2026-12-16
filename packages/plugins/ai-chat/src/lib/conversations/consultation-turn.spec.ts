import { EventEmitter } from 'node:events';
import type { Request, Response } from 'express';
import { RequestContext } from '@gauzy/core';
import { AiChatConversationController } from './ai-chat-conversation.controller';
import { AiChatConversationService } from './ai-chat-conversation.service';
import { AiChatToolRegistry, type IAiChatConsultationTurn } from '../tools/tool-registry';
import { containsConsultation, parseQuestion } from './consultation-turn';

jest.mock('./ai-chat-conversation.entity', () => ({ AiChatConversation: class {} }));
jest.mock('./repositories/type-orm-ai-chat-conversation.repository', () => ({
	TypeOrmAiChatConversationRepository: class {}
}));
jest.mock('./repositories/mikro-orm-ai-chat-conversation.repository', () => ({
	MikroOrmAiChatConversationRepository: class {}
}));

const org = '11111111-1111-4111-8111-111111111111';
const id = '22222222-2222-4222-8222-222222222222';
const requestId = '33333333-3333-4333-8333-333333333333';
const body = { question: 'One approved question', requestId };
const result = { answer: 'protected marker', evidence: [{ source: 'gauzy', recordId: 'item', observedAt: 100 }] };

function setup() {
	const repository = { exists: jest.fn(async (_selector: unknown) => true), save: jest.fn(), findOne: jest.fn() };
	const service: AiChatConversationService = Object.assign(Object.create(AiChatConversationService.prototype), {
		typeOrmAiChatConversationRepository: repository
	});
	const controller = new AiChatConversationController(service);
	const req = { headers: { 'tenant-id': 'tenant', 'organization-id': org } } as unknown as Request;
	const res = Object.assign(new EventEmitter(), {
		status: jest.fn().mockReturnThis(),
		set: jest.fn().mockReturnThis(),
		end: jest.fn()
	});
	const call = () => controller.consult(id, org, req, res as unknown as Response, body);
	const tool = jest.fn(async (turn: IAiChatConsultationTurn) => {
		await turn.checkAccess();
		return { ...result, internal: 'hidden' };
	});
	return { call, repository, service, tool, req, res };
}

describe('explicit conversation tool', () => {
	const previous = process.env;
	beforeEach(() => {
		process.env = {
			...previous,
			GAUZY_AI_CHAT_ENABLED: 'true',
			GAUZY_SI_CHAT_ENABLED: 'true',
			EVER_CONNECT_ENABLED: 'true'
		};
		jest.spyOn(RequestContext, 'currentUserId').mockReturnValue('user');
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue('tenant');
		jest.spyOn(RequestContext, 'currentOrganizationId').mockReturnValue(org);
		jest.spyOn(RequestContext, 'hasPermission').mockReturnValue(true);
	});
	afterEach(() => {
		process.env = previous;
		AiChatToolRegistry.clear();
		jest.restoreAllMocks();
	});

	it('requires the registered tool and rejects resumed streams and browser context before invoking it', async () => {
		const { call, req, tool, res } = setup();
		await expect(call()).rejects.toMatchObject({ status: 404 });
		AiChatToolRegistry.registerConsultation(tool);
		expect(() => AiChatToolRegistry.registerConsultation(tool)).toThrow();
		for (const extra of [
			'messages',
			'attachments',
			'history',
			'tool',
			'provider',
			'userId',
			'organizationId',
			'language',
			'voice',
			'editor'
		]) {
			expect(() => parseQuestion({ ...body, [extra]: 'forged' })).toThrow();
		}
		req.headers['last-event-id'] = 'before';
		await expect(call()).rejects.toMatchObject({ status: 400 });
		expect(res.end).not.toHaveBeenCalled();
		expect(tool).not.toHaveBeenCalled();
	});

	it('rechecks the exact owner and streams only one scoped part without reading or storing messages', async () => {
		const { call, repository, tool, res } = setup();
		AiChatToolRegistry.registerConsultation(tool);
		await call();
		expect(tool).toHaveBeenCalledTimes(1);
		expect(tool.mock.calls[0][0]).toMatchObject({
			...body,
			tenantId: 'tenant',
			organizationId: org,
			userId: 'user',
			conversationId: id
		});
		expect(repository.exists).toHaveBeenCalledTimes(3);
		expect(repository.exists).toHaveBeenCalledWith({
			where: { id, tenantId: 'tenant', organizationId: org, userId: 'user' }
		});
		expect(repository.findOne).not.toHaveBeenCalled();
		expect(repository.save).not.toHaveBeenCalled();
		expect(res.set).toHaveBeenCalledWith(
			expect.objectContaining({ 'Content-Type': 'text/event-stream; charset=utf-8' })
		);
		expect(res.end).toHaveBeenCalledTimes(1);
		expect(res.end.mock.calls[0][0]).toBe(
			'data: ' +
				JSON.stringify({ type: 'data-consultation', id: requestId, transient: true, data: result }) +
				'\n\ndata: [DONE]\n\n'
		);
	});

	it('allows a new unsaved UUID, denies foreign or deleted IDs and discards results after deletion', async () => {
		const { call, repository, tool, res } = setup();
		AiChatToolRegistry.registerConsultation(tool);
		repository.exists.mockResolvedValue(false);
		await call();
		expect(res.end).toHaveBeenCalledTimes(1);
		repository.exists.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
		await expect(call()).rejects.toMatchObject({ status: 404 });
		expect(tool).toHaveBeenCalledTimes(1);
		repository.exists.mockResolvedValueOnce(true).mockResolvedValueOnce(true);
		await expect(call()).rejects.toMatchObject({ status: 404 });
		expect(res.end).toHaveBeenCalledTimes(1);
	});

	it('aborts on wrong scope, disabled chat or revoked permission without delivering protected text', async () => {
		const { call, req, tool, res } = setup();
		AiChatToolRegistry.registerConsultation(tool);
		req.headers['organization-id'] = id;
		await expect(call()).rejects.toMatchObject({ status: 403 });
		req.headers['organization-id'] = org;
		process.env.GAUZY_AI_CHAT_ENABLED = 'false';
		await expect(call()).rejects.toMatchObject({ status: 403 });
		expect(tool).not.toHaveBeenCalled();
		process.env.GAUZY_AI_CHAT_ENABLED = 'true';
		tool.mockImplementationOnce(async () => {
			jest.spyOn(RequestContext, 'hasPermission').mockReturnValue(false);
			return { ...result, internal: 'secret' };
		});
		await expect(call()).rejects.toMatchObject({ status: 403 });
		expect(res.end).not.toHaveBeenCalled();
	});

	it.each(['GAUZY_SI_CHAT_ENABLED', 'EVER_CONNECT_ENABLED'])(
		'discards an in-flight reply when %s is disabled',
		async (flag) => {
			const { call, tool, res } = setup();
			AiChatToolRegistry.registerConsultation(tool);
			tool.mockImplementationOnce(async () => {
				process.env[flag] = 'false';
				return { ...result, internal: 'hidden' };
			});
			await expect(call()).rejects.toMatchObject({ status: 403 });
			await expect(call()).rejects.toMatchObject({ status: 403 });
			expect(tool).toHaveBeenCalledTimes(1);
			expect(res.end).not.toHaveBeenCalled();
		}
	);

	it('rejects a changed caller between approval and release', async () => {
		const { call, tool, res } = setup();
		AiChatToolRegistry.registerConsultation(tool);
		tool.mockImplementationOnce(async () => {
			jest.spyOn(RequestContext, 'currentUserId').mockReturnValue('different');
			return { ...result, internal: 'hidden' };
		});
		await expect(call()).rejects.toMatchObject({ status: 403 });
		expect(res.end).not.toHaveBeenCalled();
	});

	it('rechecks the tool after the last asynchronous ownership lookup', async () => {
		const { call, repository, tool, res } = setup();
		const unregister = AiChatToolRegistry.registerConsultation(tool);
		tool.mockImplementationOnce(async () => {
			repository.exists.mockImplementationOnce(async () => {
				unregister();
				return true;
			});
			return { ...result, internal: 'hidden' };
		});
		await expect(call()).rejects.toMatchObject({ status: 403 });
		expect(res.end).not.toHaveBeenCalled();
	});

	it('discards a late reply on teardown or client disconnect', async () => {
		const { call, tool, res } = setup();
		const unregister = AiChatToolRegistry.registerConsultation(tool);
		tool.mockImplementationOnce(async () => {
			unregister();
			return { ...result, internal: 'hidden' };
		});
		await expect(call()).rejects.toMatchObject({ status: 403 });
		AiChatToolRegistry.registerConsultation(tool);
		tool.mockImplementationOnce(async () => {
			res.emit('close');
			return { ...result, internal: 'hidden' };
		});
		await call();
		expect(res.end).not.toHaveBeenCalled();
	});

	it('refuses transient answer replay into the normal saved turn', async () => {
		const { service, repository } = setup();
		const messages = [{ role: 'assistant', parts: [{ type: 'data-consultation', data: result }] }];
		expect(containsConsultation(messages)).toBe(true);
		expect(containsConsultation([{ parts: [{ type: 'text', text: 'normal' }] }])).toBe(false);
		await expect(service.saveTurn({ userId: 'user', tenantId: 'tenant', messages })).rejects.toMatchObject({
			status: 400
		});
		expect(repository.save).not.toHaveBeenCalled();
	});
});

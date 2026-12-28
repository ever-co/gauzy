/**
 * `GET /api/chat/conversations/:id/rights`: a route of its own feature. The platform's own feature guard decides here,
 * over the codes the controller declares: 404 while either of them is off for the tenant, the caller's rights with both.
 */
import 'reflect-metadata';
import { ExecutionContext, NotFoundException, RequestMethod } from '@nestjs/common';
import {
	GUARDS_METADATA,
	HEADERS_METADATA,
	METHOD_METADATA,
	MODULE_METADATA,
	PATH_METADATA
} from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { requiredFeatureFlags } from '@gauzy/common';
import { ChatActionEnum, FeatureEnum, IChatRights, PermissionsEnum } from '@gauzy/contracts';
import { ChatAccessService, IChatCaller } from '../services/chat-access.service';
import { ChatRightsController } from './chat-rights.controller';

type GuardModule = typeof import('@gauzy/core/src/lib/shared/guards/feature-flag.guard');

// The entity graph loads first: entering it through the guard leaves the guard undefined where the graph reaches it.
jest.requireActual('@gauzy/core/src/lib/core/entities/internal');
const { FeatureFlagGuard } = jest.requireActual<GuardModule>('@gauzy/core/src/lib/shared/guards/feature-flag.guard');

const { FEATURE_CHAT, FEATURE_CHAT_ADMINISTRATION } = FeatureEnum;

/** A request to the route, as the guards read it. */
const context = {
	getClass: () => ChatRightsController,
	getHandler: () => ChatRightsController.prototype.rights,
	getType: () => 'http',
	switchToHttp: () => ({ getRequest: () => ({ method: 'GET', url: '/api/chat/conversations/c1/rights' }) })
} as unknown as ExecutionContext;

/** The platform's guard for a tenant with these features on. */
function guardWith(...on: FeatureEnum[]) {
	const cached = new Map<string, unknown>();
	const cache = {
		get: async (key: string) => cached.get(key),
		set: async (key: string, value: unknown) => void cached.set(key, value),
		del: async (key: string) => cached.delete(key)
	};
	const features = { isFeatureEnabled: async (code: FeatureEnum) => on.includes(code) };
	return new FeatureFlagGuard(cache as never, new Reflector(), features as never);
}

describe('ChatRightsController', () => {
	it('is GET chat/conversations/:id/rights, behind the three guards of every chat route, never cached', () => {
		const { rights } = ChatRightsController.prototype;
		expect(Reflect.getMetadata(PATH_METADATA, ChatRightsController)).toBe('chat');
		expect(Reflect.getMetadata(PATH_METADATA, rights)).toBe('/conversations/:id/rights');
		expect(Reflect.getMetadata(METHOD_METADATA, rights)).toBe(RequestMethod.GET);
		expect(Reflect.getMetadata(HEADERS_METADATA, rights)).toEqual([{ name: 'Cache-Control', value: 'no-store' }]);
		const guards: Array<{ name: string }> = Reflect.getMetadata(GUARDS_METADATA, ChatRightsController);
		expect(guards.map((guard) => guard.name)).toEqual([
			'TenantPermissionGuard',
			'PermissionGuard',
			'FeatureFlagGuard'
		]);
	});

	it('asks for CHAT_VIEW', () => {
		const stated = Reflect.getMetadataKeys(ChatRightsController).flatMap(
			(key) => Reflect.getMetadata(key, ChatRightsController) as unknown
		);
		expect(stated).toContain(PermissionsEnum.CHAT_VIEW);
	});

	it('needs both features', () => {
		expect([...requiredFeatureFlags(new Reflector(), context)].sort()).toEqual([
			FEATURE_CHAT,
			FEATURE_CHAT_ADMINISTRATION
		]);
	});

	it.each([
		['chat administration off', [FEATURE_CHAT]],
		['chat off', [FEATURE_CHAT_ADMINISTRATION]],
		['both off', []]
	])('answers 404 with %s', async (_name, on) => {
		await expect(guardWith(...on).canActivate(context)).rejects.toBeInstanceOf(NotFoundException);
	});

	it('answers with both on', async () => {
		await expect(guardWith(FEATURE_CHAT, FEATURE_CHAT_ADMINISTRATION).canActivate(context)).resolves.toBe(true);
	});

	it("answers the caller's rights in the conversation asked for", async () => {
		const caller: IChatCaller = {
			tenantId: 'ten',
			organizationId: 'org',
			userId: 'u1',
			employeeId: 'e1',
			canManage: false
		};
		const answer: IChatRights = { conversationId: 'c1', actions: [ChatActionEnum.READ] };
		const access = { caller: jest.fn(() => caller), rights: jest.fn(async () => answer) };

		await expect(new ChatRightsController(access as unknown as ChatAccessService).rights('c1')).resolves.toBe(
			answer
		);
		expect(access.rights).toHaveBeenCalledWith('c1', caller);
	});

	it('is a controller of the chat module', async () => {
		const { ChatModule } = await import('../chat.module');
		expect(Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, ChatModule)).toContain(ChatRightsController);
	});
});

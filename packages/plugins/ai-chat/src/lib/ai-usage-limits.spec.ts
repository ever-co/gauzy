import 'reflect-metadata';

// The controllers' own code only: @gauzy/core pulls the whole bootstrap, and the services pull the ESM-only `ai` SDK.
jest.mock('@gauzy/core', () => {
	const decorate = () => () => undefined;
	return {
		FileStorage: class {},
		LazyFileInterceptor: () => class {},
		PermissionGuard: class {},
		Permissions: decorate,
		RequestContext: {},
		TenantPermissionGuard: class {},
		UUIDValidationPipe: class {},
		UploadedFileStorage: decorate
	};
});
jest.mock('./ai-chat.service', () => ({ AiChatService: class {}, MAX_AUDIO_BYTES: 1 }));
jest.mock('./attachments/ai-chat-attachment.service', () => ({
	AiChatAttachmentService: class {},
	MAX_ATTACHMENT_BYTES: 1
}));
jest.mock('./conversations/ai-chat-conversation.service', () => ({ AiChatConversationService: class {} }));

import { THROTTLER_LIMIT, THROTTLER_TTL } from '@nestjs/throttler/dist/throttler.constants';
import { AiChatController } from './ai-chat.controller';
import { AiChatConversationController } from './conversations/ai-chat-conversation.controller';

/** `@Throttle` writes its metadata onto the handler, which is what the installation's throttler guard reads. */
describe('routes that start paid AI work are rate limited', () => {
	const limitOf = (handler: object) => Reflect.getMetadata(`${THROTTLER_LIMIT}default`, handler);
	const ttlOf = (handler: object) => Reflect.getMetadata(`${THROTTLER_TTL}default`, handler);

	it.each([
		['a chat turn', AiChatController.prototype.chat, 120],
		['a dictation', AiChatController.prototype.transcribe, 60],
		['an attachment', AiChatController.prototype.attach, 120],
		['a consultation', AiChatConversationController.prototype.consult, 60]
	])('limits %s per minute', (_name, handler, limit) => {
		expect(limitOf(handler)).toBe(limit);
		expect(ttlOf(handler)).toBe(60_000);
	});

	it('CONTROL: a read keeps the installation-wide limit', () => {
		expect(limitOf(AiChatController.prototype.config)).toBeUndefined();
	});
});

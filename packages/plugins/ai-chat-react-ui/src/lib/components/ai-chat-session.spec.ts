/** @jest-environment node */
import { acquireAiChatSession, chatSessionScope, releaseChangedSession } from './ai-chat-session';
import { activeChatHeaders, ChatSessionChanged } from './chat-request';

jest.mock('@ai-sdk/react', () => ({
	Chat: class {
		stop = jest.fn();
	}
}));

const member = { tenantId: 'tenant', user: { id: 'member' }, userId: 'member' };
const organization = (id: string) => ({ ...member, selectedOrganization: { id }, organizationId: id });

function open(store: Parameters<typeof chatSessionScope>[0]) {
	const scope = chatSessionScope(store);
	if (!scope) throw new Error('Expected a stable identity');
	return acquireAiChatSession(scope, () => ({}));
}

describe('AI chat session scope', () => {
	afterEach(() => releaseChangedSession(null));

	it('only cancels a stale chat request and propagates other header failures', () => {
		const headers = { 'Organization-Id': 'A' };
		expect(activeChatHeaders(() => headers)).toBe(headers);
		const read = (error: Error) => () => {
			throw error;
		};
		expect(activeChatHeaders(read(new ChatSessionChanged()))).toBeUndefined();
		for (const error of [new Error('Store unavailable'), new DOMException('Other operation', 'AbortError')]) {
			expect(() => activeChatHeaders(read(error))).toThrow(error);
		}
	});

	it('keeps ongoing conversations when moving between panels for the same organization', () => {
		const docked = open(organization('A'));
		docked.input = 'Draft';
		const page = open(organization('A'));
		expect(page).toBe(docked);
		expect(page.input).toBe('Draft');
		expect(docked.chat.stop).not.toHaveBeenCalled();
	});

	it.each([
		['organization', organization('B')],
		['personal', member],
		['tenant', { ...organization('A'), tenantId: 'other' }],
		['member', { ...organization('A'), user: { id: 'other' }, userId: 'other' }]
	] as const)('starts a new session after a change of %s', (_kind, identity) => {
		const first = open(organization('A'));
		first.input = 'Draft';
		first.feedback = { message: 'up' };
		first.sentFilesRef.current.set('message', []);
		first.toolCallRef.current = jest.fn();
		first.streamErrorRef.current = jest.fn();
		const second = open(identity);
		expect(first.chat.stop).toHaveBeenCalledTimes(1);
		expect(first.toolCallRef.current).toBeNull();
		expect(first.streamErrorRef.current).toBeNull();
		expect(second.conversationIdRef.current).not.toEqual(first.conversationIdRef.current);
		expect(second.input).toBe('');
		expect(second.sentFilesRef.current.size).toBe(0);
		expect(second.feedback).toEqual({});
		expect(second.attachments.current).not.toBe(first.attachments.current);
	});

	it('drops the original session while the selected and persisted organizations disagree', () => {
		const first = open(organization('A'));
		const pending = chatSessionScope({ ...organization('A'), organizationId: 'B' });
		expect(pending).toBeNull();
		releaseChangedSession(pending);
		expect(first.chat.stop).toHaveBeenCalledTimes(1);
		expect(open(organization('A'))).not.toBe(first);
	});

	it('holds no session while a user selection is incomplete', () => {
		expect(chatSessionScope({ ...member, userId: 'other' })).toBeNull();
		expect(chatSessionScope({ tenantId: null })).toBeNull();
	});
});

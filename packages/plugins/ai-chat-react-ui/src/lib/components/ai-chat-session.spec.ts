/** @jest-environment node */
import { Subject } from 'rxjs';
import { acquireAiChatSession, chatSessionScope, releaseChangedSession, watchChatIdentity } from './ai-chat-session';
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

function observableIdentity() {
	return {
		...organization('A'),
		user$: new Subject<void>(),
		userId$: new Subject<void>(),
		tenantId$: new Subject<void>(),
		selectedOrganization$: new Subject<void>(),
		organizationId$: new Subject<void>()
	};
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

	it('drops a mismatched persisted member and resumes when the current user catches up', () => {
		const store = observableIdentity();
		const prior = open(store);
		const observed: (string | null)[] = [];
		const stop = watchChatIdentity(store, () => observed.push(chatSessionScope(store)));
		store.userId = 'next';
		store.userId$.next();
		expect(prior.chat.stop).toHaveBeenCalledTimes(1);
		expect(observed).toEqual([null]);
		store.user = { id: 'next' };
		store.user$.next();
		expect(observed).toEqual([null, chatSessionScope(store)]);
		stop();
	});

	it('resumes when the persisted member catches up, observes tenant changes and releases each subscription', () => {
		const store = observableIdentity();
		const notify = jest.fn();
		const stop = watchChatIdentity(store, notify);
		store.user = { id: 'next' };
		store.user$.next();
		expect(chatSessionScope(store)).toBeNull();
		store.userId = 'next';
		store.userId$.next();
		expect(notify).toHaveBeenCalledTimes(2);
		const prior = open(store);
		store.tenantId = 'another';
		store.tenantId$.next();
		expect(prior.chat.stop).toHaveBeenCalledTimes(1);
		expect(notify).toHaveBeenCalledTimes(3);
		stop();
		for (const source of [
			store.user$,
			store.userId$,
			store.tenantId$,
			store.selectedOrganization$,
			store.organizationId$
		]) {
			expect(source.observed).toBe(false);
		}
	});

	it('holds no session while a user selection is incomplete', () => {
		expect(chatSessionScope({ ...member, userId: 'other' })).toBeNull();
		expect(chatSessionScope({ tenantId: null })).toBeNull();
	});
});

import type { SetStateAction } from 'react';
import type { Observable } from 'rxjs';
import { Chat } from '@ai-sdk/react';
import type { ChatInit, UIMessage } from 'ai';
import type { IPreviewableAttachment } from './AttachmentPreview';
import type { MessageFeedback } from './MessageActions';

/** A mutable box shaped like a React ref, so the panel can use it exactly like `useRef`. */
interface IBox<T> {
	current: T;
}

/** Files of a message just sent, until it shows up in `messages` with its id. */
export interface IPendingSentFiles {
	text: string;
	files: (File | undefined)[];
}

/**
 * The chat state that must outlive one mounted {@link AiChatPanel}.
 *
 * The docked panel and the full-page chat route (`/pages/ai-chat`, a direct
 * link) are separate mounts — the layout drops the docked panel while the route
 * is open — so switching between them unmounts one panel and mounts the other. Everything the user would notice losing is
 * therefore kept here rather than in component state:
 * - the AI SDK `Chat` — the messages AND any request in flight, so a reply that
 *   is still streaming keeps streaming into whichever panel is mounted;
 * - the conversation id the backend saves the turns under;
 * - the unsent draft and the staged attachments;
 * - the files sent this session (so their cards still preview from memory).
 *
 * Only the panel's transient UI (an open History list or picker) starts fresh.
 */
export interface IAiChatSession {
	/** Stable only while the same member remains in the same tenant and organization. */
	readonly scope: string;
	readonly chat: Chat<UIMessage>;
	readonly conversationIdRef: IBox<string>;
	readonly sentFilesRef: IBox<Map<string, (File | undefined)[]>>;
	readonly pendingSentFilesRef: IBox<IPendingSentFiles | null>;
	/** The settings page has been opened for a rate limit already this session. */
	readonly rateLimitPageOpenedRef: IBox<boolean>;
	/**
	 * The `Chat` callbacks forward to these, which the MOUNTED panel re-points on
	 * every render: the `Chat` is created once, but the code that handles a tool
	 * call or a stream error belongs to the panel on screen.
	 */
	readonly toolCallRef: IBox<NonNullable<ChatInit<UIMessage>['onToolCall']> | null>;
	readonly streamErrorRef: IBox<((error: unknown) => void) | null>;
	/** The unsent draft in the input. */
	input: string;
	/** Replies rated this session, by message id (not stored on the server yet). */
	feedback: Record<string, MessageFeedback>;
	/** Attachments staged for the next message. */
	readonly attachments: IBox<IPreviewableAttachment[]>;
	/**
	 * Update the staged attachments and tell the mounted panel. Goes through the
	 * session (not only React state) so an upload that finishes after its panel
	 * unmounted still lands in the panel now on screen.
	 */
	setAttachments(update: SetStateAction<IPreviewableAttachment[]>): void;
	/** Subscribe to attachment changes; returns the unsubscribe function. */
	onAttachments(listener: (attachments: IPreviewableAttachment[]) => void): () => void;
}

/** Client-generated conversation id (UUID v4, crypto-secure). */
export function newConversationId(): string {
	return crypto.randomUUID();
}

/** The one session of this browser window (the detached window has its own). */
let current: IAiChatSession | null = null;

interface ChatIdentity {
	tenantId: string | null;
	user?: { id?: string };
	userId?: string | null;
	selectedOrganization?: { id?: string };
	organizationId?: string | null;
}

/** Selected and persisted identities update separately. Do not mount either session in between. */
export function chatSessionScope(store: ChatIdentity): string | null {
	const member = store.user?.id ?? store.userId;
	const organization = store.organizationId ?? null;
	if (!store.tenantId || !member || (store.userId && member !== store.userId)) return null;
	if ((store.selectedOrganization?.id ?? null) !== organization) return null;
	return JSON.stringify([store.tenantId, member, organization]);
}

type IdentityChanges = Record<`${keyof ChatIdentity}$`, Observable<unknown>>;

/** The Angular app and persisted identities update independently, including while the organization stays the same. */
export function watchChatIdentity(store: ChatIdentity & IdentityChanges, notify: () => void): () => void {
	const refresh = () => {
		releaseChangedSession(chatSessionScope(store));
		notify();
	};
	const sources = [store.user$, store.userId$, store.tenantId$, store.selectedOrganization$, store.organizationId$];
	const subscriptions = sources.map((source) => source.subscribe(refresh));
	return () => subscriptions.forEach((subscription) => subscription.unsubscribe());
}

/** Release in-flight work as soon as the store changes, including while a selection is incomplete. */
export function releaseChangedSession(scope: string | null): void {
	if (!current || current.scope === scope) return;
	const previous = current;
	current = null;
	previous.toolCallRef.current = null;
	previous.streamErrorRef.current = null;
	void previous.chat.stop();
}

/**
 * The docked and full-page panels share a session only within the same scope.
 *
 * @param scope - The stable identity returned by chatSessionScope.
 * @param init - The `Chat` options; `body` may read the session's conversation id.
 */
export function acquireAiChatSession(
	scope: string,
	init: (session: Pick<IAiChatSession, 'conversationIdRef'>) => Omit<ChatInit<UIMessage>, 'onToolCall' | 'onError'>
): IAiChatSession {
	releaseChangedSession(scope);
	if (current) return current;

	const conversationIdRef: IBox<string> = { current: newConversationId() };
	const toolCallRef: IAiChatSession['toolCallRef'] = { current: null };
	const streamErrorRef: IAiChatSession['streamErrorRef'] = { current: null };
	const attachments: IBox<IPreviewableAttachment[]> = { current: [] };
	const listeners = new Set<(attachments: IPreviewableAttachment[]) => void>();

	current = {
		scope,
		chat: new Chat<UIMessage>({
			...init({ conversationIdRef }),
			onToolCall: (options) => toolCallRef.current?.(options),
			onError: (error) => streamErrorRef.current?.(error)
		}),
		conversationIdRef,
		sentFilesRef: { current: new Map() },
		pendingSentFilesRef: { current: null },
		rateLimitPageOpenedRef: { current: false },
		toolCallRef,
		streamErrorRef,
		input: '',
		feedback: {},
		attachments,
		setAttachments(update) {
			attachments.current = typeof update === 'function' ? update(attachments.current) : update;
			listeners.forEach((listener) => listener(attachments.current));
		},
		onAttachments(listener) {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		}
	};
	return current;
}

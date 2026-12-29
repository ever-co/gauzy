/** The SDK treats a stale transport as a cancelled request. */
export class ChatSessionChanged extends DOMException {
	constructor() {
		super('Chat session changed', 'AbortError');
	}
}

/** Synchronous event handlers and effects have no pending fetch to catch a thrown header error. */
export function activeChatHeaders(read: () => Record<string, string>): Record<string, string> | undefined {
	try {
		return read();
	} catch (error) {
		if (error instanceof ChatSessionChanged) return undefined;
		throw error;
	}
}

import { ID } from './base-entity.model';

/**
 * Chat administration (`@gauzy/plugin-chat`, behind `FEATURE_CHAT_ADMINISTRATION`): what a person may do in a
 * conversation, decided by one set of rules on the server and read by every client before it shows an action.
 */

/** What a person may be allowed to do in a conversation. */
export enum ChatActionEnum {
	/** Read the conversation: its messages, members, pins and files. */
	READ = 'read',
	/** Add a reaction to a message and take it back. */
	REACT = 'react',
	/** Answer in a thread. */
	REPLY = 'reply',
	/** Send a message to the conversation itself. */
	POST = 'post',
	/** Address everyone with `@channel` or `@here`. */
	BROADCAST = 'broadcast',
	/** Add other people. */
	ADD_MEMBERS = 'add_members',
	/** Take other people out. */
	REMOVE_MEMBERS = 'remove_members',
	/** Change a channel's name and visibility. */
	RENAME = 'rename',
	/** Change the conversation's other details and its policies. */
	UPDATE = 'update',
	/** Pin a message and unpin it. */
	PIN = 'pin',
	/** Archive the conversation and restore it. */
	ARCHIVE = 'archive',
	/** Delete a message an application posted. */
	DELETE_APP_MESSAGES = 'delete_app_messages',
	/** Delete a message another person wrote. */
	DELETE_MESSAGES = 'delete_messages',
	/** Export the conversation's messages. */
	EXPORT = 'export'
}

/** What the caller may do in one conversation (`GET /api/chat/conversations/:id/rights`). */
export interface IChatRights {
	conversationId: ID;
	/** The actions the server accepts from the caller as the conversation is now; it refuses the others. */
	actions: ChatActionEnum[];
}

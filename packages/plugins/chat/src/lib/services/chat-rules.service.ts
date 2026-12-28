import { ChatActionEnum, ChatConversationKindEnum } from '@gauzy/contracts';
import type { ChatConversation } from '../entities/chat-conversation.entity';

/** Who acts, as the rules tell people apart. */
export enum ChatPersonKind {
	/** An employee of the organization. */
	EMPLOYEE = 'employee',
	/** An employee who holds `CHAT_MANAGE`. */
	ADMINISTRATOR = 'administrator',
	/** A person from outside the organization, invited to some of its channels. */
	GUEST = 'guest',
	/** An application that acts under a token of its own. */
	BOT = 'bot'
}

/** Where the person stands in the conversation. */
export enum ChatRole {
	/** Not in it. */
	NONE = 'none',
	MEMBER = 'member',
	/** One of its managers, or the member who created it. */
	MANAGER = 'manager'
}

/** Whom a policy of the conversation lets do something. */
export enum ChatPolicyAudience {
	/** Every member of the organization in it. */
	ALL = 'all',
	/** Its managers and the holders of `CHAT_MANAGE`. */
	MANAGERS = 'managers',
	/** The holders of `CHAT_MANAGE` only. */
	ADMINISTRATORS = 'administrators'
}

/** The policies of a conversation the rules read. */
export interface IChatConversationPolicy {
	/** Who sends messages to the conversation itself; `managers` makes it announcement-only, with replies in threads. */
	postingPolicy: ChatPolicyAudience.ALL | ChatPolicyAudience.MANAGERS;
	/** Who addresses everyone with `@channel` and `@here`. */
	broadcastPolicy: ChatPolicyAudience.ALL | ChatPolicyAudience.MANAGERS;
	/** Who adds other people. */
	memberAddPolicy: ChatPolicyAudience.ALL | ChatPolicyAudience.MANAGERS;
	/** Who pins and unpins messages. */
	pinPolicy: ChatPolicyAudience.ALL | ChatPolicyAudience.MANAGERS;
	/** Who deletes the messages applications posted. */
	appMessageDeletePolicy: ChatPolicyAudience.MANAGERS | ChatPolicyAudience.ADMINISTRATORS;
}

/** The policies every conversation has until one of them can be changed: what chat has always allowed. */
export const CHAT_DEFAULT_POLICY: Readonly<IChatConversationPolicy> = {
	postingPolicy: ChatPolicyAudience.ALL,
	broadcastPolicy: ChatPolicyAudience.ALL,
	memberAddPolicy: ChatPolicyAudience.MANAGERS,
	pinPolicy: ChatPolicyAudience.ALL,
	appMessageDeletePolicy: ChatPolicyAudience.ADMINISTRATORS
};

/** What the rules read of a conversation. */
export type ChatRuledConversation = Pick<ChatConversation, 'kind' | 'isDefault' | 'archivedAt'>;

/** One cell of the matrix: a fixed answer, or the policy that gives it. */
type ChatRule = boolean | ((policy: IChatConversationPolicy) => boolean);

/** The columns of the matrix. */
type ChatRuleColumn = 'member' | 'manager' | 'administrator' | 'guest' | 'bot';

const everyonePosts: ChatRule = (policy) => policy.postingPolicy === ChatPolicyAudience.ALL;
const everyoneBroadcasts: ChatRule = (policy) => policy.broadcastPolicy === ChatPolicyAudience.ALL;
const everyoneAdds: ChatRule = (policy) => policy.memberAddPolicy === ChatPolicyAudience.ALL;
const everyonePins: ChatRule = (policy) => policy.pinPolicy === ChatPolicyAudience.ALL;
const managersDeleteAppMessages: ChatRule = (policy) => policy.appMessageDeletePolicy === ChatPolicyAudience.MANAGERS;

/**
 * Who may do what, one row per action.
 *
 * An author's right to edit and delete their own message is no row: it is theirs whatever they are here. A bot adds
 * nobody but itself, which is joining and not `ADD_MEMBERS`. A right a permission or a token scope gives as well
 * (`CHAT_SEND` to a person who posts, its scope to a bot, the export permission to an administrator) is checked by the
 * caller of {@link decide}, beside it.
 */
const CHAT_RULES: Readonly<Record<ChatActionEnum, Readonly<Record<ChatRuleColumn, ChatRule>>>> = {
	[ChatActionEnum.READ]: { member: true, manager: true, administrator: true, guest: true, bot: true },
	[ChatActionEnum.REACT]: { member: true, manager: true, administrator: true, guest: true, bot: true },
	[ChatActionEnum.REPLY]: { member: true, manager: true, administrator: true, guest: true, bot: true },
	[ChatActionEnum.POST]: {
		member: everyonePosts,
		manager: true,
		administrator: true,
		guest: everyonePosts,
		bot: true
	},
	[ChatActionEnum.BROADCAST]: {
		member: everyoneBroadcasts,
		manager: true,
		administrator: true,
		guest: false,
		bot: false
	},
	[ChatActionEnum.ADD_MEMBERS]: {
		member: everyoneAdds,
		manager: true,
		administrator: true,
		guest: false,
		bot: false
	},
	[ChatActionEnum.REMOVE_MEMBERS]: { member: false, manager: true, administrator: true, guest: false, bot: false },
	[ChatActionEnum.RENAME]: { member: false, manager: true, administrator: true, guest: false, bot: false },
	[ChatActionEnum.UPDATE]: { member: false, manager: true, administrator: true, guest: false, bot: false },
	[ChatActionEnum.PIN]: { member: everyonePins, manager: true, administrator: true, guest: false, bot: false },
	[ChatActionEnum.ARCHIVE]: { member: false, manager: true, administrator: true, guest: false, bot: false },
	[ChatActionEnum.DELETE_APP_MESSAGES]: {
		member: false,
		manager: managersDeleteAppMessages,
		administrator: true,
		guest: false,
		bot: false
	},
	[ChatActionEnum.DELETE_MESSAGES]: { member: false, manager: false, administrator: true, guest: false, bot: false },
	[ChatActionEnum.EXPORT]: { member: false, manager: false, administrator: true, guest: false, bot: false }
};

/** The actions an archived conversation refuses: its messages stay as they are until it is restored. */
const REFUSED_WHEN_ARCHIVED: ReadonlySet<ChatActionEnum> = new Set([
	ChatActionEnum.REACT,
	ChatActionEnum.REPLY,
	ChatActionEnum.POST,
	ChatActionEnum.BROADCAST,
	ChatActionEnum.PIN,
	ChatActionEnum.DELETE_APP_MESSAGES,
	ChatActionEnum.DELETE_MESSAGES
]);

/** The actions the default channel refuses: every employee is in it, for good. */
const REFUSED_IN_DEFAULT_CHANNEL: ReadonlySet<ChatActionEnum> = new Set([
	ChatActionEnum.REMOVE_MEMBERS,
	ChatActionEnum.ARCHIVE
]);

/** The actions each kind of conversation refuses: only a channel has a name, and a direct one keeps its two people. */
const REFUSED_BY_KIND: Readonly<Record<ChatConversationKindEnum, ReadonlySet<ChatActionEnum>>> = {
	[ChatConversationKindEnum.CHANNEL]: new Set(),
	[ChatConversationKindEnum.GROUP]: new Set([ChatActionEnum.RENAME]),
	[ChatConversationKindEnum.DIRECT]: new Set([
		ChatActionEnum.RENAME,
		ChatActionEnum.ADD_MEMBERS,
		ChatActionEnum.REMOVE_MEMBERS
	])
};

/** The actions of a member only: an administrator who reads a channel without being in it joins it to write there. */
const NEEDS_MEMBERSHIP: ReadonlySet<ChatActionEnum> = new Set([
	ChatActionEnum.REPLY,
	ChatActionEnum.POST,
	ChatActionEnum.BROADCAST
]);

/** The column a person is read from, or none for someone the conversation does not exist for. */
function columnOf(
	personKind: ChatPersonKind,
	role: ChatRole,
	conversation: ChatRuledConversation
): ChatRuleColumn | null {
	const isInside = role !== ChatRole.NONE;
	switch (personKind) {
		case ChatPersonKind.ADMINISTRATOR:
			// Every channel is an administrator's to manage; a direct or group conversation is its members' only.
			return isInside || conversation.kind === ChatConversationKindEnum.CHANNEL ? 'administrator' : null;
		case ChatPersonKind.GUEST:
			return isInside ? 'guest' : null;
		case ChatPersonKind.BOT:
			return isInside ? 'bot' : null;
		case ChatPersonKind.EMPLOYEE:
			if (!isInside) return null;
			return role === ChatRole.MANAGER ? 'manager' : 'member';
		default:
			return null;
	}
}

/** Whether the conversation takes the action at all, whoever asks. */
function takes(conversation: ChatRuledConversation, action: ChatActionEnum): boolean {
	if (conversation.archivedAt && REFUSED_WHEN_ARCHIVED.has(action)) return false;
	if (conversation.isDefault && REFUSED_IN_DEFAULT_CHANNEL.has(action)) return false;
	return !REFUSED_BY_KIND[conversation.kind]?.has(action);
}

/**
 * Whether a person may do something in a conversation: the one rule every chat route and the rights answer share.
 *
 * A pure function of its arguments. With {@link CHAT_DEFAULT_POLICY} it answers what chat has always done: a holder of
 * `CHAT_MANAGE` reads and manages every channel without joining it and never sees a direct or group conversation they
 * are not in; the managers of a conversation, its creator and the holders of `CHAT_MANAGE` manage it.
 *
 * @param personKind Who acts.
 * @param role Where they stand in the conversation.
 * @param conversation The conversation.
 * @param policy Its policies.
 * @param action What they want to do.
 */
export function decide(
	personKind: ChatPersonKind,
	role: ChatRole,
	conversation: ChatRuledConversation,
	policy: IChatConversationPolicy,
	action: ChatActionEnum
): boolean {
	const column = columnOf(personKind, role, conversation);
	if (!column) return false;
	if (role === ChatRole.NONE && NEEDS_MEMBERSHIP.has(action)) return false;
	if (!takes(conversation, action)) return false;
	const rule = CHAT_RULES[action][column];
	return typeof rule === 'function' ? rule(policy) : rule;
}

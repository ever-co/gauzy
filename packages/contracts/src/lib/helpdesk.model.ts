import { IBasePerTenantAndOrganizationEntityModel, ID } from './base-entity.model';
import { IInboxEmailAddress } from './inbox-email.model';
import { ITask } from './task.model';
import { ITaskStatus } from './task-status.model';

/**
 * The helpdesk (`@gauzy/plugin-helpdesk`): tickets, their conversation with the customer, the channels they arrive
 * on, saved replies and assistants.
 *
 * A ticket is a task of the issue type `TaskTypeEnum.TICKET` in a support project. Its subject, status, priority,
 * team, assignees, tags, followers and internal comments are the task's; the helpdesk keeps only what a task has no
 * place for. A ticket's id is therefore its task's id everywhere (`taskId`).
 */

/** The key tickets are registered under wherever records of several types meet: approvals, templates, timelines. */
export const HELPDESK_TICKET_RECORD_TYPE = 'helpdesk.ticket';

// ---------------------------------------------------------------- vocabulary

/** What a ticket status means, whatever an organization names it. */
export enum HelpdeskStatusCategoryEnum {
	NEW = 'NEW',
	IN_PROGRESS = 'IN_PROGRESS',
	/** Waiting for the customer or for a third party. */
	WAITING = 'WAITING',
	DONE = 'DONE',
	/** Done for good: a later customer message does not simply reopen it. */
	CLOSED = 'CLOSED'
}

/** The flags of a task status that tell its category. */
export type HelpdeskStatusFlags = Required<
	Pick<ITaskStatus, 'isTodo' | 'isInProgress' | 'isWaiting' | 'isDone' | 'isClosed'>
>;

/**
 * The task status flags of each category. A closed status is a done one with `isClosed` beside it, so a task screen,
 * which knows nothing of the helpdesk, reads both as done.
 */
export const HELPDESK_STATUS_CATEGORY_FLAGS: Readonly<
	Record<HelpdeskStatusCategoryEnum, Readonly<HelpdeskStatusFlags>>
> = {
	NEW: { isTodo: true, isInProgress: false, isWaiting: false, isDone: false, isClosed: false },
	IN_PROGRESS: { isTodo: false, isInProgress: true, isWaiting: false, isDone: false, isClosed: false },
	WAITING: { isTodo: false, isInProgress: false, isWaiting: true, isDone: false, isClosed: false },
	DONE: { isTodo: false, isInProgress: false, isWaiting: false, isDone: true, isClosed: false },
	CLOSED: { isTodo: false, isInProgress: false, isWaiting: false, isDone: true, isClosed: true }
};

/** How messages reach the helpdesk and leave it. */
export enum HelpdeskChannelKindEnum {
	/** An Inbox mailbox. */
	EMAIL = 'EMAIL',
	WEB_FORM = 'WEB_FORM',
	/** The live conversation on a website. */
	CHAT_WIDGET = 'CHAT_WIDGET',
	/** Text messages and messaging apps. */
	MESSAGING = 'MESSAGING',
	PHONE = 'PHONE',
	API = 'API',
	PORTAL = 'PORTAL',
	/** The organization's own team chat. */
	CHAT = 'CHAT'
}

/** Who or what opened a ticket: an agent, or the kind of channel it arrived on. */
export enum HelpdeskTicketSourceEnum {
	AGENT = 'AGENT',
	EMAIL = 'EMAIL',
	WEB_FORM = 'WEB_FORM',
	CHAT_WIDGET = 'CHAT_WIDGET',
	MESSAGING = 'MESSAGING',
	PHONE = 'PHONE',
	API = 'API',
	PORTAL = 'PORTAL',
	CHAT = 'CHAT'
}

/** Which way a message went. */
export enum HelpdeskMessageDirectionEnum {
	IN = 'IN',
	OUT = 'OUT',
	/** Neither: a notice shown in the conversation and sent to nobody. */
	NONE = 'NONE'
}

/** Whose words a message is. */
export enum HelpdeskMessageKindEnum {
	CUSTOMER = 'CUSTOMER',
	AGENT = 'AGENT',
	/** An answer of an AI responder. */
	AUTOMATED = 'AUTOMATED',
	NOTICE = 'NOTICE',
	/** The automatic "we received your request". */
	ACKNOWLEDGEMENT = 'ACKNOWLEDGEMENT'
}

/** Where a message stands on its way. */
export enum HelpdeskDeliveryStatusEnum {
	RECEIVED = 'RECEIVED',
	/** Written, to be sent at a chosen time; it can still be canceled. */
	SCHEDULED = 'SCHEDULED',
	QUEUED = 'QUEUED',
	SENT = 'SENT',
	/** Not sent after every retry; its author is told and can retry. */
	FAILED = 'FAILED',
	/** Sent, and refused by the recipient's side. */
	BOUNCED = 'BOUNCED',
	/** An answer given outside the platform (by phone, in person), kept without being sent. */
	RECORDED = 'RECORDED'
}

/** What an agent is writing. */
export enum HelpdeskComposerModeEnum {
	/** An answer to the customer. */
	REPLY = 'REPLY',
	/** An internal comment. */
	COMMENT = 'COMMENT'
}

/** Who wrote a draft. */
export enum HelpdeskDraftSourceEnum {
	AGENT = 'AGENT',
	ASSISTANT = 'ASSISTANT'
}

/** How messages moved between two tickets. */
export enum HelpdeskMoveKindEnum {
	/** A whole ticket went into another one. */
	MERGE = 'MERGE',
	/** A message and those after it became a ticket of their own. */
	SPLIT = 'SPLIT'
}

/** Who may use a saved reply. */
export enum HelpdeskSavedReplyScopeEnum {
	PERSONAL = 'PERSONAL',
	TEAM = 'TEAM',
	ORGANIZATION = 'ORGANIZATION'
}

/** What an assistant proposes. */
export enum HelpdeskSuggestionKindEnum {
	DRAFT = 'DRAFT',
	SUMMARY = 'SUMMARY',
	/** Template, priority, tags, team, language and sentiment. */
	CLASSIFY = 'CLASSIFY',
	DUPLICATE = 'DUPLICATE',
	TRANSLATE = 'TRANSLATE',
	/** What colleagues asked to assist agreed on. */
	ASSIST_SUMMARY = 'ASSIST_SUMMARY'
}

/** What became of a proposal. Nothing an assistant proposes applies without a person. */
export enum HelpdeskSuggestionStatusEnum {
	PROPOSED = 'PROPOSED',
	ACCEPTED = 'ACCEPTED',
	/** Accepted after a person changed it. */
	EDITED = 'EDITED',
	REJECTED = 'REJECTED',
	EXPIRED = 'EXPIRED'
}

/** What an AI responder may do with its answer. */
export enum HelpdeskResponderModeEnum {
	/** Leave it as a draft for a person. The default. */
	DRAFT_ONLY = 'DRAFT_ONLY',
	/** Send it, within the responder's scope, threshold and limits. */
	SEND_WITHIN_LIMITS = 'SEND_WITHIN_LIMITS'
}

/** What an AI responder is allowed to do on a ticket. */
export enum HelpdeskResponderActionEnum {
	REPLY = 'REPLY',
	/** Ask the customer for what is missing. */
	ASK = 'ASK',
	LINK_ARTICLE = 'LINK_ARTICLE',
	TAG = 'TAG'
}

/** What an AI responder decided on one ticket. */
export enum HelpdeskResponderOutcomeEnum {
	REPLIED = 'REPLIED',
	DRAFTED = 'DRAFTED',
	HANDED_OVER = 'HANDED_OVER',
	/** Not its ticket: outside its scope, taken by a person, or paused. */
	SKIPPED = 'SKIPPED'
}

/** Why an AI responder handed a ticket to a person. */
export enum HelpdeskHandoverReasonEnum {
	CUSTOMER_ASKED = 'CUSTOMER_ASKED',
	CUSTOMER_DISSATISFIED = 'CUSTOMER_DISSATISFIED',
	LOW_CONFIDENCE = 'LOW_CONFIDENCE',
	/** It already sent as many replies on the ticket as it may. */
	REPLY_LIMIT = 'REPLY_LIMIT',
	BUDGET_REACHED = 'BUDGET_REACHED',
	FORBIDDEN_TOPIC = 'FORBIDDEN_TOPIC',
	URGENT_PRIORITY = 'URGENT_PRIORITY'
}

/** Whether colleagues asked to assist are still at it. */
export enum HelpdeskAssistStatusEnum {
	OPEN = 'OPEN',
	CLOSED = 'CLOSED'
}

/** What a channel did with something that made no ticket, or with a message that did not arrive. */
export enum HelpdeskChannelEventKindEnum {
	/** Refused by a limit, a block list or a failed challenge. */
	REFUSED = 'REFUSED',
	/** Automatic or list mail, a delivery report, or mail of the platform itself. */
	IGNORED_AUTOMATIC = 'IGNORED_AUTOMATIC',
	BOUNCE = 'BOUNCE',
	FAILED = 'FAILED'
}

/** What a customer message on a closed ticket does. */
export enum HelpdeskClosedReplyModeEnum {
	/** Opens a new ticket linked to the closed one. The default. */
	FOLLOW_UP = 'FOLLOW_UP',
	/** Reopens the closed ticket within the reopen window; after it, a follow-up opens. */
	REOPEN = 'REOPEN'
}

/** The `code` a helpdesk route refuses a request with. */
export enum HelpdeskErrorCodeEnum {
	/** Something was added to the conversation since the reply was begun; the answer lists it. */
	REPLY_STALE = 'HELPDESK_REPLY_STALE',
	/** A customer wrote a field the template keeps closed, or a computed one; the answer names it. */
	FIELD_CLOSED = 'HELPDESK_FIELD_CLOSED',
	MERGE_CYCLE = 'HELPDESK_MERGE_CYCLE',
	MERGE_TARGET_MERGED = 'HELPDESK_MERGE_TARGET_MERGED',
	UNDO_EXPIRED = 'HELPDESK_UNDO_EXPIRED',
	PIN_LIMIT = 'HELPDESK_PIN_LIMIT',
	BUDGET_REACHED = 'HELPDESK_BUDGET_REACHED',
	CHANNEL_PAUSED = 'HELPDESK_CHANNEL_PAUSED'
}

// ---------------------------------------------------------------- shared parts

/** A text per language code, for example `{ en: 'Invoices', 'en-GB': 'Billing' }`. */
export type HelpdeskLocalizedText = Record<string, string>;

/**
 * A file of a message, by reference: an email's attachment stays in the Inbox (`inboxAttachmentId`), an upload is a
 * document (`documentId`). Exactly one of the two is set.
 */
export interface IHelpdeskAttachmentRef {
	inboxAttachmentId?: ID | null;
	documentId?: ID | null;
	name?: string;
	contentType?: string | null;
	size?: number | null;
	/** Shown inside the body, which names it by its `contentId`, instead of beside it. */
	isInline?: boolean;
	contentId?: string | null;
}

/** What the customer was looking at when they wrote, as far as the channel reported it. */
export interface IHelpdeskTicketArrival {
	pageUrl?: string | null;
	articleId?: ID | null;
	/** What they searched the help for before writing. */
	searchText?: string | null;
	campaign?: string | null;
}

/** What a sent reply also does to its ticket; a saved reply carries the same. */
export interface IHelpdeskReplyActions {
	/** Field values, as a ticket update takes them. */
	set?: IHelpdeskTicketUpdateInput;
	/** Assigns the ticket to the agent who sends. */
	assignToMe?: boolean;
	addTagIds?: ID[];
	removeTagIds?: ID[];
	/** An internal comment left beside the reply. */
	comment?: string;
}

/** Something an assistant based a proposal on, shown with it as a citation. */
export interface IHelpdeskSuggestionSource {
	type: 'ARTICLE' | 'DOCUMENT' | 'TICKET';
	/** The document's id, or the ticket's task id. */
	id: ID;
	title: string;
	/** The passage used. */
	excerpt?: string | null;
	score?: number | null;
}

// ---------------------------------------------------------------- entities

/** What the helpdesk keeps about one ticket beside its task (`helpdesk_ticket`). */
export interface IHelpdeskTicket extends IBasePerTenantAndOrganizationEntityModel {
	/** The ticket's task: the id a ticket is known by. One ticket per task. */
	taskId: ID;
	task?: ITask;
	templateId?: ID | null;
	channelId?: ID | null;
	source: HelpdeskTicketSourceEnum;
	/** The contact who wrote. None when the organization creates no contacts: the fields below then name them. */
	requesterContactId?: ID | null;
	requesterEmail?: string | null;
	requesterName?: string | null;
	requesterPhone?: string | null;
	/** The company or person the requester belongs to. */
	customerContactId?: ID | null;
	ccEmails?: string[] | null;
	language?: string | null;
	createdByUserId?: ID;
	mailboxId?: ID | null;
	/** The Inbox thread of the conversation. */
	threadKey?: string | null;
	/** The ticket this one was merged into. */
	mergedIntoTaskId?: ID | null;
	/** The ticket this one was split from. */
	splitFromTaskId?: ID | null;
	firstAgentReplyAt?: Date | null;
	lastAgentReplyAt?: Date | null;
	lastCustomerMessageAt?: Date | null;
	agentMessages?: number;
	customerMessages?: number;
	avgAgentReplySeconds?: number | null;
	closedAt?: Date | null;
	reopenCount?: number;
	/** Set while the ticket is in a waiting status. */
	waitingSince?: Date | null;
	/** The waiting time already over; the time since `waitingSince` comes on top. */
	waitingSeconds?: number;
	lastActivityAt?: Date | null;
	resolutionSummary?: string | null;
	arrival?: IHelpdeskTicketArrival | null;
	/** Set for a ticket whose template asks for an approval. */
	approvalState?: 'PENDING' | 'APPROVED' | 'REJECTED' | null;
	sentiment?: 'POSITIVE' | 'NEUTRAL' | 'NEGATIVE' | null;
	/** Written by the service levels of the helpdesk; none without them. */
	serviceLevelState?: string | null;
	/** The customer's last score, from 1 to 5. */
	rating?: number | null;
	/** Raised on every change, so an update made on an older one is told the ticket changed. */
	version?: number;
}

/** One field of a ticket template's form. */
export interface IHelpdeskTemplateField {
	/** A ticket field or the key of a custom field. */
	key: string;
	/** Agents see the field. */
	forAgents: boolean;
	/** Customers see the field. */
	forCustomers: boolean;
	/** An agent cannot create a ticket without it. */
	isRequiredForAgents?: boolean;
	/** A customer cannot create a ticket without it. */
	isRequiredForCustomers?: boolean;
	/** The customer may still change it after the ticket was created. */
	isCustomerEditable?: boolean;
	placeholder?: HelpdeskLocalizedText | null;
	help?: HelpdeskLocalizedText | null;
}

/** A kind of request, with its form and its defaults (`helpdesk_ticket_template`). */
export interface IHelpdeskTicketTemplate extends IBasePerTenantAndOrganizationEntityModel {
	name: string;
	/** The name customers read, per language; `name` where a language has none. */
	labels?: HelpdeskLocalizedText | null;
	icon?: string | null;
	fields?: IHelpdeskTemplateField[] | null;
	/** The text a new ticket's description starts with. */
	descriptionTemplate?: string | null;
	/** A custom field layout. */
	formLayoutId?: ID | null;
	defaultPriorityId?: ID | null;
	defaultStatusId?: ID | null;
	defaultTeamId?: ID | null;
	/** Customers can choose it themselves. */
	customerSelectable?: boolean;
	isDefault?: boolean;
	/** The approval its tickets wait for. */
	approvalDefinitionKey?: string | null;
	version?: number;
}

/** A way into the helpdesk (`helpdesk_channel`). */
export interface IHelpdeskChannel extends IBasePerTenantAndOrganizationEntityModel {
	kind: HelpdeskChannelKindEnum;
	name: string;
	/** The support project its tickets are created in. */
	projectId?: ID | null;
	/** With the `EMAIL` kind: the mailbox it answers. A mailbox serves one channel. */
	mailboxId?: ID | null;
	/** What public forms and the website conversation name the channel by. It is no secret. */
	publicKey?: string | null;
	/** The websites that may use the channel's public endpoints. */
	allowedOrigins?: string[] | null;
	defaultTemplateId?: ID | null;
	defaultPriorityId?: ID | null;
	defaultTeamId?: ID | null;
	defaultStatusId?: ID | null;
	defaultLanguage?: string | null;
	brand?: { name?: string; logoUrl?: string; color?: string; footer?: string } | null;
	/** The automatic "we received your request"; off when absent. */
	acknowledgement?: {
		isEnabled: boolean;
		subject?: HelpdeskLocalizedText;
		body?: HelpdeskLocalizedText;
		/** Added outside working hours. */
		outsideHours?: HelpdeskLocalizedText;
	} | null;
	/** Which notices the requester gets on this channel. */
	notices?: { onAgentReply?: boolean; beforeAutoClose?: boolean } | null;
	/**
	 * Stops the Inbox items the mailbox's members get for its mail. `false` unless an administrator turns it on: until
	 * then members keep their items as they do without a helpdesk.
	 */
	suppressMailboxItems?: boolean;
	/** With the `MESSAGING` kind: the sending number or account. */
	messagingRef?: string | null;
	lastReceivedAt?: Date | null;
	lastError?: string | null;
}

/** One message of a ticket's conversation (`helpdesk_ticket_message`). Internal comments are never among them. */
export interface IHelpdeskTicketMessage extends IBasePerTenantAndOrganizationEntityModel {
	taskId: ID;
	postedAt: Date;
	direction: HelpdeskMessageDirectionEnum;
	kind: HelpdeskMessageKindEnum;
	channelKind: HelpdeskChannelKindEnum;
	authorContactId?: ID | null;
	authorEmployeeId?: ID | null;
	authorName?: string | null;
	/** The stored email behind the message. Its content is read there, never copied here. */
	inboxEmailId?: ID | null;
	subject?: string | null;
	/** Sanitized on the server. */
	bodyHtml?: string | null;
	bodyText?: string | null;
	fromAddress?: IInboxEmailAddress | null;
	toAddresses?: IInboxEmailAddress[] | null;
	ccAddresses?: IInboxEmailAddress[] | null;
	/** Agents only: neither a customer nor another recipient is ever shown it. */
	bccAddresses?: IInboxEmailAddress[] | null;
	/** The text search reads, without quoted earlier messages. */
	searchText?: string | null;
	attachments?: IHelpdeskAttachmentRef[] | null;
	externalMessageId?: string | null;
	inReplyTo?: string | null;
	deliveryStatus: HelpdeskDeliveryStatusEnum;
	deliveryError?: string | null;
	attempts?: number;
	scheduledAt?: Date | null;
	sentAt?: Date | null;
	savedReplyId?: ID | null;
	suggestionId?: ID | null;
	/** The agent run that wrote an automated answer. */
	agentRunId?: ID | null;
	/** Set on a translation: the language it was translated from. */
	translatedFrom?: string | null;
	/** The ticket a merge or a split took the message from. */
	movedFromTaskId?: ID | null;
	/**
	 * The customer a message of a merged ticket belongs to, when it is not the target ticket's. Whatever a customer
	 * reads (the portal, quoted history, the follow-up page) holds only messages where this is empty or their own
	 * customer; agents see every message.
	 */
	originCustomerContactId?: ID | null;
}

/** What an agent has begun to write on a ticket (`helpdesk_reply_draft`); one per agent and mode. */
export interface IHelpdeskReplyDraft extends IBasePerTenantAndOrganizationEntityModel {
	taskId: ID;
	employeeId: ID;
	mode: HelpdeskComposerModeEnum;
	bodyHtml?: string | null;
	recipients?: IHelpdeskRecipients | null;
	attachments?: IHelpdeskAttachmentRef[] | null;
	actions?: IHelpdeskReplyActions | null;
	/** The conversation's last item when the draft was begun: what came after it is shown before sending. */
	baseItemAt?: Date | null;
	/** The ticket's version when the draft was begun. */
	baseVersion?: number | null;
	source: HelpdeskDraftSourceEnum;
	suggestionId?: ID | null;
}

/** Up to where a user has seen a ticket (`helpdesk_ticket_read`). */
export interface IHelpdeskTicketRead extends IBasePerTenantAndOrganizationEntityModel {
	taskId: ID;
	userId: ID;
	lastSeenAt?: Date | null;
	/** The user marked the ticket unread by hand. */
	forcedUnread?: boolean;
}

/** The ids a merge or a split moved, per kind, which its undo moves back. */
export interface IHelpdeskMovedIds {
	messageIds?: ID[];
	commentIds?: ID[];
	documentLinkIds?: ID[];
	recordLinkIds?: ID[];
	tagIds?: ID[];
	followerIds?: ID[];
}

/** One merge or split (`helpdesk_ticket_move`). */
export interface IHelpdeskTicketMove extends IBasePerTenantAndOrganizationEntityModel {
	kind: HelpdeskMoveKindEnum;
	sourceTaskId: ID;
	targetTaskId: ID;
	moved: IHelpdeskMovedIds;
	/** The status a merged ticket had, which its undo gives back. */
	previousStatusId?: ID | null;
	byUserId?: ID | null;
	/** Until when it can be undone. */
	undoUntil?: Date | null;
	undoneAt?: Date | null;
	undoneByUserId?: ID | null;
}

/** A reply kept for reuse (`helpdesk_saved_reply`). Its texts are the platform's email templates, one per language. */
export interface IHelpdeskSavedReply extends IBasePerTenantAndOrganizationEntityModel {
	title: string;
	/** The name of its email templates, unique in the organization. */
	templateName: string;
	/** Document ids. */
	attachments?: ID[] | null;
	actions?: IHelpdeskReplyActions | null;
	folder?: string | null;
	scope: HelpdeskSavedReplyScopeEnum;
	ownerEmployeeId?: ID | null;
	/** With the `TEAM` scope. */
	teamIds?: ID[] | null;
	useCount?: number;
	lastUsedAt?: Date | null;
}

/** One proposal of an assistant (`helpdesk_assistant_suggestion`). */
export interface IHelpdeskAssistantSuggestion extends IBasePerTenantAndOrganizationEntityModel {
	taskId: ID;
	kind: HelpdeskSuggestionKindEnum;
	/** What is proposed; its shape follows `kind` (see {@link IHelpdeskSuggestionPayloads}). */
	payload: IHelpdeskSuggestionPayloads[HelpdeskSuggestionKindEnum];
	sources?: IHelpdeskSuggestionSource[] | null;
	/** From 0 to 1. */
	confidence?: number | null;
	model?: string | null;
	/** The AI run that holds its usage and cost. */
	runId?: ID | null;
	requestedByUserId?: ID | null;
	status: HelpdeskSuggestionStatusEnum;
	decidedByUserId?: ID | null;
	decidedAt?: Date | null;
}

/** What the helpdesk lets one AI agent do on tickets (`helpdesk_ai_responder`). */
export interface IHelpdeskAiResponder extends IBasePerTenantAndOrganizationEntityModel {
	/** The AI agent that answers. */
	agentId: ID;
	/** The agent employee its answers are signed with. */
	employeeId?: ID | null;
	mode: HelpdeskResponderModeEnum;
	/** The tickets it looks at; a part left out does not narrow them. */
	scope?: {
		channelIds?: ID[];
		templateIds?: ID[];
		languages?: string[];
		hours?: 'ALWAYS' | 'WORKING_HOURS' | 'OUTSIDE_WORKING_HOURS';
	} | null;
	/** The confidence, from 0 to 1, below which it hands over. */
	threshold?: number;
	/** How many replies it may send on one ticket. */
	maxReplies?: number;
	forbiddenTopics?: string[] | null;
	allowedActions?: HelpdeskResponderActionEnum[] | null;
	handoverTeamId?: ID | null;
	/** What the customer is told when a person takes over. */
	handoverMessage?: HelpdeskLocalizedText | null;
	isPaused?: boolean;
}

/** Colleagues asked to assist on a ticket, and the private chat they talk in (`helpdesk_assist`). */
export interface IHelpdeskAssist extends IBasePerTenantAndOrganizationEntityModel {
	taskId: ID;
	conversationId: ID;
	openedByEmployeeId?: ID | null;
	participantUserIds?: ID[] | null;
	/** Until when the participants may read the ticket. */
	accessUntil?: Date | null;
	status: HelpdeskAssistStatusEnum;
	/** The internal comment that sums it up. */
	summaryCommentId?: ID | null;
}

/** A visitor's conversation on a website (`helpdesk_widget_session`). */
export interface IHelpdeskWidgetSession extends IBasePerTenantAndOrganizationEntityModel {
	channelId: ID;
	taskId?: ID | null;
	/** The digest of the visitor's token; the token itself is stored nowhere. */
	tokenHash?: string;
	name?: string | null;
	email?: string | null;
	contactId?: ID | null;
	/** The website the conversation runs on. */
	origin?: string | null;
	lastSeenAt?: Date | null;
	expiresAt?: Date | null;
}

/** One entry of a channel's log (`helpdesk_channel_event`). */
export interface IHelpdeskChannelEvent extends IBasePerTenantAndOrganizationEntityModel {
	channelId: ID;
	kind: HelpdeskChannelEventKindEnum;
	reason?: string | null;
	externalRef?: string | null;
}

/** The helpdesk settings of an organization, kept with its other settings under `helpdesk.<name>`. */
export interface IHelpdeskSettings {
	supportProjectId?: ID | null;
	/** Creates a contact for a sender the organization does not know. Default `true`. */
	createContacts?: boolean;
	/** The status a ticket takes on the first agent reply; none leaves it. */
	statusAfterReplyId?: ID | null;
	/** The status a customer message brings a waiting or done ticket back to. */
	reopenStatusId?: ID | null;
	closedReplyMode?: HelpdeskClosedReplyModeEnum;
	/** With the `REOPEN` mode: for how many days a closed ticket reopens. */
	reopenWindowDays?: number | null;
	/** Closes done tickets without a message for this many days. Default 7; 0 never does. */
	autoCloseDays?: number;
	autoCloseStatusId?: ID | null;
	/** Reminds the requester this many days before a ticket waiting for them closes; none never does. */
	autoCloseReminderDays?: number | null;
	/** The status a ticket takes when a task made from it is done; none leaves it. */
	taskDoneStatusId?: ID | null;
	/** Purges trashed tickets, never other tasks, after this many days. Default 30; 0 keeps them. */
	trashPurgeDays?: number;
	/** Allows saved replies shared with the whole organization. */
	organizationSavedReplies?: boolean;
	/** Allows emoji reactions on internal comments. */
	reactions?: boolean;
	/** Asks a second agent to confirm before writing on a ticket someone is answering. */
	replyLock?: boolean;
	/** Which proposals the assistant makes on its own. */
	assistant?: Partial<Record<HelpdeskSuggestionKindEnum, boolean>> | null;
}

// ---------------------------------------------------------------- requests and answers

/** Who a reply goes to. */
export interface IHelpdeskRecipients {
	to: string[];
	cc?: string[];
	bcc?: string[];
}

/** `PATCH /api/helpdesk/tickets/:taskId`. References, times, counts and merge or split links are never written. */
export interface IHelpdeskTicketUpdateInput {
	/** The ticket's subject. */
	title?: string;
	description?: string | null;
	statusId?: ID;
	priorityId?: ID | null;
	teamId?: ID | null;
	/** Employees. */
	assigneeIds?: ID[];
	tagIds?: ID[];
	templateId?: ID | null;
	requesterContactId?: ID | null;
	customerContactId?: ID | null;
	ccEmails?: string[];
	language?: string | null;
	resolutionSummary?: string | null;
	/** Custom field values by key. */
	customFields?: Record<string, unknown>;
}

/** `POST /api/helpdesk/tickets`: a ticket an agent raises for someone. */
export interface IHelpdeskTicketCreateInput extends Omit<IHelpdeskTicketUpdateInput, 'title' | 'resolutionSummary'> {
	title: string;
	organizationId?: ID;
	/** The first message of the conversation. */
	bodyHtml?: string;
	channelId?: ID;
	/** For a requester who is no contact yet. */
	requester?: { email?: string; name?: string; phone?: string };
	attachments?: IHelpdeskAttachmentRef[];
	/** Tells the requester the ticket was opened for them. */
	notifyRequester?: boolean;
}

/** A ticket as the agent's lists and pages show it: the helpdesk's part with its task and its number. */
export interface IHelpdeskTicketView extends IHelpdeskTicket {
	task: ITask;
	/** The project's key and the task's number, for example `HD-42`. */
	reference: string;
	statusCategory: HelpdeskStatusCategoryEnum;
	/** A customer wrote since the reader last opened it. */
	isUnread?: boolean;
	customFields?: Record<string, unknown>;
}

/** `POST /api/helpdesk/tickets/:taskId/replies`. */
export interface IHelpdeskReplyInput {
	bodyHtml: string;
	/** The requester and the ticket's copies when left out. */
	recipients?: IHelpdeskRecipients;
	attachments?: IHelpdeskAttachmentRef[];
	savedReplyId?: ID;
	suggestionId?: ID;
	actions?: IHelpdeskReplyActions;
	/** Sends later. */
	sendAt?: Date | string;
	/** Keeps an answer given outside the platform and sends nothing. */
	recordOnly?: boolean;
	/** The channel of the customer's last message when left out. */
	channelKind?: HelpdeskChannelKindEnum;
	/**
	 * The last conversation item the agent saw. A later one refuses the reply with `HELPDESK_REPLY_STALE`, unless
	 * `sendAnyway` is set.
	 */
	baseItemAt?: Date | string;
	sendAnyway?: boolean;
}

/** `PUT /api/helpdesk/tickets/:taskId/draft`. */
export interface IHelpdeskReplyDraftInput extends Pick<
	IHelpdeskReplyDraft,
	'mode' | 'bodyHtml' | 'recipients' | 'attachments' | 'actions' | 'suggestionId'
> {
	baseItemAt?: Date | string | null;
	baseVersion?: number | null;
}

/** `POST /api/helpdesk/tickets/:taskId/merge`: the tickets that go into `:taskId`. */
export interface IHelpdeskMergeInput {
	sourceTaskIds: ID[];
	/** Tells the requesters of the merged tickets. */
	notifyRequesters?: boolean;
	/** Copies those requesters on the target. Never done across customers. */
	copyRequesters?: boolean;
	/** Tickets of different customers merge only when this is set. */
	confirmDifferentCustomers?: boolean;
	/** Answers what would move and changes nothing. */
	preview?: boolean;
}

/** `POST /api/helpdesk/tickets/:taskId/split`: a customer message and those after it become a new ticket. */
export interface IHelpdeskSplitInput {
	fromMessageId: ID;
	title?: string;
	/** Internal comments that move along. */
	commentIds?: ID[];
	/** Answers what would move and changes nothing. */
	preview?: boolean;
}

/** What a merge or a split did, or would do. */
export interface IHelpdeskMoveResult {
	isPreview: boolean;
	/** One per merged ticket, or the split's one. A preview's have no id. */
	moves: Array<
		Pick<IHelpdeskTicketMove, 'id' | 'kind' | 'sourceTaskId' | 'moved' | 'undoUntil'> & { targetTaskId?: ID }
	>;
	/** The tickets belong to different customers. */
	differentCustomers?: boolean;
}

/** `POST /api/helpdesk/tickets/bulk`. */
export interface IHelpdeskBulkInput {
	taskIds: ID[];
	action: 'UPDATE' | 'FOLLOW' | 'MERGE' | 'TRASH' | 'RESTORE';
	/** With the `UPDATE` action. Its `tagIds` replaces every ticket's tags; the two below keep the others. */
	changes?: IHelpdeskTicketUpdateInput;
	addTagIds?: ID[];
	removeTagIds?: ID[];
	/** With the `MERGE` action: the ticket the others go into. */
	targetTaskId?: ID;
}

/** `POST /api/helpdesk/tickets/bulk-reply`: one reply to many tickets, its placeholders filled in per ticket. */
export interface IHelpdeskBulkReplyInput extends Pick<
	IHelpdeskReplyInput,
	'bodyHtml' | 'attachments' | 'savedReplyId' | 'actions'
> {
	taskIds: ID[];
}

/** What a bulk action did to one ticket. */
export interface IHelpdeskBulkResultRow {
	taskId: ID;
	outcome: 'DONE' | 'REFUSED' | 'FAILED';
	reason?: string | null;
}

/** `POST /api/helpdesk/templates`; its update takes any part of it. */
export type IHelpdeskTicketTemplateInput = Omit<
	IHelpdeskTicketTemplate,
	keyof IBasePerTenantAndOrganizationEntityModel | 'version'
> & { organizationId?: ID; isActive?: boolean };

/** `POST /api/helpdesk/channels`; its update takes any part of it but the kind. */
export type IHelpdeskChannelInput = Omit<
	IHelpdeskChannel,
	keyof IBasePerTenantAndOrganizationEntityModel | 'publicKey' | 'lastReceivedAt' | 'lastError'
> & { organizationId?: ID; isActive?: boolean };

/** `POST /api/helpdesk/saved-replies`; its update takes any part of it. */
export type IHelpdeskSavedReplyInput = Pick<
	IHelpdeskSavedReply,
	'title' | 'attachments' | 'actions' | 'folder' | 'scope' | 'teamIds'
> & {
	organizationId?: ID;
	/** The reply's text per language. */
	bodies: HelpdeskLocalizedText;
};

/** `POST /api/helpdesk/ai-responders`; its update takes any part of it but the agent. */
export type IHelpdeskAiResponderInput = Omit<
	IHelpdeskAiResponder,
	keyof IBasePerTenantAndOrganizationEntityModel | 'employeeId' | 'isPaused'
> & { organizationId?: ID };

/** `POST /api/helpdesk/suggestions/:id/decide`. */
export interface IHelpdeskSuggestionDecisionInput {
	status:
		| HelpdeskSuggestionStatusEnum.ACCEPTED
		| HelpdeskSuggestionStatusEnum.EDITED
		| HelpdeskSuggestionStatusEnum.REJECTED;
	/** With `EDITED`: what the person made of it. */
	payload?: IHelpdeskAssistantSuggestion['payload'];
}

// ---------------------------------------------------------------- what a customer reads

/** A ticket as its customer reads it. */
export interface IHelpdeskCustomerTicket {
	taskId: ID;
	reference: string;
	subject: string;
	statusCategory: HelpdeskStatusCategoryEnum;
	/** The status's customer label in the reader's language, else its name. */
	statusLabel: string;
	templateLabel?: string | null;
	createdAt: Date;
	lastActivityAt?: Date | null;
}

/** A message as a customer reads it: no internal comment, blind copy, delivery error or other customer's message. */
export interface IHelpdeskCustomerMessage {
	id: ID;
	postedAt: Date;
	from: 'CUSTOMER' | 'SUPPORT';
	/** An AI responder wrote it. */
	isAutomated?: boolean;
	authorName?: string | null;
	bodyHtml?: string | null;
	bodyText?: string | null;
	attachments?: IHelpdeskAttachmentRef[];
}

/** One template field as a customer sees it: its question, and on a ticket its value. */
export interface IHelpdeskCustomerField {
	key: string;
	label: string;
	placeholder?: string | null;
	help?: string | null;
	isRequired: boolean;
	isEditable: boolean;
	value?: unknown;
}

/** The whole of a ticket a customer reads. */
export interface IHelpdeskCustomerTicketView extends IHelpdeskCustomerTicket {
	fields: IHelpdeskCustomerField[];
	messages: IHelpdeskCustomerMessage[];
}

// ---------------------------------------------------------------- events

/**
 * The helpdesk's domain events. They carry ids only ({@link IHelpdeskEventPayload}) and are ordered per ticket under
 * the partition `helpdesk:ticket:<taskId>`. The task's own events are raised beside them, unchanged.
 */
export const HELPDESK_EVENT_NAMES = {
	TICKET_CREATED: 'helpdesk.ticket.created',
	TICKET_UPDATED: 'helpdesk.ticket.updated',
	TICKET_STATUS_CHANGED: 'helpdesk.ticket.status_changed',
	TICKET_ASSIGNED: 'helpdesk.ticket.assigned',
	TICKET_MERGED: 'helpdesk.ticket.merged',
	TICKET_SPLIT: 'helpdesk.ticket.split',
	TICKET_DELETED: 'helpdesk.ticket.deleted',
	TICKET_RESTORED: 'helpdesk.ticket.restored',
	MESSAGE_RECEIVED: 'helpdesk.message.received',
	MESSAGE_SENT: 'helpdesk.message.sent',
	MESSAGE_FAILED: 'helpdesk.message.failed',
	MESSAGE_BOUNCED: 'helpdesk.message.bounced',
	SUGGESTION_DECIDED: 'helpdesk.suggestion.decided',
	RESPONDER_HANDED_OVER: 'helpdesk.responder.handed_over'
} as const;

export type HelpdeskEventName = (typeof HELPDESK_EVENT_NAMES)[keyof typeof HELPDESK_EVENT_NAMES];

/** What every helpdesk event carries: ids, never a subject, a text or an address. */
export interface IHelpdeskEventPayload {
	tenantId: ID;
	organizationId: ID;
	taskId: ID;
	/** The message events. */
	messageId?: ID;
	/** `helpdesk.ticket.merged` and `.split`: the ticket on the other side, and the move. */
	otherTaskId?: ID;
	moveId?: ID;
	/** `helpdesk.suggestion.decided`. */
	suggestionId?: ID;
	/** `helpdesk.responder.handed_over`. */
	responderId?: ID;
}

// ---------------------------------------------------------------- lifecycle

/** Whose data a call is about. Every port call names it: a queue worker has no request to take it from. */
export interface IHelpdeskScope {
	tenantId: ID;
	organizationId: ID;
}

/** A ticket as the lifecycle hooks get it. */
export interface IHelpdeskTicketRef extends IHelpdeskScope {
	taskId: ID;
}

/** Who caused a change: neither is set for the helpdesk itself, for example an automatic close. */
export interface IHelpdeskActor {
	userId?: ID | null;
	contactId?: ID | null;
}

/** Which tickets a user may read beyond their own. */
export interface IHelpdeskTicketVisibility {
	/** Tickets of these teams. */
	teamIds: ID[];
	/** Tickets no team has yet. */
	withoutTeam: boolean;
}

/**
 * What other parts of the helpdesk (service levels, routing, figures, ratings) do when a ticket changes.
 *
 * Every hook is optional. A change made from any task screen calls the same hooks as one made in the helpdesk. The
 * hooks that take a `transaction` run on the one of the change: what they write there commits or rolls back with it,
 * and one that throws undoes the change.
 *
 * @typeParam TTransaction The transaction the helpdesk runs on.
 */
export interface HelpdeskTicketLifecycle<TTransaction = unknown> {
	created?(ticket: IHelpdeskTicketRef, by: IHelpdeskActor, transaction: TTransaction): Promise<void>;
	messageAdded?(
		ticket: IHelpdeskTicketRef,
		message: Pick<IHelpdeskTicketMessage, 'id' | 'postedAt' | 'direction' | 'kind' | 'channelKind'>,
		transaction: TTransaction
	): Promise<void>;
	statusChanged?(
		ticket: IHelpdeskTicketRef,
		change: {
			fromStatusId?: ID | null;
			toStatusId: ID;
			from?: HelpdeskStatusCategoryEnum | null;
			to: HelpdeskStatusCategoryEnum;
			at: Date;
			by: IHelpdeskActor;
		},
		transaction: TTransaction
	): Promise<void>;
	assigned?(
		ticket: IHelpdeskTicketRef,
		change: { teamId?: ID | null; assigneeIds: ID[]; at: Date; by: IHelpdeskActor },
		transaction: TTransaction
	): Promise<void>;
	/** `source` went into `target`. */
	merged?(source: IHelpdeskTicketRef, target: IHelpdeskTicketRef, transaction: TTransaction): Promise<void>;
	/** `created` was split from `source`. */
	split?(source: IHelpdeskTicketRef, created: IHelpdeskTicketRef, transaction: TTransaction): Promise<void>;
	/**
	 * Narrows the tickets a user reads, in lists, search, counts and direct reads alike. A user always reads the tickets
	 * assigned to them and those they follow. `null`, and no hook at all, narrow nothing: whoever may view tickets reads
	 * all of the organization's.
	 */
	visibilityOf?(viewer: IHelpdeskScope & { userId: ID }): Promise<IHelpdeskTicketVisibility | null>;
}

// ---------------------------------------------------------------- the port the helpdesk offers

/** The DI token of {@link IHelpdeskTickets}, provided by the helpdesk when it is loaded. */
export const HELPDESK_TICKETS = 'HELPDESK_TICKETS';

/** Whose tickets are asked for: a contact's own, or the whole customer's. */
export type HelpdeskParty = IHelpdeskScope & ({ requesterContactId: ID } | { customerContactId: ID });

/** What a customer writes. */
export interface IHelpdeskCustomerMessageInput {
	bodyText?: string;
	bodyHtml?: string;
	attachments?: IHelpdeskAttachmentRef[];
	/** The same key adds the same message once. */
	idempotencyKey?: string;
}

/** The tickets as customers see them, for the portal and other plugins. It never answers what only agents may read. */
export interface IHelpdeskTickets {
	/** Opens a ticket for a contact, under the rules of its template and channel. */
	createForContact(
		input: IHelpdeskScope &
			IHelpdeskCustomerMessageInput & {
				requesterContactId: ID;
				customerContactId?: ID;
				subject: string;
				channelId?: ID;
				templateId?: ID;
				fields?: Record<string, unknown>;
				arrival?: IHelpdeskTicketArrival;
			}
	): Promise<IHelpdeskCustomerTicket>;
	/** Most recently active first. */
	listForParty(
		party: HelpdeskParty,
		options?: {
			categories?: HelpdeskStatusCategoryEnum[];
			language?: string;
			cursor?: string | null;
			limit?: number;
		}
	): Promise<{ items: IHelpdeskCustomerTicket[]; nextCursor: string | null }>;
	/** `null` for a ticket that is not the party's, as for one that does not exist. */
	customerView(taskId: ID, party: HelpdeskParty, language?: string): Promise<IHelpdeskCustomerTicketView | null>;
	/** `null` as {@link customerView}. */
	addCustomerMessage(
		taskId: ID,
		party: HelpdeskParty,
		message: IHelpdeskCustomerMessageInput
	): Promise<IHelpdeskCustomerMessage | null>;
	/** The form a customer fills in for a kind of request; the default kind's without a `templateId`. */
	customerFields(scope: IHelpdeskScope, templateId?: ID, language?: string): Promise<IHelpdeskCustomerField[]>;
}

// ---------------------------------------------------------------- the ports the helpdesk uses
//
// Each is bound where the application puts its plugins together, and injected as optional: with nothing bound the
// helpdesk goes without what the port offers.

/** Where a message handed to a provider stands. */
export interface IHelpdeskDelivery {
	/** The sender's own id of the message, which `status` takes. */
	reference: string;
	status: HelpdeskDeliveryStatusEnum;
	/** The stored email, for a message the Inbox sent. */
	inboxEmailId?: ID | null;
	externalMessageId?: string | null;
	error?: string | null;
	sentAt?: Date | null;
}

/** The DI token of {@link IHelpdeskMail}. */
export const HELPDESK_MAIL = 'HELPDESK_MAIL';

/** One email of a ticket. */
export interface IHelpdeskMailInput extends IHelpdeskTicketRef, IHelpdeskRecipients {
	mailboxId: ID;
	/** The stored email it answers, for threading. */
	replyToEmailId?: ID | null;
	subject: string;
	html: string;
	text: string;
	attachments?: IHelpdeskAttachmentRef[];
	/** Threading and reference headers. */
	headers?: Record<string, string>;
	/** The ticket message's id: the same key sends once, however often it is retried. */
	idempotencyKey: string;
}

/** Sends a ticket's emails from the channel's mailbox. */
export interface IHelpdeskMail {
	send(mail: IHelpdeskMailInput): Promise<IHelpdeskDelivery>;
	status(scope: IHelpdeskScope, reference: string): Promise<IHelpdeskDelivery | null>;
}

/** The DI token of {@link IHelpdeskMessaging}. */
export const HELPDESK_MESSAGING = 'HELPDESK_MESSAGING';

/** Sends a ticket's text and messaging-app messages. */
export interface IHelpdeskMessaging {
	send(
		message: IHelpdeskTicketRef & {
			/** The channel's sending number or account. */
			messagingRef: string;
			to: string;
			text: string;
			attachments?: IHelpdeskAttachmentRef[];
			idempotencyKey: string;
		}
	): Promise<IHelpdeskDelivery>;
	status(scope: IHelpdeskScope, reference: string): Promise<IHelpdeskDelivery | null>;
}

/** The DI token of {@link IHelpdeskAssistant}. */
export const HELPDESK_ASSISTANT = 'HELPDESK_ASSISTANT';

/** What each kind of proposal proposes. */
export interface IHelpdeskSuggestionPayloads {
	[HelpdeskSuggestionKindEnum.DRAFT]: { bodyHtml: string; language?: string };
	[HelpdeskSuggestionKindEnum.SUMMARY]: { asked: string; tried?: string; open?: string; nextStep?: string };
	[HelpdeskSuggestionKindEnum.CLASSIFY]: {
		templateId?: ID;
		priorityId?: ID;
		tagIds?: ID[];
		teamId?: ID;
		language?: string;
		sentiment?: NonNullable<IHelpdeskTicket['sentiment']>;
		/** Why, by the name of the member it explains. */
		reasons?: Record<string, string>;
	};
	[HelpdeskSuggestionKindEnum.DUPLICATE]: { candidates: Array<{ taskId: ID; score: number; reason?: string }> };
	[HelpdeskSuggestionKindEnum.TRANSLATE]: { messageId?: ID; from: string; to: string; bodyHtml: string };
	[HelpdeskSuggestionKindEnum.ASSIST_SUMMARY]: { text: string };
}

/** A proposal as the assistant answers it, before the helpdesk stores it. */
export interface IHelpdeskProposal<K extends HelpdeskSuggestionKindEnum> extends Pick<
	IHelpdeskAssistantSuggestion,
	'confidence' | 'model' | 'runId'
> {
	payload: IHelpdeskSuggestionPayloads[K];
	sources?: IHelpdeskSuggestionSource[];
}

/**
 * What the assistant is asked about. It reads what `requestedByUserId` may read; asked by nobody, for example on a
 * ticket's arrival, only what the requester may.
 */
export interface IHelpdeskAssistantRequest extends IHelpdeskTicketRef {
	requestedByUserId?: ID | null;
	/** The language to answer in; the requester's when left out. */
	language?: string;
}

/**
 * Proposes; it sends and changes nothing. Names, addresses, numbers and amounts of other customers are masked in what
 * it is given and in what it answers. A budget that is used up refuses with `HELPDESK_BUDGET_REACHED`.
 */
export interface IHelpdeskAssistant {
	draft(request: IHelpdeskAssistantRequest): Promise<IHelpdeskProposal<HelpdeskSuggestionKindEnum.DRAFT>>;
	summary(request: IHelpdeskAssistantRequest): Promise<IHelpdeskProposal<HelpdeskSuggestionKindEnum.SUMMARY>>;
	classify(request: IHelpdeskAssistantRequest): Promise<IHelpdeskProposal<HelpdeskSuggestionKindEnum.CLASSIFY>>;
	duplicates(request: IHelpdeskAssistantRequest): Promise<IHelpdeskProposal<HelpdeskSuggestionKindEnum.DUPLICATE>>;
	translate(
		request: IHelpdeskAssistantRequest & { language: string } & ({ messageId: ID } | { bodyHtml: string })
	): Promise<IHelpdeskProposal<HelpdeskSuggestionKindEnum.TRANSLATE>>;
}

/** The DI token of {@link IHelpdeskKnowledge}. */
export const HELPDESK_KNOWLEDGE = 'HELPDESK_KNOWLEDGE';

/** Who an article is for: only the organization's own people, signed-in customers too, or everyone. */
export type HelpdeskArticleAudience = 'AGENTS' | 'CUSTOMERS' | 'EVERYONE';

/** Who articles are looked up for. */
export interface IHelpdeskArticleReader extends IHelpdeskScope {
	audience: HelpdeskArticleAudience;
	/** With the `AGENTS` audience: the agent, who is shown only what they may read themselves. */
	userId?: ID;
}

/** A help article found for a ticket. */
export interface IHelpdeskArticle {
	documentId: ID;
	title: string;
	excerpt?: string | null;
	/** Its public address, when customers can open it. */
	url?: string | null;
	audience: HelpdeskArticleAudience;
	language?: string | null;
	score?: number | null;
}

/** Finds help articles for a ticket and notes where they were used. */
export interface IHelpdeskKnowledge {
	/** Best match first; only articles the reader may open. */
	suggest(
		query: IHelpdeskArticleReader & { text: string; language?: string; limit?: number }
	): Promise<IHelpdeskArticle[]>;
	/** `null` for an article the reader may not open, as for one that does not exist. */
	get(query: IHelpdeskArticleReader & { documentId: ID }): Promise<(IHelpdeskArticle & { bodyHtml: string }) | null>;
	/** Records that an article was used on a ticket. */
	cite(citation: IHelpdeskTicketRef & { documentId: ID; messageId?: ID; byEmployeeId?: ID }): Promise<void>;
}

/** The DI token of {@link IHelpdeskChat}. */
export const HELPDESK_CHAT = 'HELPDESK_CHAT';

/** The private chat in which colleagues assist on a ticket. */
export interface IHelpdeskChat {
	/** Creates a private conversation of exactly these people. */
	open(
		input: IHelpdeskTicketRef & { title: string; openedByUserId: ID; participantUserIds: ID[] }
	): Promise<{ conversationId: ID }>;
	post(scope: IHelpdeskScope, conversationId: ID, message: { text: string; byUserId?: ID | null }): Promise<void>;
	/** The conversation, oldest first, to sum it up. */
	read(
		scope: IHelpdeskScope,
		conversationId: ID,
		limit?: number
	): Promise<Array<{ userId: ID | null; authorName?: string; text: string; sentAt: Date }>>;
}

/** The DI token of {@link IHelpdeskApprovals}. */
export const HELPDESK_APPROVALS = 'HELPDESK_APPROVALS';

/** A ticket's approval. */
export interface IHelpdeskApproval {
	approvalId: ID;
	state: NonNullable<IHelpdeskTicket['approvalState']> | 'WITHDRAWN';
	decidedByUserId?: ID | null;
	decidedAt?: Date | null;
	comment?: string | null;
}

/** Asks for the approval a ticket's template requires. */
export interface IHelpdeskApprovals {
	/** The same key answers the same approval. It never approves by itself. */
	request(
		input: IHelpdeskTicketRef & {
			title: string;
			definitionKey: string;
			requestedByUserId?: ID | null;
			idempotencyKey: string;
		}
	): Promise<IHelpdeskApproval>;
	/** `null` when none was asked for. */
	status(ticket: IHelpdeskTicketRef): Promise<IHelpdeskApproval | null>;
	withdraw(ticket: IHelpdeskTicketRef, reason: string): Promise<void>;
}

/** The DI token of {@link IHelpdeskSatisfaction}. */
export const HELPDESK_SATISFACTION = 'HELPDESK_SATISFACTION';

/** A customer's score of a ticket. */
export interface IHelpdeskTicketRating {
	taskId: ID;
	/** From 1 to 5. */
	score: number;
	comment?: string | null;
	ratedAt: Date;
}

/** Reads the ratings customers gave. */
export interface IHelpdeskSatisfaction {
	/** The last rating of a ticket. */
	ratingOf(ticket: IHelpdeskTicketRef): Promise<IHelpdeskTicketRating | null>;
}

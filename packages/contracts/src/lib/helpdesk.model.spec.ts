import {
	HELPDESK_APPROVALS,
	HELPDESK_ASSISTANT,
	HELPDESK_CHAT,
	HELPDESK_EVENT_NAMES,
	HELPDESK_KNOWLEDGE,
	HELPDESK_MAIL,
	HELPDESK_MESSAGING,
	HELPDESK_SATISFACTION,
	HELPDESK_STATUS_CATEGORY_FLAGS,
	HELPDESK_TICKET_RECORD_TYPE,
	HELPDESK_TICKETS,
	HelpdeskArticleAudience,
	HelpdeskAssistStatusEnum,
	HelpdeskChannelEventKindEnum,
	HelpdeskChannelKindEnum,
	HelpdeskClosedReplyModeEnum,
	HelpdeskComposerModeEnum,
	HelpdeskDeliveryStatusEnum,
	HelpdeskDraftSourceEnum,
	HelpdeskErrorCodeEnum,
	HelpdeskHandoverReasonEnum,
	HelpdeskMessageDirectionEnum,
	HelpdeskMessageKindEnum,
	HelpdeskMoveKindEnum,
	HelpdeskParty,
	HelpdeskResponderActionEnum,
	HelpdeskResponderModeEnum,
	HelpdeskResponderOutcomeEnum,
	HelpdeskSavedReplyScopeEnum,
	HelpdeskStatusCategoryEnum,
	HelpdeskSuggestionKindEnum,
	HelpdeskSuggestionStatusEnum,
	HelpdeskTicketLifecycle,
	HelpdeskTicketSourceEnum,
	IComment,
	ICommentCreateInput,
	ICommentUpdateInput,
	IHelpdeskAssistant,
	IHelpdeskCustomerMessage,
	IHelpdeskEventPayload,
	IHelpdeskMail,
	IHelpdeskProposal,
	IHelpdeskSuggestionDecisionInput,
	IHelpdeskTicket,
	IHelpdeskTicketMessage,
	IHelpdeskTicketUpdateInput,
	ITaskStatus,
	ITaskStatusCreateInput,
	ITaskStatusUpdateInput,
	TaskStatusEnum,
	TaskTypeEnum
} from '../index';

/** How many characters the column that stores an enum's values holds. */
const longestOf = (values: object): number => Math.max(...Object.values(values).map((value) => String(value).length));

describe('the contracts the helpdesk extends', () => {
	it('adds the ticket to the issue types and leaves the others as they were', () => {
		expect(TaskTypeEnum).toEqual({
			EPIC: 'epic',
			STORY: 'story',
			TASK: 'task',
			BUG: 'bug',
			MEMO: 'memo',
			TICKET: 'ticket'
		});
	});

	it('adds no task status of its own: a ticket status is named by the organization', () => {
		expect(Object.values(TaskStatusEnum)).toEqual([
			'backlog',
			'open',
			'in-progress',
			'ready-for-review',
			'in-review',
			'blocked',
			'done',
			'completed',
			'cancelled',
			'custom'
		]);
	});

	it('takes a status and a comment without the new members, and with them', () => {
		const status: ITaskStatus = { name: 'Done', value: 'done', isDone: true };
		const closed: ITaskStatus = { ...status, isWaiting: false, isClosed: true, customerLabels: { fr: 'Clos' } };
		const comment: Pick<IComment, 'comment' | 'isPinned' | 'pinnedAt'> = { comment: 'Call them back' };
		const pinned: typeof comment = { ...comment, isPinned: true, pinnedAt: new Date(0) };

		expect([closed.customerLabels?.['fr'], comment.isPinned, pinned.isPinned]).toEqual(['Clos', undefined, true]);
	});

	it('takes a pin in neither comment input', () => {
		// @ts-expect-error a pin is the helpdesk's to set
		const created: Partial<ICommentCreateInput> = { isPinned: true };
		// @ts-expect-error a pin is the helpdesk's to set
		const updated: ICommentUpdateInput = { pinnedAt: new Date(0) };

		expect([Object.keys(created), Object.keys(updated)]).toEqual([['isPinned'], ['pinnedAt']]);
	});

	it('takes the helpdesk members of a status in neither status input, and the others as before', () => {
		const existing: ITaskStatusUpdateInput = { isSystem: false, isDefault: true, isDone: true, value: 'done' };
		// @ts-expect-error a customer label is the helpdesk's to set
		const created: Partial<ITaskStatusCreateInput> = { customerLabels: { en: 'Solved' } };
		// @ts-expect-error a waiting status is the helpdesk's to set
		const waiting: ITaskStatusUpdateInput = { isWaiting: true };
		// @ts-expect-error a closed status is the helpdesk's to set
		const closed: ITaskStatusUpdateInput = { isClosed: true };

		expect([existing, created, waiting, closed].map((input) => Object.keys(input))).toEqual([
			['isSystem', 'isDefault', 'isDone', 'value'],
			['customerLabels'],
			['isWaiting'],
			['isClosed']
		]);
	});
});

describe('the helpdesk vocabulary', () => {
	it('tells every category by its own task status flags, a closed status being a done one', () => {
		const { NEW, IN_PROGRESS, WAITING, DONE, CLOSED } = HELPDESK_STATUS_CATEGORY_FLAGS;
		const setIn = (flags: object) =>
			Object.entries(flags)
				.filter(([, isSet]) => isSet)
				.map(([flag]) => flag);

		expect(Object.keys(HELPDESK_STATUS_CATEGORY_FLAGS)).toEqual(Object.values(HelpdeskStatusCategoryEnum));
		expect(setIn(NEW)).toEqual(['isTodo']);
		expect(setIn(IN_PROGRESS)).toEqual(['isInProgress']);
		expect(setIn(WAITING)).toEqual(['isWaiting']);
		expect(setIn(DONE)).toEqual(['isDone']);
		expect(setIn(CLOSED)).toEqual(['isDone', 'isClosed']);
	});

	it('names every channel as a source of tickets, beside the agent', () => {
		expect(Object.values(HelpdeskChannelKindEnum)).toEqual([
			'EMAIL',
			'WEB_FORM',
			'CHAT_WIDGET',
			'MESSAGING',
			'PHONE',
			'API',
			'PORTAL',
			'CHAT'
		]);
		expect(Object.values(HelpdeskTicketSourceEnum)).toEqual(['AGENT', ...Object.values(HelpdeskChannelKindEnum)]);
	});

	it('stores the values the tables are designed for', () => {
		expect(Object.values(HelpdeskMessageDirectionEnum)).toEqual(['IN', 'OUT', 'NONE']);
		expect(Object.values(HelpdeskMessageKindEnum)).toEqual([
			'CUSTOMER',
			'AGENT',
			'AUTOMATED',
			'NOTICE',
			'ACKNOWLEDGEMENT'
		]);
		expect(Object.values(HelpdeskDeliveryStatusEnum)).toEqual([
			'RECEIVED',
			'SCHEDULED',
			'QUEUED',
			'SENT',
			'FAILED',
			'BOUNCED',
			'RECORDED'
		]);
		expect(Object.values(HelpdeskComposerModeEnum)).toEqual(['REPLY', 'COMMENT']);
		expect(Object.values(HelpdeskDraftSourceEnum)).toEqual(['AGENT', 'ASSISTANT']);
		expect(Object.values(HelpdeskMoveKindEnum)).toEqual(['MERGE', 'SPLIT']);
		expect(Object.values(HelpdeskSavedReplyScopeEnum)).toEqual(['PERSONAL', 'TEAM', 'ORGANIZATION']);
		expect(Object.values(HelpdeskSuggestionKindEnum)).toEqual([
			'DRAFT',
			'SUMMARY',
			'CLASSIFY',
			'DUPLICATE',
			'TRANSLATE',
			'ASSIST_SUMMARY'
		]);
		expect(Object.values(HelpdeskSuggestionStatusEnum)).toEqual([
			'PROPOSED',
			'ACCEPTED',
			'EDITED',
			'REJECTED',
			'EXPIRED'
		]);
		expect(Object.values(HelpdeskResponderModeEnum)).toEqual(['DRAFT_ONLY', 'SEND_WITHIN_LIMITS']);
		expect(Object.values(HelpdeskResponderActionEnum)).toEqual(['REPLY', 'ASK', 'LINK_ARTICLE', 'TAG']);
		expect(Object.values(HelpdeskResponderOutcomeEnum)).toEqual(['REPLIED', 'DRAFTED', 'HANDED_OVER', 'SKIPPED']);
		expect(Object.values(HelpdeskHandoverReasonEnum)).toHaveLength(7);
		expect(Object.values(HelpdeskAssistStatusEnum)).toEqual(['OPEN', 'CLOSED']);
		expect(Object.values(HelpdeskChannelEventKindEnum)).toEqual([
			'REFUSED',
			'IGNORED_AUTOMATIC',
			'BOUNCE',
			'FAILED'
		]);
		expect(Object.values(HelpdeskClosedReplyModeEnum)).toEqual(['FOLLOW_UP', 'REOPEN']);
	});

	it('fits the 16-character columns of a ticket source and a channel kind', () => {
		expect(longestOf(HelpdeskTicketSourceEnum)).toBeLessThanOrEqual(16);
		expect(longestOf(HelpdeskChannelKindEnum)).toBeLessThanOrEqual(16);
	});

	it('prefixes every refusal and names every event under the helpdesk', () => {
		const events = Object.values(HELPDESK_EVENT_NAMES);

		expect(Object.values(HelpdeskErrorCodeEnum)).toEqual([
			'HELPDESK_REPLY_STALE',
			'HELPDESK_FIELD_CLOSED',
			'HELPDESK_MERGE_CYCLE',
			'HELPDESK_MERGE_TARGET_MERGED',
			'HELPDESK_UNDO_EXPIRED',
			'HELPDESK_PIN_LIMIT',
			'HELPDESK_BUDGET_REACHED',
			'HELPDESK_CHANNEL_PAUSED'
		]);
		expect(events).toEqual([
			'helpdesk.ticket.created',
			'helpdesk.ticket.updated',
			'helpdesk.ticket.status_changed',
			'helpdesk.ticket.assigned',
			'helpdesk.ticket.merged',
			'helpdesk.ticket.split',
			'helpdesk.ticket.deleted',
			'helpdesk.ticket.restored',
			'helpdesk.message.received',
			'helpdesk.message.sent',
			'helpdesk.message.failed',
			'helpdesk.message.bounced',
			'helpdesk.suggestion.decided',
			'helpdesk.responder.handed_over'
		]);
		expect(HELPDESK_TICKET_RECORD_TYPE).toBe('helpdesk.ticket');
	});

	it('gives each port a token of its own, equal to its name', () => {
		expect({
			HELPDESK_TICKETS,
			HELPDESK_MAIL,
			HELPDESK_ASSISTANT,
			HELPDESK_KNOWLEDGE,
			HELPDESK_CHAT,
			HELPDESK_MESSAGING,
			HELPDESK_APPROVALS,
			HELPDESK_SATISFACTION
		}).toEqual({
			HELPDESK_TICKETS: 'HELPDESK_TICKETS',
			HELPDESK_MAIL: 'HELPDESK_MAIL',
			HELPDESK_ASSISTANT: 'HELPDESK_ASSISTANT',
			HELPDESK_KNOWLEDGE: 'HELPDESK_KNOWLEDGE',
			HELPDESK_CHAT: 'HELPDESK_CHAT',
			HELPDESK_MESSAGING: 'HELPDESK_MESSAGING',
			HELPDESK_APPROVALS: 'HELPDESK_APPROVALS',
			HELPDESK_SATISFACTION: 'HELPDESK_SATISFACTION'
		});
	});
});

describe('the helpdesk shapes', () => {
	it('keeps a ticket by its task, with only the source beside it required', () => {
		const ticket: IHelpdeskTicket = { taskId: 'task-1', source: HelpdeskTicketSourceEnum.EMAIL };
		const { taskId, ...withoutTask } = ticket;
		// @ts-expect-error a ticket without a task is no ticket
		const orphan: IHelpdeskTicket = withoutTask;

		expect([taskId, orphan.source]).toEqual(['task-1', 'EMAIL']);
	});

	it('never writes the bookkeeping of a ticket through an update', () => {
		const update: IHelpdeskTicketUpdateInput = { title: 'Invoice missing', statusId: 'status-1' };
		// @ts-expect-error when a ticket was closed is the helpdesk's to state
		const closedAt: IHelpdeskTicketUpdateInput = { ...update, closedAt: new Date(0) };
		// @ts-expect-error a merge has its own route
		const merged: IHelpdeskTicketUpdateInput = { ...update, mergedIntoTaskId: 'task-2' };

		expect([Object.keys(closedAt), Object.keys(merged)]).toEqual([
			['title', 'statusId', 'closedAt'],
			['title', 'statusId', 'mergedIntoTaskId']
		]);
	});

	it('shows a customer neither blind copies nor delivery errors, nor whose message it was', () => {
		const shown: IHelpdeskCustomerMessage = { id: 'message-1', postedAt: new Date(0), from: 'SUPPORT' };
		// @ts-expect-error agents only
		const blindCopies: IHelpdeskCustomerMessage = { ...shown, bccAddresses: [] };
		// @ts-expect-error agents only
		const error: IHelpdeskCustomerMessage = { ...shown, deliveryError: 'Mailbox full' };
		// @ts-expect-error agents only
		const origin: IHelpdeskCustomerMessage = { ...shown, originCustomerContactId: 'contact-2' };

		expect([blindCopies, error, origin].map(({ from }) => from)).toEqual(['SUPPORT', 'SUPPORT', 'SUPPORT']);
	});

	it('asks for the tickets of a contact or a customer, never of nobody', () => {
		const scope = { tenantId: 'tenant-1', organizationId: 'organization-1' };
		const own: HelpdeskParty = { ...scope, requesterContactId: 'contact-1' };
		const customer: HelpdeskParty = { ...scope, customerContactId: 'contact-2' };
		// @ts-expect-error a party that names no contact would be every contact
		const nobody: HelpdeskParty = { ...scope };

		expect([own, customer, nobody].map((party) => Object.keys(party).length)).toEqual([3, 3, 2]);
	});

	it('decides a suggestion, and never back to proposed', () => {
		const accepted: IHelpdeskSuggestionDecisionInput = { status: HelpdeskSuggestionStatusEnum.ACCEPTED };
		// @ts-expect-error a decision accepts, edits or rejects
		const undecided: IHelpdeskSuggestionDecisionInput = { status: HelpdeskSuggestionStatusEnum.PROPOSED };

		expect([accepted.status, undecided.status]).toEqual(['ACCEPTED', 'PROPOSED']);
	});

	it('carries ids in an event, never a text', () => {
		const payload: IHelpdeskEventPayload = {
			tenantId: 'tenant-1',
			organizationId: 'organization-1',
			taskId: 'task-1',
			messageId: 'message-1'
		};
		// @ts-expect-error a consumer reads the ticket itself, under its reader's rights
		const withSubject: IHelpdeskEventPayload = { ...payload, subject: 'Invoice missing' };

		expect(Object.keys(withSubject)).toHaveLength(5);
	});
});

describe('the helpdesk ports', () => {
	const ticket = { tenantId: 'tenant-1', organizationId: 'organization-1', taskId: 'task-1' };

	it('runs a lifecycle that listens to one change only, on the transaction of the change', async () => {
		const heard: string[] = [];
		const lifecycle: HelpdeskTicketLifecycle<{ transactionId: string }> = {
			messageAdded: async (ref, message, transaction) => {
				heard.push(`${transaction.transactionId}:${ref.taskId}:${message.kind}`);
			}
		};
		const message: IHelpdeskTicketMessage = {
			id: 'message-1',
			taskId: 'task-1',
			postedAt: new Date(0),
			direction: HelpdeskMessageDirectionEnum.IN,
			kind: HelpdeskMessageKindEnum.CUSTOMER,
			channelKind: HelpdeskChannelKindEnum.EMAIL,
			deliveryStatus: HelpdeskDeliveryStatusEnum.RECEIVED
		};

		await lifecycle.created?.(ticket, { contactId: 'contact-1' }, { transactionId: 'tx-7' });
		await lifecycle.messageAdded?.(ticket, message, { transactionId: 'tx-7' });

		expect(heard).toEqual(['tx-7:task-1:CUSTOMER']);
	});

	it('hands a mail provider the message once under its key', async () => {
		const sent = new Map<string, string>();
		const mail: IHelpdeskMail = {
			send: async ({ idempotencyKey, to }) => {
				sent.set(idempotencyKey, to.join());
				return { reference: idempotencyKey, status: HelpdeskDeliveryStatusEnum.QUEUED };
			},
			status: async (_scope, reference) =>
				sent.has(reference) ? { reference, status: HelpdeskDeliveryStatusEnum.SENT } : null
		};
		const email = {
			...ticket,
			mailboxId: 'mailbox-1',
			to: ['marie@example.com'],
			subject: 'Re: Invoice missing',
			html: '<p>Here it is.</p>',
			text: 'Here it is.',
			idempotencyKey: 'message-1'
		};

		await mail.send(email);
		const again = await mail.send(email);

		expect(sent.size).toBe(1);
		expect((await mail.status(ticket, again.reference))?.status).toBe('SENT');
		expect(await mail.status(ticket, 'message-2')).toBeNull();
	});

	it('types each proposal by its kind', async () => {
		const draft: IHelpdeskProposal<HelpdeskSuggestionKindEnum.DRAFT> = {
			payload: { bodyHtml: '<p>Here it is.</p>' },
			confidence: 0.82
		};
		const assistant: Pick<IHelpdeskAssistant, 'draft'> = { draft: async () => draft };
		// @ts-expect-error a summary says what was asked
		const summary: IHelpdeskProposal<HelpdeskSuggestionKindEnum.SUMMARY> = { payload: draft.payload };

		expect((await assistant.draft(ticket)).payload.bodyHtml).toBe('<p>Here it is.</p>');
		expect(summary.payload).toBe(draft.payload);
	});

	it('names who an article is for', () => {
		const audiences: HelpdeskArticleAudience[] = ['AGENTS', 'CUSTOMERS', 'EVERYONE'];

		expect(audiences).toHaveLength(3);
	});
});

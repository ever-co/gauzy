import { ID } from './base-entity.model';

/**
 * The health of a deal, the actions proposed for it, and what an assistant prepares from it. An assistant writes
 * nothing by itself: every answer here is a proposal until a user accepts it.
 */

export enum DealHealthState {
	GOOD = 'GOOD',
	AT_RISK = 'AT_RISK',
	POOR = 'POOR'
}

/** What a deal's health is computed from. */
export enum DealHealthSignalKind {
	NO_RECENT_ACTIVITY = 'NO_RECENT_ACTIVITY',
	/** Longer in its stage than half of the won deals were. */
	SLOW_IN_STAGE = 'SLOW_IN_STAGE',
	CLOSE_DATE_PASSED = 'CLOSE_DATE_PASSED',
	NO_DECISION_MAKER = 'NO_DECISION_MAKER',
	QUOTATION_UNANSWERED = 'QUOTATION_UNANSWERED',
	OVERDUE_TASKS = 'OVERDUE_TASKS',
	AMOUNT_LOWERED = 'AMOUNT_LOWERED'
}

export interface IDealHealthSignal {
	kind: DealHealthSignalKind;
	/** The points the signal takes from the score. */
	weight: number;
	/** The number behind the signal: days, or a count of tasks. */
	value?: number;
}

export interface IDealHealth {
	dealId: ID;
	state: DealHealthState;
	/** 0–100. */
	score: number;
	signals: IDealHealthSignal[];
	/** A short text. Only with a text generation provider. */
	summary?: string;
	computedAt: Date;
}

export enum CrmNextActionKind {
	FOLLOW_UP = 'FOLLOW_UP',
	TASK = 'TASK',
	MEETING = 'MEETING',
	FIELD_UPDATE = 'FIELD_UPDATE'
}

/** The most actions proposed for a deal at once. */
export const CRM_NEXT_ACTION_LIMIT = 3;

export interface ICrmNextAction {
	kind: CrmNextActionKind;
	title: string;
	reason: string;
	/** What accepting it writes: a draft text, a task, a meeting or field values. */
	payload?: Record<string, unknown>;
}

export interface ICrmFollowUpInput {
	dealId: ID;
	/** What the user wants the message to say. */
	instruction?: string;
}

/** A message to the people of a deal. It is never sent by the assistant. */
export interface ICrmFollowUpDraft {
	dealId: ID;
	recipientContactIds: ID[];
	subject: string;
	body: string;
}

export interface ICrmConversationUpdateInput {
	leadId?: ID;
	dealId?: ID;
	/** The notes or the transcript. */
	conversation: string;
	/** Left out means a preview. */
	preview?: boolean;
}

/** One change read from a conversation, with the sentence it came from. */
export interface ICrmConversationProposal {
	kind: 'FIELD' | 'PERSON' | 'NEXT_STEP';
	field?: string;
	from?: unknown;
	to: unknown;
	sentence: string;
}

export interface ICrmConversationUpdateResult {
	preview: boolean;
	proposals: ICrmConversationProposal[];
}

/** What to know before a meeting about a deal or with an organization. */
export interface ICrmMeetingBrief {
	dealId?: ID;
	organizationContactId?: ID;
	text: string;
	people: { contactId: ID; name: string; jobTitle?: string; role?: string }[];
	risks: DealHealthSignalKind[];
	questions: string[];
}

/** Whether a value read from a request or a column is a health state. */
export function isDealHealthState(value: unknown): value is DealHealthState {
	return (Object.values(DealHealthState) as unknown[]).includes(value);
}

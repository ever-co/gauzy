import { IBasePerTenantAndOrganizationEntityModel, ID } from './base-entity.model';
import { CurrencyCode, DecimalString } from './money.model';

/**
 * What the CRM adds to a deal: its value, its outcome, the people and items on it, the records made from it, and the
 * hand-off of a won deal to the rest of the platform.
 */

export enum DealOutcome {
	OPEN = 'OPEN',
	WON = 'WON',
	LOST = 'LOST'
}

/** The fields the CRM adds to a deal. All are optional: a deal created outside the CRM has only an outcome. */
export interface IDealCrmFields {
	/** The user responsible for the deal. */
	ownerUserId?: ID;
	/** The pipeline of the deal's stage. */
	pipelineId?: ID;
	amount?: DecimalString;
	currency?: CurrencyCode;
	/** The amount follows the net total of the lines. Null follows the organization's setting. */
	amountFromLines?: boolean;
	/** The probability in percent, 0–100. The existing 0–5 rating is `probability`. */
	probabilityPercent?: number;
	/** The stage a user set the probability in. While the deal is in it, the stage's default does not replace it. */
	probabilitySetInStageId?: ID;
	/** `YYYY-MM-DD`. */
	expectedCloseDate?: string;
	outcome?: DealOutcome;
	closedAt?: Date;
	/** The accepted quotation or estimate. */
	wonQuotationId?: ID;
	/** The stage the deal was in when it was lost. */
	lostAtStageId?: ID;
	lostNote?: string;
	stageEnteredAt?: Date;
	lastActivityAt?: Date;
	nextStep?: string;
	/** `YYYY-MM-DD`. */
	nextStepDueAt?: string;
	description?: string;
	dealTypeId?: ID;
	sourceId?: ID;
	campaignId?: ID;
	territoryId?: ID;
	/** The lead the deal was converted from. */
	sourceLeadId?: ID;
	/** The number of the deal in the organization's own series. Unique per organization. */
	reference?: string;
	/** The key of the deal in another system. Unique per organization, and the update key of imports. */
	externalId?: string;
}

/** What a line of items belongs to. */
export enum CrmLineOwnerType {
	LEAD = 'LEAD',
	DEAL = 'DEAL'
}

/** How often a line is charged. */
export enum CrmLineRecurrence {
	NONE = 'NONE',
	MONTHLY = 'MONTHLY',
	QUARTERLY = 'QUARTERLY',
	YEARLY = 'YEARLY'
}

/** One item, or one line of text, a lead is interested in or a deal is about. */
export interface ICrmLine extends IBasePerTenantAndOrganizationEntityModel {
	ownerType: CrmLineOwnerType;
	ownerId: ID;
	position: number;
	/** Null for a line of text. */
	productId?: ID;
	productVariantId?: ID;
	unitId?: ID;
	description?: string;
	quantity: DecimalString;
	unitPrice: DecimalString;
	discountPercent?: DecimalString;
	/** The quantity times the price, less the discount, without tax. */
	netAmount: DecimalString;
	currency: CurrencyCode;
	recurrence: CrmLineRecurrence;
	/** For how many periods a recurring line is charged. Null has no end. */
	recurrenceCount?: number;
	isService?: boolean;
	/** The hours sold with a service line. */
	hours?: number;
}

/** The value of the lines of one lead or deal, without tax. */
export interface ICrmLineTotals {
	currency: CurrencyCode;
	oneTime: DecimalString;
	recurring: { recurrence: Exclude<CrmLineRecurrence, CrmLineRecurrence.NONE>; amount: DecimalString }[];
	total: DecimalString;
}

/** A person on a deal. */
export interface IDealPerson extends IBasePerTenantAndOrganizationEntityModel {
	dealId: ID;
	contactId: ID;
	/** An item of the organization's list of deal roles. */
	roleItemId?: ID;
	/** At most one person of a deal is its primary one. */
	isPrimary: boolean;
}

/** What an item recorded with the outcome of a deal is. */
export enum DealOutcomeItemKind {
	REASON = 'REASON',
	/** What the customer chose instead. */
	CHOSEN_ALTERNATIVE = 'CHOSEN_ALTERNATIVE'
}

export interface IDealOutcomeItem extends IBasePerTenantAndOrganizationEntityModel {
	dealId: ID;
	kind: DealOutcomeItemKind;
	itemId: ID;
}

export interface IDealWinInput {
	/** Today or earlier, `YYYY-MM-DD`. Defaults to today. */
	closedOn?: string;
	preview?: boolean;
}

export interface IDealLoseInput {
	reasonIds: ID[];
	chosenAlternativeIds?: ID[];
	note?: string;
	/** Marks the open quotations of the deal lost in the same step. Without it, an open quotation refuses the loss. */
	loseOpenQuotations?: boolean;
	preview?: boolean;
}

/** Why a record is linked to a deal. */
export enum DealLinkRole {
	CREATED_FROM_DEAL = 'CREATED_FROM_DEAL',
	RELATED = 'RELATED'
}

/** A record linked to a deal: a quotation, an estimate, an invoice, a project, a contract. */
export interface IDealLink {
	dealId: ID;
	role: DealLinkRole;
	/** The kind of the linked record: a `BaseEntityEnum` value or the key of a registered record type. */
	targetEntity: string;
	targetEntityId: ID;
	title?: string;
}

/** What can be created from a won deal. */
export enum DealHandOffTarget {
	PROJECT = 'PROJECT',
	ORDER = 'ORDER',
	SUBSCRIPTION = 'SUBSCRIPTION',
	CONTRACT = 'CONTRACT'
}

export interface IDealHandOffInput {
	targets: DealHandOffTarget[];
	preview?: boolean;
}

/** What a hand-off creates for one target, or why it creates nothing. */
export interface IDealHandOffItem {
	target: DealHandOffTarget;
	title: string;
	/** Tasks of a project, lines of an order or a subscription. */
	lines: { title: string; quantity?: DecimalString; amount?: DecimalString; hours?: number }[];
	/** The created record. Null in a preview and when nothing was created. */
	createdId?: ID;
	/** The coded reason the target is not possible for this deal or this user. */
	refusalCode?: string;
}

export interface IDealHandOffResult {
	dealId: ID;
	preview: boolean;
	items: IDealHandOffItem[];
}

/** What was delivered, tracked, invoiced and paid for a won deal. */
export interface IDealDelivery {
	dealId: ID;
	currency: CurrencyCode;
	amount: DecimalString;
	invoicedAmount: DecimalString;
	paidAmount: DecimalString;
	hoursSold: number;
	hoursTracked: number;
	trackedCost?: DecimalString;
	projects: { projectId: ID; name: string; tasksDone: number; tasksTotal: number }[];
	subscriptions: { subscriptionId: ID; status: string }[];
	links: IDealLink[];
}

/** Whether a value read from a request or a column is an outcome. */
export function isDealOutcome(value: unknown): value is DealOutcome {
	return (Object.values(DealOutcome) as unknown[]).includes(value);
}

import { ID } from './base-entity.model';
import { CurrencyCode, DecimalString } from './money.model';
import { ContactType, IOrganizationContact } from './organization-contact.model';

/**
 * A lead: a contact of type `LEAD` in the lead process. These are the fields a lead adds to the contact record, and
 * the shapes of its conversion into a person, an organization and a deal.
 */

/** How far a salesperson got in deciding whether a lead is worth pursuing. */
export enum LeadQualification {
	NOT_ASSESSED = 'NOT_ASSESSED',
	IN_PROGRESS = 'IN_PROGRESS',
	QUALIFIED = 'QUALIFIED',
	NOT_QUALIFIED = 'NOT_QUALIFIED'
}

/** The band a lead's score falls in. The bands are a setting of the organization. */
export enum LeadTemperature {
	COLD = 'COLD',
	WARM = 'WARM',
	HOT = 'HOT'
}

/** What happened to a lead after it was converted, derived from its deals and their quotations. */
export enum LeadProgress {
	/** Not converted yet. */
	OPEN = 'OPEN',
	DEAL_OPEN = 'DEAL_OPEN',
	QUOTATION_OPEN = 'QUOTATION_OPEN',
	QUOTATION_LOST = 'QUOTATION_LOST',
	CUSTOMER = 'CUSTOMER'
}

/** What converting an already converted lead does. */
export enum LeadReconversionPolicy {
	/** Create one more deal for the same person and organization. */
	ANOTHER_DEAL = 'ANOTHER_DEAL',
	/** Answer with the deal the lead was converted to. */
	EXISTING_DEAL = 'EXISTING_DEAL',
	REFUSE = 'REFUSE'
}

/** The most leads one bulk conversion accepts. */
export const LEAD_BULK_CONVERSION_LIMIT = 500;

/** A profile of a contact on a social network. */
export interface IContactSocialLink {
	/** The network, as the contact form offers it (`linkedin`) or as it was typed. */
	network: string;
	url: string;
}

/**
 * How a lead reached the organization, as the intake received it. Users read it and do not edit it: the source they
 * edit is the contact's `acquiredChannel`, and the campaign is a reference in `campaignId`.
 */
export interface IContactIntake {
	source?: string;
	medium?: string;
	content?: string;
	keyword?: string;
	referrer?: string;
	landingPage?: string;
	/** The channel, the form and the identifier the intake has for this lead. */
	channelId?: string;
	formId?: string;
	externalId?: string;
}

/** The fields a contact record has for the lead process. All are optional: a contact outside it has none of them. */
export interface IContactLeadFields {
	/** The user responsible for the lead, person or organization. */
	ownerUserId?: ID;
	/** The stage of a lead pipeline the lead is in. */
	leadStageId?: ID;
	/** The score, 0–100. */
	leadScore?: number;
	leadTemperature?: LeadTemperature;
	qualification?: LeadQualification;
	qualifiedAt?: Date;
	qualifiedByUserId?: ID;
	convertedAt?: Date;
	convertedByUserId?: ID;
	/** The deal the lead was converted to first. */
	convertedDealId?: ID;
	campaignId?: ID;
	intake?: IContactIntake;
}

/** A contact that is a lead. */
export interface ILead extends IOrganizationContact {
	contactType: ContactType.LEAD;
}

/** One rule that contributed to a score. */
export interface ILeadScoreContribution {
	ruleId?: ID;
	name: string;
	/** The points the rule gave, negative when it took some. */
	points: number;
}

/** The score of a lead with the rules behind it. */
export interface ILeadScoreBreakdown {
	score: number;
	temperature: LeadTemperature;
	contributions: ILeadScoreContribution[];
	/** Points lost for weeks without activity. */
	decay: number;
	computedAt: Date;
	/** What the last change came from. */
	lastChange?: { from: number; to: number; cause: string; at: Date };
}

/** The deal a conversion creates. */
export interface ILeadConversionDealInput {
	title?: string;
	pipelineId?: ID;
	stageId?: ID;
	amount?: DecimalString;
	currency?: CurrencyCode;
	/** The date the deal is expected to close, `YYYY-MM-DD`. */
	expectedCloseDate?: string;
	/** Values for the other fields the organization requires at conversion, by field key. */
	fields?: Record<string, unknown>;
}

/** What a caller states when a lead is converted. */
export interface ILeadConversionInput {
	/** An existing organization to reuse. */
	organizationContactId?: ID;
	/** The name of an organization to create when none is reused. Defaults to the lead's company name. */
	companyName?: string;
	/** An existing person the lead is merged into. */
	personContactId?: ID;
	/** Left out for a conversion to a customer without a deal. */
	deal?: ILeadConversionDealInput;
	reconversion?: LeadReconversionPolicy;
	/** Answers with what the conversion would do, and writes nothing. */
	preview?: boolean;
}

/** What a conversion did, or would do for a preview. */
export interface ILeadConversionResult {
	leadId: ID;
	personContactId?: ID;
	organizationContactId?: ID;
	dealId?: ID;
	/** The lead had been converted before and nothing new was created. */
	alreadyConverted: boolean;
	preview: boolean;
}

export enum LeadBulkConversionStatus {
	CONVERTED = 'CONVERTED',
	SKIPPED = 'SKIPPED',
	FAILED = 'FAILED'
}

/** One pipeline and one set of defaults for every lead of the list; each lead is converted alone. */
export interface ILeadBulkConversionInput {
	/** At most {@link LEAD_BULK_CONVERSION_LIMIT}. */
	leadIds: ID[];
	deal?: ILeadConversionDealInput;
	reconversion?: LeadReconversionPolicy;
}

export interface ILeadBulkConversionItem {
	leadId: ID;
	status: LeadBulkConversionStatus;
	dealId?: ID;
	/** The coded reason a lead was skipped or failed. */
	code?: string;
	message?: string;
}

/** Whether a value read from a request or a column is a qualification. */
export function isLeadQualification(value: unknown): value is LeadQualification {
	return (Object.values(LeadQualification) as unknown[]).includes(value);
}

/** Whether a value read from a request or a column is a temperature. */
export function isLeadTemperature(value: unknown): value is LeadTemperature {
	return (Object.values(LeadTemperature) as unknown[]).includes(value);
}

/** Whether a contact is a lead. */
export function isLead(contact: Pick<IOrganizationContact, 'contactType'> | null | undefined): contact is ILead {
	return contact?.contactType === ContactType.LEAD;
}

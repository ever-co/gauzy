import { IBasePerTenantAndOrganizationEntityModel, ID } from './base-entity.model';
import { IContactBuyer } from './contact-buyer.model';
import { IContactSocialLink } from './crm-lead.model';
import { CurrencyCode, DecimalString } from './money.model';
import { IOrganizationContact } from './organization-contact.model';

/**
 * Organizations and people of the CRM. Both are contact records: an organization is a contact whose party kind is a
 * company, a person one whose party kind is an individual, and a person's place in an organization is a membership.
 */

/** Whether a contact record is a person or an organization, as its `partyKind` column holds it. */
export type CrmPartyKind = 'INDIVIDUAL' | 'COMPANY';

/** How many people an organization employs. */
export enum EmployeeBand {
	FROM_1_TO_10 = '1-10',
	FROM_11_TO_50 = '11-50',
	FROM_51_TO_200 = '51-200',
	FROM_201_TO_500 = '201-500',
	FROM_501_TO_1000 = '501-1000',
	FROM_1001_TO_5000 = '1001-5000',
	OVER_5000 = '5001+'
}

/** The fields a contact record has for the profile of a person or an organization. All are optional. */
export interface IContactProfileFields {
	/** The job title a lead, or a person without an organization, typed. A member's title is on the membership. */
	jobTitle?: string;
	/** The company name a lead, or a person without an organization, typed. */
	companyName?: string;
	employeeBand?: EmployeeBand;
	annualRevenue?: DecimalString;
	annualRevenueCurrency?: CurrencyCode;
	territoryId?: ID;
	socialLinks?: IContactSocialLink[];
	/** The language the party is written to in, as a language tag (`en`, `pt-BR`). */
	languageCode?: string;
	/** The number of the record in the organization's own series. Unique per organization. */
	reference?: string;
	/** The digits of `primaryPhone`, kept by the platform for matching. */
	readonly phoneKey?: string;
	/** The host name of the website, kept by the platform for matching. */
	readonly websiteDomain?: string;
	/** The name without accents, case and legal form, kept by the platform for matching. */
	readonly nameKey?: string;
}

/** An organization of the CRM. */
export interface ICrmOrganization extends IOrganizationContact {
	partyKind: 'COMPANY';
}

/** A person of the CRM. */
export interface ICrmPerson extends IOrganizationContact {
	partyKind: 'INDIVIDUAL';
}

export enum ContactChannelKind {
	EMAIL = 'EMAIL',
	PHONE = 'PHONE',
	MOBILE = 'MOBILE',
	/** The name of an account on a messaging service. */
	HANDLE = 'HANDLE'
}

/** One more email, phone or messaging account of a contact, beside the primary ones on the contact record. */
export interface IContactChannel extends IBasePerTenantAndOrganizationEntityModel {
	contactId: ID;
	kind: ContactChannelKind;
	/** What the channel is for (`work`, `home`, the name of the messaging service). */
	label?: string;
	value: string;
	/** The value as it is compared: a lower-cased email, the digits of a phone. */
	readonly valueKey?: string;
}

/** What a membership adds to a buyer row: a person's place in an organization. */
export interface IContactMembershipFields {
	jobTitle?: string;
	department?: string;
	/** The membership of the person this one reports to, in the same organization. */
	reportsToBuyerId?: ID;
	/** The first person to contact in the organization. At most one per organization. */
	isPrimary?: boolean;
	/** When the person left. The row stays as history. */
	endedAt?: Date;
}

/** One person of an organization's relationship map. */
export interface ICrmRelationshipMapMember {
	membership: Pick<IContactBuyer, 'id' | 'role'> & IContactMembershipFields;
	contactId: ID;
	name: string;
	/** The open deals the person is on, with their role in each. */
	deals: { dealId: ID; title: string; roleItemId?: ID; isPrimary: boolean }[];
	lastContactAt?: Date;
}

export enum CrmRelationshipFlagKind {
	NO_DECISION_MAKER = 'NO_DECISION_MAKER',
	NO_RECENT_CONTACT = 'NO_RECENT_CONTACT'
}

/** The people of an organization, their reporting lines and the open deals that need attention. */
export interface ICrmRelationshipMap {
	organizationContactId: ID;
	/** Every current member. The tree is drawn from `membership.reportsToBuyerId`. */
	members: ICrmRelationshipMapMember[];
	flags: { dealId: ID; kind: CrmRelationshipFlagKind }[];
}

/** Whether a contact is an organization. Any other value of `partyKind`, and none, is not one. */
export function isCrmOrganization(contact: { partyKind?: string | null } | null | undefined): boolean {
	return contact?.partyKind === 'COMPANY';
}

/** Whether a contact is a person. */
export function isCrmPerson(contact: { partyKind?: string | null } | null | undefined): boolean {
	return contact?.partyKind === 'INDIVIDUAL';
}

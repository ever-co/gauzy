import { IBasePerTenantAndOrganizationEntityModel, ID } from './base-entity.model';
import { CurrencyCode, DecimalString } from './money.model';

/** Contracts with a customer, a vendor or an employee: their terms, signatures, obligations and renewals. */

export enum CrmContractPartyType {
	CONTACT = 'CONTACT',
	VENDOR = 'VENDOR',
	EMPLOYEE = 'EMPLOYEE'
}

export enum CrmContractStatus {
	DRAFT = 'DRAFT',
	AWAITING_SIGNATURE = 'AWAITING_SIGNATURE',
	/** Signed by both sides, before its start date. */
	SIGNED = 'SIGNED',
	/** Signed and within its dates. */
	ACTIVE = 'ACTIVE',
	EXPIRED = 'EXPIRED',
	/** Ended before its end date. */
	TERMINATED = 'TERMINATED',
	/** Withdrawn before it was signed. */
	CANCELLED = 'CANCELLED'
}

/** How far the requirements of a contract are met. */
export enum CrmContractFulfilment {
	/** The contract has no requirement. */
	NOT_APPLICABLE = 'NOT_APPLICABLE',
	OPEN = 'OPEN',
	PARTLY = 'PARTLY',
	FULFILLED = 'FULFILLED',
	/** A requirement passed its due date unfulfilled. */
	LAPSED = 'LAPSED'
}

/** How a contract follows the one before it. */
export enum CrmContractChainKind {
	AMENDMENT = 'AMENDMENT',
	RENEWAL = 'RENEWAL'
}

/** What a contract was made from. */
export enum CrmContractSourceType {
	DEAL = 'DEAL',
	QUOTATION = 'QUOTATION',
	ORDER = 'ORDER',
	PROJECT = 'PROJECT',
	PURCHASE_ORDER = 'PURCHASE_ORDER',
	INVOICE = 'INVOICE'
}

export enum CrmContractSignerRole {
	/** Signs for the other party. */
	PARTY = 'PARTY',
	/** Countersigns for the organization. */
	ORGANIZATION = 'ORGANIZATION'
}

export interface ICrmContract extends IBasePerTenantAndOrganizationEntityModel {
	/** Unique per organization. */
	number: string;
	title: string;
	partyType: CrmContractPartyType;
	partyId: ID;
	ownerUserId?: ID;
	dealId?: ID;
	templateId?: ID;
	sourceType?: CrmContractSourceType;
	sourceId?: ID;
	/** The contract this one amends or renews. */
	previousContractId?: ID;
	chainKind?: CrmContractChainKind;
	/** `YYYY-MM-DD`. */
	startDate?: string;
	/** `YYYY-MM-DD`, not before the start date. Null has no end. */
	endDate?: string;
	/** The terms as sanitized HTML. They do not change once the contract is signed. */
	terms?: string;
	value?: DecimalString;
	currency?: CurrencyCode;
	status: CrmContractStatus;
	fulfilment: CrmContractFulfilment;
	autoRenew?: boolean;
	renewalTermMonths?: number;
	noticeDays?: number;
	sentAt?: Date;
	signedAt?: Date;
	activatedAt?: Date;
	terminatedAt?: Date;
	terminationReason?: string;
	cancelledAt?: Date;
	supersededAt?: Date;
	renewalRemindedAt?: Date;
	version?: number;
	signers?: ICrmContractSigner[];
	requirements?: ICrmContractRequirement[];
}

/** Someone who is asked to sign a contract. The signature itself is an acceptance record of the platform. */
export interface ICrmContractSigner extends IBasePerTenantAndOrganizationEntityModel {
	contractId: ID;
	role: CrmContractSignerRole;
	name: string;
	email?: string;
	/** The member of the organization who countersigns. */
	userId?: ID;
	signatureAssetId?: ID;
	/** The scanned copy of a signature on paper. */
	scanAssetId?: ID;
	tokenExpiresAt?: Date;
	/** The acceptance record, set once the signer signed. */
	acceptanceId?: string;
}

/** One obligation of a contract. */
export interface ICrmContractRequirement extends IBasePerTenantAndOrganizationEntityModel {
	contractId: ID;
	position: number;
	title: string;
	/** `YYYY-MM-DD`. */
	dueDate?: string;
	responsibleUserId?: ID;
	note?: string;
	doneAt?: Date;
	doneByUserId?: ID;
}

/** A reusable text of terms with the requirements a contract made from it starts with. */
export interface ICrmContractTemplate extends IBasePerTenantAndOrganizationEntityModel {
	/** The template row that holds the name and the terms. */
	accountingTemplateId: ID;
	requirements?: Pick<ICrmContractRequirement, 'title' | 'note'>[];
}

const SIGNED_STATUSES: readonly unknown[] = Object.freeze([
	CrmContractStatus.SIGNED,
	CrmContractStatus.ACTIVE,
	CrmContractStatus.EXPIRED,
	CrmContractStatus.TERMINATED
]);

/** Whether a value read from a request or a column is a contract status. */
export function isCrmContractStatus(value: unknown): value is CrmContractStatus {
	return (Object.values(CrmContractStatus) as unknown[]).includes(value);
}

/** Whether a contract in this status was signed, so that its terms can only change through an amendment. */
export function isSignedCrmContractStatus(status: CrmContractStatus): boolean {
	return SIGNED_STATUSES.includes(status);
}

import { IBasePerTenantAndOrganizationEntityModel, ID } from './base-entity.model';
import { ContactType } from './organization-contact.model';

/** Duplicate detection among leads, people and organizations, and the merge of the records found. */

/** What happens when a record is entered that looks like an existing one. */
export enum CrmDuplicateRule {
	ALLOW = 'ALLOW',
	/** Shows the likely duplicates, and lets the user save anyway. The default. */
	WARN = 'WARN',
	/** Refuses a record with the email of an existing one, and warns about every other match. */
	REFUSE_SAME_EMAIL = 'REFUSE_SAME_EMAIL'
}

/** Why two records look like the same one. */
export enum CrmDuplicateReason {
	EMAIL = 'EMAIL',
	PHONE = 'PHONE',
	WEBSITE_DOMAIN = 'WEBSITE_DOMAIN',
	SIMILAR_NAME = 'SIMILAR_NAME'
}

/** What is known of the record being entered. */
export interface ICrmDuplicateCheckInput {
	name?: string;
	companyName?: string;
	emails?: string[];
	phones?: string[];
	website?: string;
	/** The record itself, when an existing one is checked. */
	excludeId?: ID;
}

export interface ICrmDuplicateCandidate {
	id: ID;
	name: string;
	contactType: ContactType;
	/** At least one. */
	reasons: CrmDuplicateReason[];
}

export interface ICrmDuplicateCheckResult {
	rule: CrmDuplicateRule;
	/** Whether the rule refuses the record as it was entered. */
	refused: boolean;
	/** The matches the caller may read. */
	candidates: ICrmDuplicateCandidate[];
	/** How many more there are that the caller may not read. */
	hiddenCount: number;
}

/** Two records a user marked as not being duplicates. The pair is stored in one order only. */
export interface ICrmDuplicateDismissal extends IBasePerTenantAndOrganizationEntityModel {
	firstId: ID;
	secondId: ID;
}

/** The fewest and the most records one merge takes, the survivor included. */
export const CRM_MERGE_MIN_RECORDS = 2;
export const CRM_MERGE_MAX_RECORDS = 5;

/** For how many days a merge can be undone. */
export const CRM_MERGE_UNDO_DAYS = 30;

export interface ICrmMergeInput {
	/** The record that stays. */
	survivorId: ID;
	mergedIds: ID[];
	/** For each field, the record whose value wins. A field left out keeps the value of the survivor. */
	fieldChoices?: Record<string, ID>;
	preview?: boolean;
}

export interface ICrmMergeResult {
	/** Null in a preview. */
	mergeId?: ID;
	survivorId: ID;
	preview: boolean;
	/** How many rows of each kind move to the survivor. */
	moves: { entity: string; count: number }[];
	undoableUntil?: Date;
}

export interface ICrmMergeUndoResult {
	mergeId: ID;
	restoredIds: ID[];
	/** Records changed since the merge, which stay on the survivor. */
	kept: { entity: string; entityId: ID }[];
}

/** Whether a value read from a request or a setting is a duplicate rule. */
export function isCrmDuplicateRule(value: unknown): value is CrmDuplicateRule {
	return (Object.values(CrmDuplicateRule) as unknown[]).includes(value);
}

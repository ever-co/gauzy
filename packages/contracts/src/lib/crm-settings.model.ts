import { IBasePerTenantAndOrganizationEntityModel, ID } from './base-entity.model';
import { CrmDuplicateRule } from './crm-duplicate.model';
import { LeadQualification, LeadReconversionPolicy } from './crm-lead.model';
import { IPipelineStageRequiredField } from './crm-pipeline.model';

/** The settings of the CRM, one value per organization, and the lists an organization keeps for it. */

/** The keys the CRM settings are stored under in the platform's settings store. */
export enum CrmSettingKey {
	DUPLICATE_RULE = 'crm.duplicateRule',
	LEAD_OWNER_DEFAULT = 'crm.leadOwnerDefault',
	DEFAULT_LEAD_PIPELINE_ID = 'crm.defaultLeadPipelineId',
	DEFAULT_DEAL_PIPELINE_ID = 'crm.defaultDealPipelineId',
	CONVERTED_STAGE_ID = 'crm.convertedStageId',
	CONVERSION_REQUIREMENTS = 'crm.conversionRequirements',
	RECONVERSION_DEFAULT = 'crm.reconversionDefault',
	AMOUNT_FROM_LINES = 'crm.amountFromLines',
	FORECAST_FIELDS_REQUIRED = 'crm.forecastFieldsRequired',
	CUSTOMER_ON_WIN = 'crm.customerOnWin',
	WIN_ON_ACCEPTANCE = 'crm.winOnAcceptance',
	AUTO_CLOSE = 'crm.autoClose',
	TEMPERATURE_BANDS = 'crm.temperatureBands',
	SCORE_DECAY_PER_WEEK = 'crm.scoreDecayPerWeek',
	HEALTH_THRESHOLDS = 'crm.healthThresholds',
	LEAD_REFERENCE_PREFIX = 'crm.leadReferencePrefix',
	DEAL_REFERENCE_PREFIX = 'crm.dealReferencePrefix',
	/** The CRM pages open in place of the existing contact, pipeline and deal pages. Off by default. */
	OPEN_CRM_PAGES = 'crm.openCrmPages'
}

/** Who owns a lead nobody was named for. */
export enum LeadOwnerDefault {
	CREATOR = 'CREATOR',
	/** The lead stays without an owner. */
	NONE = 'NONE'
}

/** What a lead needs before it can be converted. */
export interface ICrmConversionRequirements {
	/** Deal fields that must have a value. */
	dealFields: IPipelineStageRequiredField[];
	/** The qualification a lead must have. Null asks for none. */
	qualification?: LeadQualification;
}

/** Loses a deal that stays stale. */
export interface ICrmAutoCloseSetting {
	enabled: boolean;
	/** The days after a deal became stale. */
	afterDays?: number;
	/** The lost reason it is closed with. */
	reasonId?: ID;
}

/** The lowest score of a warm and of a hot lead. A lead below `warmFrom` is cold. */
export interface ICrmTemperatureBands {
	warmFrom: number;
	hotFrom: number;
}

/** The highest health score of a deal at risk and of one in poor health. */
export interface ICrmHealthThresholds {
	atRiskBelow: number;
	poorBelow: number;
}

/** The type of the value stored under each key. */
export interface ICrmSettings {
	[CrmSettingKey.DUPLICATE_RULE]: CrmDuplicateRule;
	[CrmSettingKey.LEAD_OWNER_DEFAULT]: LeadOwnerDefault;
	[CrmSettingKey.DEFAULT_LEAD_PIPELINE_ID]: ID | null;
	[CrmSettingKey.DEFAULT_DEAL_PIPELINE_ID]: ID | null;
	/** Null is the first won stage of the lead's pipeline. */
	[CrmSettingKey.CONVERTED_STAGE_ID]: ID | null;
	[CrmSettingKey.CONVERSION_REQUIREMENTS]: ICrmConversionRequirements;
	[CrmSettingKey.RECONVERSION_DEFAULT]: LeadReconversionPolicy;
	[CrmSettingKey.AMOUNT_FROM_LINES]: boolean;
	[CrmSettingKey.FORECAST_FIELDS_REQUIRED]: boolean;
	[CrmSettingKey.CUSTOMER_ON_WIN]: boolean;
	[CrmSettingKey.WIN_ON_ACCEPTANCE]: boolean;
	[CrmSettingKey.AUTO_CLOSE]: ICrmAutoCloseSetting;
	[CrmSettingKey.TEMPERATURE_BANDS]: ICrmTemperatureBands;
	/** Points a lead loses for each week without activity. */
	[CrmSettingKey.SCORE_DECAY_PER_WEEK]: number;
	[CrmSettingKey.HEALTH_THRESHOLDS]: ICrmHealthThresholds;
	[CrmSettingKey.LEAD_REFERENCE_PREFIX]: string;
	[CrmSettingKey.DEAL_REFERENCE_PREFIX]: string;
	[CrmSettingKey.OPEN_CRM_PAGES]: boolean;
}

/** The lists an organization keeps for the CRM. */
export enum CrmListKind {
	LEAD_SOURCE = 'LEAD_SOURCE',
	DEAL_TYPE = 'DEAL_TYPE',
	LOST_REASON = 'LOST_REASON',
	CHOSEN_ALTERNATIVE = 'CHOSEN_ALTERNATIVE',
	SALUTATION = 'SALUTATION',
	DEAL_ROLE = 'DEAL_ROLE'
}

/** The records an item of a list is offered for. */
export enum CrmListAppliesTo {
	LEAD = 'LEAD',
	DEAL = 'DEAL',
	BOTH = 'BOTH'
}

/** One item of a list. An item in use is deactivated and never deleted. */
export interface ICrmListItem extends IBasePerTenantAndOrganizationEntityModel {
	list: CrmListKind;
	/** Unique within the list. */
	name: string;
	/** A stable key. For a lead source it is the value a contact's `acquiredChannel` holds. */
	code?: string;
	description?: string;
	color?: string;
	position: number;
	appliesTo?: CrmListAppliesTo;
	/** A lost reason that asks for a note. */
	requiresNote?: boolean;
	/** Created by the platform. */
	isSystem?: boolean;
}

/** Whether a setting key belongs to the CRM. */
export function isCrmSettingKey(value: unknown): value is CrmSettingKey {
	return (Object.values(CrmSettingKey) as unknown[]).includes(value);
}

/** Whether a value read from a request is one of the CRM lists. */
export function isCrmListKind(value: unknown): value is CrmListKind {
	return (Object.values(CrmListKind) as unknown[]).includes(value);
}

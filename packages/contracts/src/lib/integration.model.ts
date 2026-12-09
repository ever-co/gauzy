import {
	IBaseEntityModel,
	IBasePerTenantAndOrganizationEntityModel,
	IBaseRelationsEntityModel,
	ID
} from './base-entity.model';
import { ITag } from './tag.model';
import { IIntegrationSetting } from './integration-setting.model';
import { IIntegrationCapabilities } from './integration-hub.model';
import { ISyncJobSettings } from './integration-sync.model';

export interface IRelationIntegration {
	integration?: IIntegration;
	integrationId?: ID;
}

export interface IRelationalIntegrationTenant {
	integration?: IIntegrationTenant;
	integrationId?: ID;
}

/** A connection's sync setting for one entity, which is also its sync job: the job columns stay empty until set. */
export interface IIntegrationEntitySetting
	extends IBasePerTenantAndOrganizationEntityModel, IRelationalIntegrationTenant, ISyncJobSettings {
	entity: IntegrationEntity;
	sync: boolean;
	tiedEntities?: IIntegrationEntitySettingTied[];
}

export interface IIntegrationEntitySettingTied extends IBasePerTenantAndOrganizationEntityModel {
	entity: IntegrationEntity;
	sync: boolean;
	integrationEntitySetting?: IIntegrationEntitySetting;
	integrationEntitySettingId?: ID;
}

export interface IIntegrationMap extends IBasePerTenantAndOrganizationEntityModel, IRelationalIntegrationTenant {
	sourceId: string;
	gauzyId: ID;
	/** The values both sides last agreed on, by field: the baseline a two-way sync finds conflicts against. */
	syncedFields?: Record<string, unknown> | null;
	/** When they last agreed. */
	syncedAt?: Date | null;
}

export interface IIntegrationViewModel {
	name: string;
	imgSrc: string;
	navigation_url: string;
	isComingSoon?: boolean;
}

export interface IIntegrationGroupTypeOption {
	id: ID;
	name: string;
}

export interface IIntegrationGroup {
	groupName: string;
	order: number;
	integrationTypes: IIntegrationGroupTypeOption[];
}

export interface IIntegrationTenant extends IBasePerTenantAndOrganizationEntityModel, IRelationIntegration {
	name: IntegrationEnum;
	lastSyncedAt?: Date;
	entitySettings?: IIntegrationEntitySetting[];
	settings?: IIntegrationSetting[];
}

export interface IIntegrationTenantFindInput
	extends IBasePerTenantAndOrganizationEntityModel, IBaseRelationsEntityModel, IRelationIntegration {
	name?: IntegrationEnum;
}

export interface IIntegration extends IBaseEntityModel {
	name: string;
	imgSrc: string;
	isComingSoon?: boolean;
	isPaid?: boolean;
	version?: string;
	docUrl?: string;
	provider?: string;
	redirectUrl?: string;
	isFreeTrial?: boolean;
	freeTrialPeriod?: number;
	order?: number;
	integrationTypes?: IIntegrationType[];
	tags?: ITag[];
	fullImgUrl?: string;
	/** Whether the platform ships it or a plugin's connector declares it; empty on every existing row. */
	source?: IntegrationSource | null;
	/** What it can sync and how it signs in, from its connector's manifest. */
	capabilities?: IIntegrationCapabilities | null;
}

/** Who provides an integration of the catalogue. */
export enum IntegrationSource {
	BUILT_IN = 'BUILT_IN',
	PLUGIN = 'PLUGIN'
}

export interface IIntegrationType extends IBaseEntityModel {
	name: string;
	description: string;
	icon: string;
	groupName: string;
	order: number;
	integrations: IIntegration[];
}

export interface IIntegrationFilter {
	integrationTypeId: string;
	searchQuery: string;
	filter: string;
}

/** */
export interface IIntegrationMapSyncBase
	extends IBasePerTenantAndOrganizationEntityModel, IRelationalIntegrationTenant {
	sourceId?: IIntegrationMap['sourceId'];
}

export interface IIntegrationMapSyncEntity<T> extends IIntegrationMapSyncBase {
	entity: T;
}

export interface IIntegrationMapSyncEntityInput extends IIntegrationMapSyncBase {
	gauzyId: ID;
	entity: IntegrationEntity;
}

export interface IIntegrationTenantCreateInput extends IBasePerTenantAndOrganizationEntityModel, IRelationIntegration {
	name: IntegrationEnum;
	entitySettings?: IIntegrationEntitySetting[];
	settings?: IIntegrationSetting[];
}

export interface IIntegrationTenantUpdateInput extends Partial<IIntegrationTenantCreateInput> {}

export interface IIntegrationMapSyncScreenshot {
	id: ID;
	full_url: string;
	thumb_url: string;
	date: string;
	time_slot: string;
	recorded_at: string;
	user_id: number;
	project_id: number;
	offset_x: number;
	offset_y: number;
	width: number;
	height: number;
	screen: number;
	employeeId?: ID;
}

export enum IntegrationEnum {
	IMPORT_EXPORT = 'Import_Export',
	UPWORK = 'Upwork',
	HUBSTAFF = 'Hubstaff',
	GAUZY_AI = 'Gauzy_AI',
	GITHUB = 'Github',
	JIRA = 'Jira',
	MakeCom = 'MakeCom',
	ZAPIER = 'Zapier',
	ACTIVE_PIECES = 'ActivePieces',
	SIM = 'Sim',
	PLANE = 'Plane',
	LINEAR = 'Linear',
	ASANA = 'Asana',
	TRELLO = 'Trello',
	EVER_ASYNC = 'Ever_Async',
	EVER_CONNECT = 'Ever_Connect',
	/** Ever Works: two-way sync of tasks, teams, goals, missions, ideas, docs, agents and inbox. */
	EVER_WORKS = 'Ever_Works'
}

export enum IntegrationEntity {
	PROJECT = 'Project',
	ORGANIZATION = 'Organization',
	NOTE = 'Note',
	CLIENT = 'Client',
	TASK = 'Task',
	ISSUE = 'Issue',
	LABEL = 'Label',
	ACTIVITY = 'Activity',
	USER = 'User',
	EMPLOYEE = 'Employee',
	TIME_LOG = 'TimeLog',
	TIME_SLOT = 'TimeSlot',
	SCREENSHOT = 'Screenshot',
	INCOME = 'Income',
	EXPENSE = 'Expense',
	PROPOSAL = 'Proposal',
	/** AI Integration Entity */
	JOB_MATCHING = 'JOB_MATCHING',
	EMPLOYEE_PERFORMANCE = 'EMPLOYEE_PERFORMANCE',
	/** Ever Works integration entities (the column is varchar: no migration). */
	GOAL = 'Goal',
	KEY_RESULT = 'KeyResult',
	ORGANIZATION_TEAM = 'OrganizationTeam',
	STRATEGIC_INITIATIVE = 'StrategicInitiative',
	COMMENT = 'Comment',
	/** A file or link of a task kept as a resource link (Asana, Trello, Linear attachments). */
	ATTACHMENT = 'Attachment',
	DOCUMENT = 'Document',
	INBOX_ITEM = 'InboxItem',
	AGENT = 'Agent'
}

export enum IntegrationTypeGroupEnum {
	FEATURED = 'Featured',
	CATEGORIES = 'Categories'
}

export enum IntegrationTypeEnum {
	ALL_INTEGRATIONS = 'All Integrations',
	FOR_SALES_TEAMS = 'For Sales Teams',
	FOR_ACCOUNTANTS = 'For Accountants',
	FOR_SUPPORT_TEAMS = 'For Support Teams',
	CRM = 'CRM',
	SCHEDULING = 'Scheduling',
	TOOLS = 'Tools',
	PROJECT_MANAGEMENT = 'Project Management',
	COMMUNICATION = 'Communication',
	AUTOMATION_TOOLS = 'Automation Tools',
	AI_AGENTS = 'AI Agents'
}

export enum IntegrationFilterEnum {
	ALL = 'All',
	FREE = 'Free',
	PAID = 'Paid'
}

/**
 * Hubstaff Integration
 */
export interface IEntitySettingToSync {
	previousValue: IIntegrationEntitySetting[];
	currentValue: IIntegrationEntitySetting[];
}

export interface IDateRangeActivityFilter {
	start: Date;
	end: Date;
}

export interface IIntegrationAICreateInput extends IBasePerTenantAndOrganizationEntityModel {
	apiKey: string;
	apiSecret: string;
	openAiSecretKey?: string;
	openAiOrganizationId?: string;
}

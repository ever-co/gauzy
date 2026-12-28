import { IManagerAssignable } from './common.model';
import { IEmployee, IEmployeeEntityInput, IMemberEntityBased } from './employee.model';
import { IRelationalOrganizationContact } from './organization-contact.model';
import { ITaggable } from './tag.model';
import { ITask } from './task.model';
import { IOrganizationSprint } from './organization-sprint.model';
import { IPayment } from './payment.model';
import { ITimeLog } from './timesheet.model';
import { IRelationalImageAsset } from './image-asset.model';
import { IOrganizationTeam } from './organization-team.model';
import { IOrganizationProjectModule } from './organization-project-module.model';
import { CrudActionEnum, ProjectBillingEnum, ProjectOwnerEnum } from './organization.model';
import { CurrenciesEnum } from './currency.model';
import { IRelationalRole } from './role.model';
import { IBasePerTenantAndOrganizationEntityModel, ID } from './base-entity.model'; // Base Entities
import { CustomFieldsObject } from './shared-types'; // Shared Types
import { IRelationalOrganizationStrategicInitiatives } from './organization-strategic-initiative.model';

/**
 * Project status enum
 */
export enum ProjectStatusEnum {
	OPEN = 'open',
	IN_PROGRESS = 'in-progress',
	COMPLETED = 'completed',
	CANCELLED = 'cancelled',
	CUSTOM = 'custom',
	/** On hold: its time and tasks are kept, and capacity planning leaves it out. */
	PAUSED = 'paused'
}

// Base interface with optional properties
export interface IRelationalOrganizationProject {
	project?: IOrganizationProject;
	projectId?: ID;
}

// Base interface with optional properties
export interface IOrganizationProjectBase
	extends IBasePerTenantAndOrganizationEntityModel,
		IRelationalImageAsset,
		IRelationalOrganizationContact,
		IOrganizationProjectSetting,
		IRelationalOrganizationStrategicInitiatives,
		ITaggable {
	name?: string;
	startDate?: Date;
	endDate?: Date;
	billing?: ProjectBillingEnum;
	currency?: CurrenciesEnum;
	members?: IOrganizationProjectEmployee[];
	public?: boolean;
	owner?: ProjectOwnerEnum;
	tasks?: ITask[];
	teams?: IOrganizationTeam[];
	timeLogs?: ITimeLog[];
	organizationSprints?: IOrganizationSprint[];
	modules?: IOrganizationProjectModule[];
	taskListType?: TaskListTypeEnum;
	payments?: IPayment[];
	code?: string;
	description?: string;
	color?: string;
	billable?: boolean;
	billingFlat?: boolean;
	openSource?: boolean;
	projectUrl?: string;
	openSourceProjectUrl?: string;
	budget?: number;
	budgetType?: OrganizationProjectBudgetTypeEnum;
	membersCount?: number;
	imageUrl?: string;
	status?: ProjectStatusEnum;
	icon?: string;
	archiveTasksIn?: number;
	closeTasksIn?: number;
	defaultAssigneeId?: ID;
	defaultAssignee?: IEmployee;
	/** What the client is billed per hour of the project's time, in the project's currency, else the organization's. */
	billRateValue?: number | null;
}

// Base interface with optional properties of organization project setting
export interface IOrganizationProjectSetting extends IBasePerTenantAndOrganizationEntityModel {
	customFields?: CustomFieldsObject;
	isTasksAutoSync?: boolean;
	isTasksAutoSyncOnLabel?: boolean;
	syncTag?: string;
	/** Whether the project's tasks are estimated with its task sizes (`taskSizeId`). Defaults to `true`. */
	isTaskSizeEstimationEnabled?: boolean;
}

export interface IOrganizationProject extends IOrganizationProjectBase {
	/** The key tasks are addressed by (`API` in `API-42`): upper-case letters and digits, unique within the organization. */
	taskKey?: string | null;
	/** The project's former keys, which keep resolving after a rename. */
	taskKeyHistory?: string[] | null;
	name: string; // Make sure these are required
}

export interface IOrganizationProjectsFindInput
	extends IBasePerTenantAndOrganizationEntityModel,
		IRelationalOrganizationContact {
	name?: string;
	public?: boolean;
	billable?: boolean;
	billingFlat?: boolean;
	organizationTeamId?: ID;
	members?: Partial<IOrganizationProjectEmployeeFindInput>;
	relations?: string[];
}

export interface IOrganizationProjectCreateInput extends IOrganizationProjectBase, IMemberEntityBased {
	taskKey?: string | null;
}

export interface IOrganizationProjectUpdateInput extends IOrganizationProjectCreateInput {}

export interface IOrganizationProjectStoreState {
	project: IOrganizationProject;
	action: CrudActionEnum;
}

export interface IOrganizationProjectEmployeeFindInput extends Partial<IOrganizationProjectEmployee> {}

export interface IOrganizationProjectEmployee
	extends IBasePerTenantAndOrganizationEntityModel,
		IEmployeeEntityInput,
		IRelationalRole,
		IManagerAssignable {
	organizationProject: IOrganizationProject;
	organizationProjectId: ID;
	/** What the client is billed per hour of this member's time on the project, over the project's client rate. */
	billRateValue?: number | null;
}

/**
 * A project's client rate, or a member's client rate on a project: a non-negative amount per hour, or `null` to clear
 * it.
 */
export interface IOrganizationProjectRateUpdateInput extends IBasePerTenantAndOrganizationEntityModel {
	billRateValue: number | null;
	/**
	 * The day the new rate prices tracked time from: the time logs started on or after it take the new rate, except time
	 * a live invoice bills. Without it all the time already tracked takes it, unless the organization's time logs keep
	 * their rates (`timeLogsKeepTheirRates`): then only the time logs recorded from now on take it.
	 */
	applyFrom?: Date | string;
}

/** How many time logs a rate change gave the new rate, when it named a day to apply it from. */
export interface IRepricedTimeLogs {
	repricedTimeLogs?: number;
}

export interface IOrganizationProjectMemberRate {
	employeeId: ID;
	billRateValue: number | null;
}

/**
 * A project's client rate and its members' client rates on it, in the project's currency, else the organization's.
 * They bill the client and do not change what members are paid.
 */
export interface IOrganizationProjectRates {
	id: ID;
	billRateValue: number | null;
	currency: string | null;
	members: IOrganizationProjectMemberRate[];
}

// Task List Type Enum
export enum TaskListTypeEnum {
	GRID = 'GRID',
	SPRINT = 'SPRINT'
}

// Organization Project Budget Type Enum
export enum OrganizationProjectBudgetTypeEnum {
	HOURS = 'hours',
	COST = 'cost'
}

export interface IOrganizationProjectEditByEmployeeInput extends IBasePerTenantAndOrganizationEntityModel {
	addedProjectIds?: ID[];
	removedProjectIds?: ID[];
	member: IEmployee;
}

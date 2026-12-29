import { IBasePerTenantAndOrganizationEntityModel, ID } from './base-entity.model';
import { IRelationalOrganizationProject } from './organization-projects.model';
import { IRelationalOrganizationTeam } from './organization-team.model';

export interface ITaskStatus
	extends IBasePerTenantAndOrganizationEntityModel,
		IRelationalOrganizationTeam,
		IRelationalOrganizationProject,
		TaskStatusWorkFlow {
	name: string;
	value: string;
	description?: string;
	icon?: string;
	color?: string;
	order?: number;
	isSystem?: boolean;
	isCollapsed?: boolean;
	isDefault?: boolean;
	/** Waiting for the customer or a third party. Set by the helpdesk only; task screens do not read it. */
	isWaiting?: boolean;
	/** Beside `isDone`: done for good. Set by the helpdesk only; task screens do not read it. */
	isClosed?: boolean;
	/** What a customer reads instead of `name`, per language code. Set by the helpdesk only. */
	customerLabels?: Record<string, string> | null;
	fullIconUrl?: string;
	template?: TaskStatusEnum;
}

export interface TaskStatusWorkFlow {
	isTodo?: boolean;
	isInProgress?: boolean;
	isDone?: boolean;
}

/** Set by the helpdesk on the statuses of its support projects: the status routes answer them, no body states them. */
type HelpdeskSetStatusMember = 'isWaiting' | 'isClosed' | 'customerLabels';

export interface ITaskStatusCreateInput
	extends Omit<ITaskStatus, 'isSystem' | HelpdeskSetStatusMember>,
		Omit<ITaskStatus, 'value' | HelpdeskSetStatusMember> {}

export interface ITaskStatusUpdateInput extends Partial<ITaskStatusCreateInput> {
	id?: ID;
}

export interface ITaskStatusFindInput
	extends IBasePerTenantAndOrganizationEntityModel,
		Pick<ITaskStatus, 'projectId' | 'organizationTeamId'> {}

/**
 * Default task statuses
 */
export enum TaskStatusEnum {
	BACKLOG = 'backlog',
	OPEN = 'open',
	IN_PROGRESS = 'in-progress',
	READY_FOR_REVIEW = 'ready-for-review',
	IN_REVIEW = 'in-review',
	BLOCKED = 'blocked',
	DONE = 'done',
	COMPLETED = 'completed',
	CANCELLED = 'cancelled',
	CUSTOM = 'custom'
}

/**
 * Interface for individual reorder request item.
 */
export interface IReorderDTO extends IBasePerTenantAndOrganizationEntityModel {
	id: ID; // Either a UUID type or a string that follows UUID pattern
	order: number; // New order for the record.
}

/**
 * Interface for the entire reorder request containing multiple items.
 */
export interface IReorderRequestDTO {
	reorder: IReorderDTO[]; // List of reordering instructions.
}

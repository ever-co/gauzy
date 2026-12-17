import { IOrganizationProjectModule } from './organization-project-module.model';
import { IBasePerTenantAndOrganizationEntityModel, ID, JsonData } from './base-entity.model';
import { IOrganizationProject } from './organization-projects.model';
import { ITask } from './task.model';
import { IEmployeeEntityInput, IMemberEntityBased } from './employee.model';
import { IRelationalRole } from './role.model';
import { IUser } from './user.model';
import { IManagerAssignable } from './common.model';

/** [GARD] A sprint's planned hours: employee id → hours (a number, 0 or more). */
export type IOrganizationSprintPlannedHours = Record<string, number>;

// Base interface with optional properties
export interface IRelationalOrganizationSprint {
	organizationSprint?: IOrganizationSprint;
	organizationSprintId?: ID;
}

export interface IOrganizationSprintBase extends IBasePerTenantAndOrganizationEntityModel {
	name?: string;
	goal?: string;
	length?: number; // Duration of Sprint. Default value - 7 (days)
	startDate?: Date;
	endDate?: Date;
	status?: OrganizationSprintStatusEnum;
	dayStart?: number; // Enum ((Sunday-Saturday) => (0-7))
	sprintProgress?: JsonData; // Stores the current state and metrics of the sprint's progress
	/** [GARD] The hours each person is planned to work in the sprint, by employee id. Edited by the sprint's creator. */
	plannedHours?: IOrganizationSprintPlannedHours | null;
	/** [GARD] Empty: a sprint belongs to the organization and holds tasks of any project. Kept for older sprints. */
	project?: IOrganizationProject;
	projectId?: ID | null;
	tasks?: ITask[];
	members?: IOrganizationSprintEmployee[];
	modules?: IOrganizationProjectModule[];
	taskSprints?: IOrganizationSprintTask[];
	fromSprintTaskHistories?: IOrganizationSprintTaskHistory[];
	toSprintTaskHistories?: IOrganizationSprintTaskHistory[];
}

export interface IOrganizationSprint extends IOrganizationSprintBase {
	name: string;
	length: number;
}

export interface IOrganizationSprintCreateInput extends IOrganizationSprintBase, IMemberEntityBased {}

export enum SprintStartDayEnum {
	SUNDAY = 1,
	MONDAY = 2,
	TUESDAY = 3,
	WEDNESDAY = 4,
	THURSDAY = 5,
	FRIDAY = 6,
	SATURDAY = 7
}

export enum OrganizationSprintStatusEnum {
	ACTIVE = 'active',
	COMPLETED = 'completed',
	DRAFT = 'draft',
	UPCOMING = 'upcoming'
}

export interface IOrganizationSprintUpdateInput extends IOrganizationSprintCreateInput {}

/**
 * Where the unfinished tasks of a sprint go when it is completed, as in Hubstaff Tasks:
 * - `next`: the organization's next sprint, created from this one's length when there is none;
 * - `backlog`: out of any sprint;
 * - a sprint id: that sprint of the organization.
 */
export type OrganizationSprintRollOverTarget = 'next' | 'backlog' | ID;

export interface IOrganizationSprintCompleteInput extends IBasePerTenantAndOrganizationEntityModel {
	moveTo?: OrganizationSprintRollOverTarget;
	/**
	 * [GARD] The sprint that starts as this one ends, with `moveTo: 'next'`: created with these values for the
	 * organization (no project), and the unfinished tasks of every project go to it. Refused while the organization
	 * has another sprint not completed.
	 */
	next?: IOrganizationSprintNextInput;
}

/** [GARD] The new sprint a completion starts. */
export interface IOrganizationSprintNextInput {
	name: string;
	startDate: Date | string;
	endDate: Date | string;
	goal?: string | null;
	/** The hours each person is planned to work in the new sprint, by employee id. */
	plannedHours?: IOrganizationSprintPlannedHours | null;
}

/** [GARD] A sprint's tasks and hours, as the sprint board's head shows them. */
export interface IOrganizationSprintSummary {
	/** Every task in the sprint. */
	taskCount: number;
	/** The finished ones (done, completed or cancelled): they stay in the sprint when it is completed. */
	finishedCount: number;
	/** The unfinished ones: they go on to the next sprint. */
	unfinishedCount: number;
	/** The tasks' estimates, in seconds. */
	estimateSeconds: number;
	/** The time logged on the sprint's tasks within its dates, in seconds. */
	workedSeconds: number;
	/** [GARD] The same time per person: employee id → seconds. */
	workedSecondsByEmployee?: Record<string, number>;
}

export interface IOrganizationSprintCompleteResult {
	/** The completed sprint. */
	sprint: IOrganizationSprint;
	/** The sprint the unfinished tasks went to, or `null` for the backlog. */
	toSprint: IOrganizationSprint | null;
	/** Whether `toSprint` was created for this. */
	createdNextSprint: boolean;
	/** The unfinished tasks that were moved. */
	movedTaskIds: ID[];
}

export interface IOrganizationSprintEmployee
	extends IBasePerTenantAndOrganizationEntityModel,
		IEmployeeEntityInput,
		IRelationalRole,
		IManagerAssignable {
	organizationSprint: IOrganizationSprint;
	organizationSprintId: ID;
}

export interface IOrganizationSprintTask extends IBasePerTenantAndOrganizationEntityModel {
	organizationSprint: IOrganizationSprint;
	organizationSprintId: ID;
	task?: ITask;
	taskId: ID;
	totalWorkedHours?: number;
}

export interface IOrganizationSprintTaskHistory extends IBasePerTenantAndOrganizationEntityModel {
	reason?: string;
	task?: ITask;
	taskId?: ID;
	fromSprint?: IOrganizationSprint;
	fromSprintId?: ID;
	toSprint?: IOrganizationSprint;
	toSprintId?: ID;
	movedBy?: IUser;
	movedById?: ID;
}

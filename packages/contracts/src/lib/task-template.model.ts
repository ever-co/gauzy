import { IBasePerTenantAndOrganizationEntityModel, ID } from './base-entity.model';
import { ITaskCreateInput } from './task.model';

/**
 * What a task template plans: a project, an employee's onboarding, or an employee's separation. One template
 * engine serves all three; the feature that owns a kind keeps its own facts beside the template.
 */
export enum TaskTemplateKindEnum {
	PROJECT = 'PROJECT',
	HR_ONBOARDING = 'HR_ONBOARDING',
	HR_SEPARATION = 'HR_SEPARATION'
}

/**
 * How a dependency ties its two tasks: the next one starts when the first finishes, starts with it, or finishes
 * with it.
 */
export enum TaskTemplateDependencyKindEnum {
	FINISH_TO_START = 'FS',
	START_TO_START = 'SS',
	FINISH_TO_FINISH = 'FF'
}

/**
 * A reusable plan of tasks with their offsets, durations, parents and dependencies.
 *
 * `isActive` is the base entity's flag: an inactive template keeps its tasks but cannot be instantiated.
 */
export interface ITaskTemplate extends IBasePerTenantAndOrganizationEntityModel {
	kind: TaskTemplateKindEnum;
	name: string;
	description?: string | null;
	/** Optimistic-concurrency version, 1 for a new template. */
	version?: number;
	tasks?: ITaskTemplateTask[];
	dependencies?: ITaskTemplateDependency[];
}

/**
 * One task of a template. Tasks name each other by `key`, unique within the template, so a template can be copied
 * and instantiated without ids.
 */
export interface ITaskTemplateTask extends IBasePerTenantAndOrganizationEntityModel {
	template?: ITaskTemplate;
	templateId: ID;
	key: string;
	/** The `key` of the parent task in the same template. */
	parentKey?: string | null;
	/** The key of a module the owning feature defines for the template. */
	moduleKey?: string | null;
	title: string;
	description?: string | null;
	issueTypeId?: ID | null;
	/** Working days from the anchor date to the start; a negative offset counts back from it. */
	offsetDays: number;
	/** Working days the task lasts; 0 for a milestone, which starts and ends on its start day. */
	durationDays: number;
	/** Estimated effort, in hours. */
	estimate?: number | null;
	weight?: number | null;
	isMilestone?: boolean;
	/** The role whose holder the owning feature assigns the task to. */
	assigneeRoleId?: ID | null;
	sortOrder: number;
}

/**
 * A dependency between two tasks of a template, by their keys: `toKey` waits on `fromKey`.
 */
export interface ITaskTemplateDependency extends IBasePerTenantAndOrganizationEntityModel {
	template?: ITaskTemplate;
	templateId: ID;
	fromKey: string;
	toKey: string;
	kind: TaskTemplateDependencyKindEnum;
	/** Working days between the two tasks the kind ties; negative for an overlap. */
	lagDays: number;
}

/**
 * The working days an instantiation dates tasks on. The feature that instantiates a template passes the calendar of
 * the people who will do the work; without one, Saturday, Sunday and the organization's official holidays are off.
 */
export interface ITaskTemplateWorkingCalendar {
	/** The days from `from` to `to`, both included and written `YYYY-MM-DD`, that are not working days. */
	nonWorkingDays(from: string, to: string): Promise<ReadonlyArray<string>>;
}

export interface ITaskTemplateInstantiateOptions {
	/** Dates the plan and creates nothing. */
	preview?: boolean;
	/** The working days to date on; Saturday, Sunday and the organization's official holidays are off without one. */
	calendar?: ITaskTemplateWorkingCalendar;
	/** Which template tasks become tasks; every one by default. A task left out is still dated. */
	createTask?: (task: ITaskTemplateTask) => boolean;
	/**
	 * More fields for the task created from a template task, its members for example. The fields the template sets
	 * (title, dates, parent, project, organization, tenant) win over these.
	 */
	taskInput?: (task: ITaskTemplateTask) => Partial<ITaskCreateInput>;
	/** Only a template of this kind is read; a template of another kind is answered as not found. */
	kind?: TaskTemplateKindEnum;
	/** The zone the anchor and the task dates are read in; UTC by default. */
	timeZone?: string;
}

/** A template task as an instantiation dated it and, unless it was a preview, created it. */
export interface ITaskTemplateInstantiatedTask {
	key: string;
	title: string;
	/** Its first working day, `YYYY-MM-DD`. */
	startDay: string;
	/** Its last working day, `YYYY-MM-DD`. */
	dueDay: string;
	/** The key of its parent among the tasks created: its nearest ancestor that becomes a task. */
	parentKey: string | null;
	/** Whether a task is created for it. */
	createsTask: boolean;
	/** The created task; `null` in a preview and for a task left out. */
	taskId: ID | null;
	parentTaskId: ID | null;
}

/** A template dependency as an instantiation linked it: a blocking link from its predecessor to its successor. */
export interface ITaskTemplateInstantiatedLink {
	fromKey: string;
	toKey: string;
	kind: TaskTemplateDependencyKindEnum;
	lagDays: number;
	/** Whether both of its tasks are created, so the link is. */
	createsLink: boolean;
	predecessorTaskId: ID | null;
	successorTaskId: ID | null;
	/** The created link; `null` in a preview and when either task is left out. */
	taskLinkedIssueId: ID | null;
}

export interface ITaskTemplateInstantiation {
	templateId: ID;
	projectId: ID;
	/** The day the offsets count from, `YYYY-MM-DD`. */
	anchorDay: string;
	preview: boolean;
	/** Parents before their children. */
	tasks: ITaskTemplateInstantiatedTask[];
	links: ITaskTemplateInstantiatedLink[];
}

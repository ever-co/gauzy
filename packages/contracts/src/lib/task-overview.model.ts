import { ID, IBasePerTenantAndOrganizationEntityModel } from './base-entity.model';

/** One link from a task to a document (a file in OpenCloud, a sheet, a PDF): its name and address. */
export interface ITaskDocumentLink extends IBasePerTenantAndOrganizationEntityModel {
	taskId: ID;
	name: string;
	url: string;
	/** The order among the task's links, from 0; the overview shows the first. */
	position: number;
}

export interface ITaskDocumentLinkCreateInput extends IBasePerTenantAndOrganizationEntityModel {
	taskId: ID;
	name?: string;
	url: string;
}

/** What the task overview reads: an organization's tasks, optionally one project's. */
export interface ITaskOverviewQuery extends IBasePerTenantAndOrganizationEntityModel {
	projectId?: ID;
	/** The start of "this week" in the reader's zone (ISO); Monday 00:00 server time when left out. */
	weekStart?: string;
	/** Finished tasks too; by default only open ones. */
	includeDone?: boolean;
}

/** A person as the overview names them. */
export interface ITaskOverviewPerson {
	id: ID;
	name: string;
}

/** One task of the overview, with everything its row shows. */
export interface ITaskOverviewRow {
	id: ID;
	/** The task's key, e.g. `STR-41`, else `#41`. */
	key: string;
	title: string;
	status?: string;
	isDone: boolean;
	dueDate?: Date | null;
	isOverdue: boolean;
	project?: ITaskOverviewPerson | null;
	assignees: ITaskOverviewPerson[];
	/** The managers of the task's project. */
	managers: ITaskOverviewPerson[];
	/** Seconds: the task's own estimate, or, when it has none, the guess from finished tasks like it. */
	estimate: number;
	/** Set when `estimate` is a guess: how many finished tasks it is the median of. */
	estimateGuessedFrom?: number;
	/** Seconds logged on the task, ever. */
	worked: number;
	/** Seconds logged on the task since `weekStart`. */
	workedThisWeek: number;
	document?: { name: string; url: string } | null;
	/** The task's sprint, if it is in one. */
	sprint?: ITaskOverviewSprint | null;
}

export interface ITaskOverviewSprint {
	id: ID;
	name: string;
	startDate?: Date | string | null;
	endDate?: Date | string | null;
	/** [GARD] Always null: a sprint belongs to the organization, not to a project (upstream: the sprint's project). */
	projectName?: string | null;
}

export interface ITaskOverview {
	rows: ITaskOverviewRow[];
	weekStart: string;
	/** True when there were more tasks than the overview reads at once. */
	truncated: boolean;
}

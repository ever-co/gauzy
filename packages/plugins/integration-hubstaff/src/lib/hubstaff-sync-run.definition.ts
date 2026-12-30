import { HttpException } from '@nestjs/common';
import {
	HubstaffErrorCode,
	HubstaffRunOutcome,
	ID,
	IHubstaffRunIssue,
	IHubstaffTimeSlotActivity
} from '@gauzy/contracts';
import { IOperationDefinition, IOperationStepContext, IStepRetryPolicy } from '@gauzy/core';
import { HubstaffSessionIssue } from './hubstaff-time-import';

/** The operation type of a Hubstaff sync run. */
export const HUBSTAFF_SYNC_OPERATION = 'HUBSTAFF_SYNC';

/** The aggregate a run is held on: its connection, so one connection has one live run at a time. */
export const HUBSTAFF_SYNC_AGGREGATE = 'HubstaffConnection';

/**
 * How long the process driving a run holds it: one step may wait for Hubstaff for as long as the run's two-hour wait
 * budget (`HUBSTAFF_SYNC_WAIT_BUDGET_MS`), and import what it reads besides.
 */
export const HUBSTAFF_SYNC_LEASE_MS = 3 * 60 * 60 * 1000;

/** How long a run may take, from its start. */
export const HUBSTAFF_SYNC_DEADLINE_MS = 24 * 60 * 60 * 1000;

/**
 * A step that failed is tried three times in all, thirty seconds then a minute apart: every write it repeats checks
 * the record's map first, so a step run again imports nothing twice.
 */
export const HUBSTAFF_SYNC_STEP_RETRY: IStepRetryPolicy = { maxAttempts: 3, baseMs: 30_000, strategy: 'exponential' };

/** How many records a run lists among its issues; the others are counted. */
export const HUBSTAFF_RUN_ISSUE_LIMIT = 200;

/** The steps of a run, in the order they run. */
export enum HubstaffSyncStep {
	PROJECTS = 'projects',
	CLIENTS = 'clients',
	TASKS = 'tasks',
	TIME = 'time',
	ACTIVITIES = 'activities',
	SCREENSHOTS = 'screenshots',
	FINISH = 'finish'
}

/** What a run was asked, as its operation records it. */
export interface IHubstaffSyncRunInput {
	integrationId: ID;
	/** The tenant and the organization the run imports into, the only scope its steps run in. */
	tenantId: ID;
	organizationId: ID;
	hubstaffOrganizationId: string;
	/** The first and the last day of the time imported, `YYYY-MM-DD`. */
	start: string;
	end: string;
	/**
	 * A full run reads the tasks of every project; a run of changes those of projects new in Hubstaff and of projects
	 * worked on in its days. Runs started before runs of changes existed have none, and are full.
	 */
	full?: boolean;
	/** When the run was started, ISO: the end of the time a run that read up to that day has read. */
	startedAt?: string;
	/** A run of changes: since when a project counts as new, ISO (see `newProjectsSince`). */
	newProjectsSince?: string;
	/**
	 * `false` for a run of a connection of no organization, which keeps no progress: its runs import into whichever
	 * organization starts them, and its progress would name none. Absent for every other run.
	 */
	recordsProgress?: false;
}

/** A synced project, as the steps after the projects step read it. */
export interface IHubstaffRunProject {
	sourceId: string;
	gauzyId: ID;
}

/** What a connection imports, by the switches of its entity settings. */
export interface IHubstaffSyncedEntities {
	projects: boolean;
	tasks: boolean;
	/** Tracked time, and the application and URL activities of its range. */
	activities: boolean;
	screenshots: boolean;
	clients: boolean;
}

/** What the steps of a run share, persisted with each step's outcome and at each checkpoint. */
export interface IHubstaffSyncRunVariables {
	/** Records imported, per kind. */
	counts?: Record<string, number>;
	/** The first records left, and why. */
	issues?: IHubstaffRunIssue[];
	/** How many more were left than `issues` lists. */
	issuesNotListed?: number;
	/** Set by the step that ended the run early: the steps after it import nothing. */
	outcome?: HubstaffRunOutcome;
	/** What the run has waited for Hubstaff so far, in milliseconds. */
	waitedMs?: number;
	/** What the connection imports, read by the projects step. */
	entities?: IHubstaffSyncedEntities;
	/** The synced projects, written by the projects step. */
	projects?: IHubstaffRunProject[];
	/** The time step's cursor: the windows done, and the slots of the sessions still going at the last one's end. */
	timeWindowsDone?: number;
	carriedSlots?: IHubstaffTimeSlotActivity[];
	/** A run of changes: the projects (Hubstaff ids) first imported by this run, written by the projects step. */
	newProjects?: string[];
	/** A run of changes: the projects (Hubstaff ids) whose tasks this run imported. */
	taskProjects?: string[];
	/** The run's end facts are on the outbox: an attempt tried again after them appends none again. */
	endTold?: boolean;
	/** The id of the run's end, kept before its facts are written, which name it: an attempt tried again finds them. */
	endId?: string;
	/**
	 * Whether the run's end tells the connection's expiry, decided with its id: an attempt tried again tells the same
	 * facts, whatever the connection's authorization became since.
	 */
	endTellsExpiry?: boolean;
	/**
	 * The run's failure was its end, kept before it was told: a cancel asked after it is too late, and the run ends
	 * failed, as its fact tells.
	 */
	failureTold?: boolean;
	/**
	 * Set once the run left time to import again (`HubstaffSessionIssue.SLOTS_NOT_SAVED`): a full run then counts as
	 * full from its first day only, so the next full run reads its days again.
	 */
	leftForLater?: boolean;
}

/** The work of a step. */
export type HubstaffSyncStepWork = (input: IHubstaffSyncRunInput, context: IOperationStepContext) => Promise<unknown>;

/**
 * The definition a `HUBSTAFF_SYNC` operation runs: one step per kind of record, in the order the records depend on one
 * another, then the step that records the run's end. Each step's work reads the run's shared variables and adds to
 * them; the finish step's output is the run's result.
 *
 * No step declares an undo: what a run imported stays, as it does when a person imports it from the page.
 *
 * @param work The work of each step.
 * @returns The definition.
 */
export function hubstaffSyncRunDefinition(work: Record<HubstaffSyncStep, HubstaffSyncStepWork>): IOperationDefinition {
	return {
		defaultDeadlineMs: HUBSTAFF_SYNC_DEADLINE_MS,
		steps: Object.values(HubstaffSyncStep).map((name, index) => ({
			name,
			order: index + 1,
			retry: HUBSTAFF_SYNC_STEP_RETRY,
			invoke: async (input: IHubstaffSyncRunInput, context: IOperationStepContext) => ({
				output: ((await work[name](input, context)) ?? {}) as Record<string, unknown>
			})
		}))
	};
}

/** Adds records imported of one kind to a run's counts. */
export function addCount(variables: IHubstaffSyncRunVariables, entity: string, count: number): void {
	if (!count) {
		return;
	}
	variables.counts = { ...(variables.counts ?? {}), [entity]: (variables.counts?.[entity] ?? 0) + count };
}

/** Adds a record left to a run's issues: listed while fewer than the limit are, counted after. */
export function addIssue(variables: IHubstaffSyncRunVariables, issue: IHubstaffRunIssue): void {
	// Time left to import again, listed or only counted, keeps the run's days for the next full run
	if (issue.reason === HubstaffSessionIssue.SLOTS_NOT_SAVED) {
		variables.leftForLater = true;
	}
	const issues = variables.issues ?? [];
	const same = (listed: IHubstaffRunIssue) =>
		listed.entity === issue.entity && listed.sourceId === issue.sourceId && listed.reason === issue.reason;
	// An attempt tried again meets the records the failed one left: each is listed once
	if (issues.some(same)) {
		return;
	}
	if (issues.length < HUBSTAFF_RUN_ISSUE_LIMIT) {
		variables.issues = [...issues, issue];
		return;
	}
	variables.issuesNotListed = (variables.issuesNotListed ?? 0) + 1;
}

/**
 * How a refusal of Hubstaff ends a run: an expired authorization or a request limit that did not free in time ends it
 * with that outcome, and keeps what it imported. Anything else is not a refusal (`undefined`): the step fails, and is
 * tried again.
 */
export function outcomeOfRefusal(error: unknown): HubstaffRunOutcome | undefined {
	const code = error instanceof HttpException ? (error.getResponse() as { code?: unknown })?.code : undefined;
	switch (code) {
		case HubstaffErrorCode.AUTHORIZATION_EXPIRED:
			return HubstaffRunOutcome.AUTHORIZATION_EXPIRED;
		case HubstaffErrorCode.RATE_LIMITED:
			return HubstaffRunOutcome.RATE_LIMITED;
		default:
			return undefined;
	}
}

/** The number of records an import answered, whatever its nesting (pages, projects). */
export function countOf(imported: unknown): number {
	return Array.isArray(imported) ? imported.flat(Infinity).filter(Boolean).length : 0;
}

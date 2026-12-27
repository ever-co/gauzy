import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { I18nContext } from 'nestjs-i18n';
import { EntityManager } from 'typeorm';
import { FeatureEnum, ID, IManualTimeInput, IOrganization, TimeLogSourceEnum } from '@gauzy/contracts';
import { OrganizationProject, OrganizationTeam, OrganizationTeamEmployee, Task } from '../../core/entities/internal';
import { activeGroupWhere, activeMembershipWhere } from '../../employee/managed-employee.service';
import type { FeatureService, IFeatureToggleScope } from '../../feature/feature.service';

/** The code of the refusal of a time entry that misses what its organization requires. */
export const TRACKING_FIELD_REQUIRED = 'TRACKING_FIELD_REQUIRED';

/** The code of the refusal of a typed time entry whose task belongs to another project. */
export const TASK_PROJECT_MISMATCH = 'TASK_PROJECT_MISMATCH';

/** The code of a timer start from the web app refused while the organization turned the web app's timer off. */
export const WEB_TIMER_DISABLED = 'WEB_TIMER_DISABLED';

/** The translation of the refusal's message, with the two project names as `taskProject` and `entryProject`. */
export const TASK_PROJECT_MISMATCH_MESSAGE_KEY = 'TIME_TRACKING.TASK_PROJECT_MISMATCH';

/**
 * The organization switches the server holds every time entry to. All are off by default. The other `require*`
 * switches (task, client, description, reason) stay with the clients that check them. `timeFollowsTaskProject`
 * counts only while the time tracking controls feature is on: a caller passes it only then.
 */
export type ITrackingRequirements = Pick<
	IOrganization,
	'requireTeam' | 'requireProject' | 'timeFollowsTaskProject' | 'allowWebTimer'
>;

/** The project a tracked time entry is filed under, when time follows the task's project. */
export interface ITaskProjectFiling {
	/** The project the entry is filed under. */
	projectId: ID | null | undefined;
	/** The project the entry was sent with, when it is filed under its task's project instead. */
	refiledFromProjectId?: ID;
}

/** What a time entry is filed under. */
export interface ITrackedContext {
	organizationTeamId?: ID | null;
	projectId?: ID | null;
	taskId?: ID | null;
}

/** A manual time entry, and whether a tracker uploaded it (see `CreateManualTimeLogDTO.uploadedByTracker`). */
export type IManualTimeEntry = IManualTimeInput & { uploadedByTracker?: boolean };

/** The employee a time entry is recorded for. */
export interface ITrackedEmployee {
	employeeId: ID;
	organizationId: ID;
	tenantId: ID;
}

interface IRequiredField {
	field: keyof ITrackedContext;
	label: string;
	requirement: keyof ITrackingRequirements;
}

/** Each field a switch requires, in the order a refusal lists them. */
const REQUIRED_FIELDS: ReadonlyArray<IRequiredField> = [
	{ field: 'organizationTeamId', label: 'a team', requirement: 'requireTeam' },
	{ field: 'projectId', label: 'a project', requirement: 'requireProject' }
];

/**
 * The team a time entry is filed under: the one it names or, when the organization requires a team and the entry
 * names none, the employee's only active team of the organization. An employee in several teams or in none gets no
 * team, and `assertRequiredContext` refuses the entry.
 *
 * @param manager Reads the employee's memberships.
 * @param employee The employee the entry is for.
 * @param context The entry as sent.
 * @param requirements The organization's switches.
 * @returns The team, or what the entry named when nothing is filled.
 */
export async function teamIdForEntry(
	manager: EntityManager,
	employee: ITrackedEmployee,
	context: ITrackedContext,
	requirements: ITrackingRequirements | undefined
): Promise<ID | null | undefined> {
	const namedTeamId = context.organizationTeamId;
	if (namedTeamId) {
		return namedTeamId;
	}
	const requiresTeam = requirements?.requireTeam === true;
	if (!requiresTeam) {
		return namedTeamId;
	}
	return await soleActiveTeamIdOf(manager, employee);
}

/**
 * The project a time entry is filed under: the one it names or, when it names none, its task's project if the
 * organization requires a project or the client always files under it (`takesTaskProject`). When a project is
 * required and the task gives none, the default project of the entry's team.
 *
 * @param manager Reads the task and the team.
 * @param employee The employee the entry is for; the task and the team are read in their organization.
 * @param context The entry, with its team already filled.
 * @param requirements The organization's switches.
 * @param takesTaskProject Whether the entry takes its task's project even when no switch asks for a project.
 * @returns The project, or what the entry named when nothing is filled.
 */
export async function projectIdForEntry(
	manager: EntityManager,
	employee: ITrackedEmployee,
	context: ITrackedContext,
	requirements: ITrackingRequirements | undefined,
	takesTaskProject: boolean
): Promise<ID | null | undefined> {
	const { projectId, taskId, organizationTeamId } = context;
	if (projectId) {
		return projectId;
	}
	const requiresProject = requirements?.requireProject === true;
	const fillsFromTask = takesTaskProject || requiresProject;
	if (!fillsFromTask) {
		return projectId;
	}
	const taskProjectId = await projectIdOfTask(manager, employee, taskId);
	if (taskProjectId) {
		return taskProjectId;
	}
	if (!requiresProject) {
		return null;
	}
	return await defaultProjectIdOfTeam(manager, employee, organizationTeamId);
}

/**
 * Refuses a time entry that misses a field its organization requires, naming every missing field. An organization
 * with both switches off accepts any entry.
 *
 * @param requirements The organization's switches.
 * @param context The entry, with the team and project already filled where they could be.
 * @throws BadRequestException with the code TRACKING_FIELD_REQUIRED and the missing request fields.
 */
export function assertRequiredContext(requirements: ITrackingRequirements | undefined, context: ITrackedContext): void {
	const missing = REQUIRED_FIELDS.filter((rule) => isRequiredAndMissing(rule, requirements, context));
	if (missing.length === 0) {
		return;
	}
	const labels = missing.map((rule) => rule.label);
	const fields = missing.map((rule) => rule.field);
	const required = labels.join(' and ');
	const pronoun = pronounFor(labels);
	const message = `Your organization requires ${required} on every time entry. Add ${pronoun} and try again.`;
	throw new BadRequestException({ message, code: TRACKING_FIELD_REQUIRED, fields });
}

/**
 * The project a tracked time entry (a timer start or restart, a tracker or offline upload) is filed under while the
 * organization files time under the task's project: its task's project, when the task has one. An entry sent with
 * another project says which one it was sent with. An entry without a task, or whose task has no project, keeps the
 * project it was sent with, and so does every entry while the switch is off.
 *
 * @param manager Reads the task.
 * @param employee The employee the entry is for; the task is read in their organization.
 * @param context The entry as sent.
 * @param requirements The organization's switches.
 */
export async function projectIdFollowingTask(
	manager: EntityManager,
	employee: ITrackedEmployee,
	context: ITrackedContext,
	requirements: ITrackingRequirements | undefined
): Promise<ITaskProjectFiling> {
	const { projectId, taskId } = context;
	if (requirements?.timeFollowsTaskProject !== true || !taskId) {
		return { projectId };
	}
	const taskProjectId = await projectIdOfTask(manager, employee, taskId);
	if (!taskProjectId) {
		return { projectId };
	}
	// The task's project sent in another case is the same project: filed under its stored id, as nothing moved
	if (isSameId(taskProjectId, projectId)) {
		return { projectId: taskProjectId };
	}
	return projectId ? { projectId: taskProjectId, refiledFromProjectId: projectId } : { projectId: taskProjectId };
}

/**
 * Refuses a typed time entry (one a person entered, not one a tracker uploaded) whose task belongs to another project
 * than the entry's, while the organization files time under the task's project. An entry without a task or without a
 * project is accepted, and so is one whose task has no project. An edit that leaves the entry with exactly the task
 * and the project it held is accepted too, even after the task moved to another project.
 *
 * @param manager Reads the task and the two projects.
 * @param employee The employee the entry is for; the task and the projects are read in their organization.
 * @param context The entry as it would be saved.
 * @param requirements The organization's switches.
 * @param stored The entry as stored, for an edit; nothing for a new entry.
 * @throws BadRequestException with the code TASK_PROJECT_MISMATCH, both project ids and a message naming both
 * projects, in the request's language.
 */
export async function assertTaskInProject(
	manager: EntityManager,
	employee: ITrackedEmployee,
	context: ITrackedContext,
	requirements: ITrackingRequirements | undefined,
	stored?: ITrackedContext | null
): Promise<void> {
	const { projectId, taskId } = context;
	if (requirements?.timeFollowsTaskProject !== true || !taskId || !projectId) {
		return;
	}
	const keepsStoredPair = !!stored && isSameId(stored.taskId, taskId) && isSameId(stored.projectId, projectId);
	if (keepsStoredPair) {
		return;
	}
	const taskProjectId = await projectIdOfTask(manager, employee, taskId);
	if (!taskProjectId || isSameId(taskProjectId, projectId)) {
		return;
	}
	return await refuseTaskProjectMismatch(manager, employee, { taskProjectId, projectId });
}

/**
 * Refuses a typed time entry filed under another project than its task's, naming both.
 *
 * @param manager Reads the names of the two projects.
 * @param employee The employee the entry is for; the projects are read in their organization.
 * @param mismatch The task's project and the entry's.
 * @throws BadRequestException with the code TASK_PROJECT_MISMATCH, always.
 */
export async function refuseTaskProjectMismatch(
	manager: EntityManager,
	employee: ITrackedEmployee,
	{ taskProjectId, projectId }: { taskProjectId: ID; projectId: ID }
): Promise<never> {
	const names = {
		taskProject: await projectNameOf(manager, employee, taskProjectId),
		entryProject: await projectNameOf(manager, employee, projectId)
	};
	throw new BadRequestException({
		message: taskProjectMismatchMessage(names),
		code: TASK_PROJECT_MISMATCH,
		taskProjectId,
		projectId
	});
}

/** Tells whether a feature is on for a scope, as `FeatureService` does. */
export type IFeatureToggles = Pick<FeatureService, 'isFeatureEnabledIn'>;

/**
 * The organization's switches as an entry meets them: "time follows the task's project" and "timer in the web app"
 * count only while the time tracking controls are on, whatever their stored values. The feature is read only when one
 * of them departs from its default; with nothing to ask, neither applies (time stays under the project sent, and the
 * web app's timer runs). It is read for the organization the switches are of, not the request's: a person who writes
 * another organization's time works in their own.
 *
 * @param requirements The organization's switches.
 * @param features Tells whether the time tracking controls are on.
 * @param scope That organization and its tenant.
 */
export async function requirementsUnderControls<T extends ITrackingRequirements>(
	requirements: T | undefined,
	features: IFeatureToggles | undefined,
	scope: IFeatureToggleScope
): Promise<T | undefined> {
	const departsFromDefaults = requirements?.timeFollowsTaskProject === true || requirements?.allowWebTimer === false;
	if (!departsFromDefaults) {
		return requirements;
	}
	const controlsOn = await features?.isFeatureEnabledIn(FeatureEnum.FEATURE_TIME_TRACKING_CONTROLS, scope);
	return controlsOn === true ? requirements : { ...requirements, timeFollowsTaskProject: false, allowWebTimer: true };
}

/**
 * Refuses a timer start from the web app (a start sent without a source is one: its run is recorded as the web app's)
 * while the organization turned the web app's timer off. Starts from any other app, and every stop and discard, are
 * not affected: a timer running when the switch was turned off keeps running, and stops from any app.
 *
 * @param requirements The organization's switches, under the time tracking controls (`requirementsUnderControls`).
 * @param source The app the start is sent from.
 * @throws ForbiddenException with the code WEB_TIMER_DISABLED.
 */
export function assertWebTimerAllowed(
	requirements: Pick<IOrganization, 'allowWebTimer'> | undefined,
	source: TimeLogSourceEnum | undefined
): void {
	const fromWebApp = (source || TimeLogSourceEnum.WEB_TIMER) === TimeLogSourceEnum.WEB_TIMER;
	if (fromWebApp && requirements?.allowWebTimer === false) {
		throw new ForbiddenException({
			code: WEB_TIMER_DISABLED,
			message: "The web app's timer is turned off in this organization: start the timer from another app."
		});
	}
}

/**
 * Whether two ids name one record: a UUID is read in any case, and the database gives it back in lowercase.
 *
 * @param a An id, as sent or stored.
 * @param b Another.
 */
function isSameId(a: ID | null | undefined, b: ID | null | undefined): boolean {
	return !!a && !!b && String(a).toLowerCase() === String(b).toLowerCase();
}

/**
 * The employee's only active team of the organization, or null when they are in several or in none. A membership
 * or a team that is inactive, archived or deleted does not count.
 */
async function soleActiveTeamIdOf(manager: EntityManager, employee: ITrackedEmployee): Promise<ID | null> {
	const { employeeId, organizationId, tenantId } = employee;
	const memberships = await manager.find(OrganizationTeamEmployee, {
		select: { id: true, organizationTeamId: true },
		where: {
			employeeId,
			organizationId,
			tenantId,
			...activeMembershipWhere(),
			organizationTeam: { ...activeGroupWhere(), organizationId, tenantId }
		}
	});
	const teamIds = new Set(memberships.map((membership) => membership.organizationTeamId));
	if (teamIds.size !== 1) {
		return null;
	}
	const [teamId] = teamIds;
	return teamId;
}

/** The project of the entry's task, or null without a task or for a task without a project. */
export async function projectIdOfTask(
	manager: EntityManager,
	employee: ITrackedEmployee,
	taskId: ID | null | undefined
): Promise<ID | null> {
	if (!taskId) {
		return null;
	}
	const { organizationId, tenantId } = employee;
	const task = await manager.findOne(Task, {
		where: { id: taskId, tenantId, organizationId },
		select: { id: true, projectId: true }
	});
	return task?.projectId ?? null;
}

/** The default project of the entry's team, or null without a team or for a team without one. */
async function defaultProjectIdOfTeam(
	manager: EntityManager,
	employee: ITrackedEmployee,
	organizationTeamId: ID | null | undefined
): Promise<ID | null> {
	if (!organizationTeamId) {
		return null;
	}
	const { organizationId, tenantId } = employee;
	const team = await manager.findOne(OrganizationTeam, {
		where: { id: organizationTeamId, tenantId, organizationId },
		select: { id: true, defaultProjectId: true }
	});
	return team?.defaultProjectId ?? null;
}

/** A project's name, read in the employee's organization; its id when it cannot be read there. */
async function projectNameOf(manager: EntityManager, employee: ITrackedEmployee, projectId: ID): Promise<string> {
	const { organizationId, tenantId } = employee;
	const project = await manager.findOne(OrganizationProject, {
		where: { id: projectId, tenantId, organizationId },
		select: { id: true, name: true }
	});
	return project?.name || projectId;
}

/** The mismatch refusal's message, in the request's language when one is set and translated; in English otherwise. */
function taskProjectMismatchMessage(names: { taskProject: string; entryProject: string }): string {
	const translated = I18nContext.current()?.t(TASK_PROJECT_MISMATCH_MESSAGE_KEY, { args: names });
	if (typeof translated === 'string' && translated && translated !== TASK_PROJECT_MISMATCH_MESSAGE_KEY) {
		return translated;
	}
	const { taskProject, entryProject } = names;
	return (
		`This task belongs to the project "${taskProject}", not "${entryProject}". ` +
		`Choose the task's project or another task, and try again.`
	);
}

/** Whether the organization requires the field and the entry leaves it empty. */
function isRequiredAndMissing(
	rule: IRequiredField,
	requirements: ITrackingRequirements | undefined,
	context: ITrackedContext
): boolean {
	const isRequired = requirements?.[rule.requirement] === true;
	if (!isRequired) {
		return false;
	}
	const value = context[rule.field];
	return !value;
}

/** The word that refers back to the listed labels. */
function pronounFor(labels: ReadonlyArray<string>): string {
	if (labels.length === 1) {
		return 'it';
	}
	return 'them';
}

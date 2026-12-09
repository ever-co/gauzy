import { HttpStatus } from '@nestjs/common';
import { ITaskTemplateDependency, ITaskTemplateTask } from '@gauzy/contracts';
import { ApiErrorCode, ApiException } from '../core/errors';

/** A template task as instantiation creates it. */
export interface IPlannedTemplateTask {
	readonly task: ITaskTemplateTask;
	/** Whether a task is created for it; a task left out is still dated. */
	readonly createsTask: boolean;
	/** The key of its nearest ancestor that becomes a task, its parent among the tasks created. */
	readonly parentKey: string | null;
}

/** A template dependency as instantiation links it. */
export interface IPlannedTemplateLink {
	readonly dependency: ITaskTemplateDependency;
	/** Whether both of its tasks are created, so the link is. */
	readonly createsLink: boolean;
}

export interface ITemplatePlan {
	/** Parents before their children, then in the template's order. */
	readonly tasks: IPlannedTemplateTask[];
	readonly links: IPlannedTemplateLink[];
}

/** Every template task becomes a task unless the caller says otherwise. */
const EVERY_TASK = (): boolean => true;

/**
 * The most working days a template task may lie from its anchor (either way) and the most it may last: ten years.
 * Dating walks every calendar day up to the furthest one in one go, so a larger value would hold the server for
 * seconds to minutes.
 */
export const TASK_TEMPLATE_MAX_WORKING_DAYS = 3650;

/**
 * The tasks and links an instantiation creates, in the order it creates them: a parent before its children, so the
 * child can name it.
 *
 * @throws ApiException `TASK_TEMPLATE_INVALID` (422) when two tasks share a key, a parent or a dependency names a key
 * the template does not hold, a dependency ties a task to itself, parents or dependencies form a cycle, or a task's
 * offset or duration lies beyond {@link TASK_TEMPLATE_MAX_WORKING_DAYS}.
 */
export function planTemplate(
	tasks: ReadonlyArray<ITaskTemplateTask>,
	dependencies: ReadonlyArray<ITaskTemplateDependency>,
	createTask: (task: ITaskTemplateTask) => boolean = EVERY_TASK
): ITemplatePlan {
	const live = tasks.filter(isLive).sort(byTemplateOrder);
	live.forEach(assertWithinWorkingDayCap);
	const byKey = tasksByKey(live);
	const ordered = parentsFirst(live, byKey);
	const created = new Set(ordered.filter((task) => createTask(task)).map((task) => task.key));
	const planned = ordered.map((task) => ({
		task,
		createsTask: created.has(task.key),
		parentKey: nearestCreatedAncestor(task, byKey, created)
	}));
	const liveDependencies = dependencies.filter(isLive);
	const links = liveDependencies.map((dependency) => planLink(dependency, byKey, created));
	assertNoDependencyCycle(liveDependencies);
	return { tasks: planned, links };
}

function isLive(row: { deletedAt?: Date | null }): boolean {
	return !row.deletedAt;
}

/** Refuses a task dated further from its anchor, or lasting longer, than {@link TASK_TEMPLATE_MAX_WORKING_DAYS}. */
function assertWithinWorkingDayCap(task: ITaskTemplateTask): void {
	const offsetDays = task.offsetDays ?? 0;
	if (Math.abs(offsetDays) > TASK_TEMPLATE_MAX_WORKING_DAYS) {
		throw invalidTemplate(
			`The task "${task.key}" starts ${offsetDays} working days from the anchor, beyond the ${TASK_TEMPLATE_MAX_WORKING_DAYS} a template allows`,
			{ key: task.key, offsetDays, max: TASK_TEMPLATE_MAX_WORKING_DAYS }
		);
	}
	const durationDays = task.durationDays ?? 1;
	if (durationDays > TASK_TEMPLATE_MAX_WORKING_DAYS) {
		throw invalidTemplate(
			`The task "${task.key}" lasts ${durationDays} working days, beyond the ${TASK_TEMPLATE_MAX_WORKING_DAYS} a template allows`,
			{ key: task.key, durationDays, max: TASK_TEMPLATE_MAX_WORKING_DAYS }
		);
	}
}

function byTemplateOrder(left: ITaskTemplateTask, right: ITaskTemplateTask): number {
	const bySortOrder = (left.sortOrder ?? 0) - (right.sortOrder ?? 0);
	if (bySortOrder !== 0) {
		return bySortOrder;
	}
	return left.key.localeCompare(right.key);
}

function tasksByKey(tasks: ReadonlyArray<ITaskTemplateTask>): Map<string, ITaskTemplateTask> {
	const byKey = new Map<string, ITaskTemplateTask>();
	for (const task of tasks) {
		if (byKey.has(task.key)) {
			throw invalidTemplate(`Two tasks of the template share the key "${task.key}"`, { key: task.key });
		}
		byKey.set(task.key, task);
	}
	for (const task of tasks) {
		assertKnownParent(task, byKey);
	}
	return byKey;
}

function assertKnownParent(task: ITaskTemplateTask, byKey: Map<string, ITaskTemplateTask>): void {
	const namesUnknownParent = Boolean(task.parentKey) && !byKey.has(task.parentKey);
	if (namesUnknownParent) {
		throw invalidTemplate(`The task "${task.key}" names a parent "${task.parentKey}" the template does not hold`, {
			key: task.key,
			parentKey: task.parentKey
		});
	}
}

/** The tasks with every parent before its children, keeping the template's order otherwise. */
function parentsFirst(
	tasks: ReadonlyArray<ITaskTemplateTask>,
	byKey: Map<string, ITaskTemplateTask>
): ITaskTemplateTask[] {
	const ordered: ITaskTemplateTask[] = [];
	const placed = new Set<string>();
	for (const task of tasks) {
		place(task, byKey, placed, ordered, new Set<string>());
	}
	return ordered;
}

function place(
	task: ITaskTemplateTask,
	byKey: Map<string, ITaskTemplateTask>,
	placed: Set<string>,
	ordered: ITaskTemplateTask[],
	ancestors: Set<string>
): void {
	if (placed.has(task.key)) {
		return;
	}
	if (ancestors.has(task.key)) {
		throw invalidTemplate(`The task "${task.key}" is its own ancestor`, { key: task.key });
	}
	ancestors.add(task.key);
	if (task.parentKey) {
		place(byKey.get(task.parentKey), byKey, placed, ordered, ancestors);
	}
	placed.add(task.key);
	ordered.push(task);
}

/**
 * A task whose parent is left out hangs under the nearest ancestor that is created, so the hierarchy of what is
 * created stays the template's.
 */
function nearestCreatedAncestor(
	task: ITaskTemplateTask,
	byKey: Map<string, ITaskTemplateTask>,
	created: Set<string>
): string | null {
	let parentKey = task.parentKey ?? null;
	while (parentKey && !created.has(parentKey)) {
		parentKey = byKey.get(parentKey).parentKey ?? null;
	}
	return parentKey;
}

function planLink(
	dependency: ITaskTemplateDependency,
	byKey: Map<string, ITaskTemplateTask>,
	created: Set<string>
): IPlannedTemplateLink {
	const namesUnknownTask = !byKey.has(dependency.fromKey) || !byKey.has(dependency.toKey);
	if (namesUnknownTask) {
		throw invalidTemplate(
			`The dependency from "${dependency.fromKey}" to "${dependency.toKey}" names a task the template does not hold`,
			{ fromKey: dependency.fromKey, toKey: dependency.toKey }
		);
	}
	if (dependency.fromKey === dependency.toKey) {
		throw invalidTemplate(`The task "${dependency.fromKey}" cannot depend on itself`, { key: dependency.fromKey });
	}
	const bothEndsCreated = created.has(dependency.fromKey) && created.has(dependency.toKey);
	return { dependency, createsLink: bothEndsCreated };
}

/**
 * Refuses dependencies that close a cycle: a task that waits, through its predecessors, on itself could never start,
 * and the blocking links written for it would stay in every project created from the template.
 */
function assertNoDependencyCycle(dependencies: ReadonlyArray<ITaskTemplateDependency>): void {
	const successors = successorsByKey(dependencies);
	const explored = new Set<string>();
	for (const key of successors.keys()) {
		const chain = cycleFrom(key, successors, explored, []);
		if (chain) {
			throw invalidTemplate(`The dependencies form a cycle: ${chain.join(' -> ')}`, { chain });
		}
	}
}

function successorsByKey(dependencies: ReadonlyArray<ITaskTemplateDependency>): Map<string, string[]> {
	const successors = new Map<string, string[]>();
	for (const dependency of dependencies) {
		const next = successors.get(dependency.fromKey) ?? [];
		next.push(dependency.toKey);
		successors.set(dependency.fromKey, next);
	}
	return successors;
}

/**
 * The chain from `key` back to a task already on `path`, or `null` when none is reachable from it. A task whose
 * successors were all walked is kept in `explored` and not walked again.
 */
function cycleFrom(
	key: string,
	successors: Map<string, string[]>,
	explored: Set<string>,
	path: string[]
): string[] | null {
	const repeatedAt = path.indexOf(key);
	if (repeatedAt >= 0) {
		return [...path.slice(repeatedAt), key];
	}
	if (explored.has(key)) {
		return null;
	}
	path.push(key);
	for (const next of successors.get(key) ?? []) {
		const chain = cycleFrom(next, successors, explored, path);
		if (chain) {
			return chain;
		}
	}
	path.pop();
	explored.add(key);
	return null;
}

function invalidTemplate(message: string, details: Record<string, unknown>): ApiException {
	return new ApiException(HttpStatus.UNPROCESSABLE_ENTITY, ApiErrorCode.TASK_TEMPLATE_INVALID, message, details);
}

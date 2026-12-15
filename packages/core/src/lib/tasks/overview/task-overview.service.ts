import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { In, Raw } from 'typeorm';
import { prepareSQLQuery as p } from '../../database/database.helper';
import {
	ID,
	ITaskDocumentLink,
	ITaskDocumentLinkCreateInput,
	ITaskOverview,
	ITaskOverviewQuery,
	ITaskOverviewRow
} from '@gauzy/contracts';
import { RequestContext } from '../../core/context';
import { OrganizationProjectService } from '../../organization-project/organization-project.service';
import { OrganizationProjectEmployee, Task, TimeLog } from '../../core/entities/internal';
import { TypeOrmTaskDocumentLinkRepository } from './repository/type-orm-task-document-link.repository';
import {
	estimateGuesser,
	IFinishedTaskSample,
	isOverdue,
	isOverviewTaskDone,
	mondayOf,
	overviewKeyOf,
	personName,
	sortOverview,
	sumWorked,
	uniquePeople
} from './task-overview.utils';

/** How many tasks the overview reads at once. */
export const TASK_OVERVIEW_LIMIT = 1000;

/** How many of the latest finished tasks the estimate guess learns from. */
export const ESTIMATE_HISTORY_LIMIT = 500;

/** How many ids go into one `IN (…)`. */
const CHUNK = 500;

function chunks<T>(items: T[], size = CHUNK): T[][] {
	const out: T[][] = [];
	for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
	return out;
}

/** Only web links: a `javascript:` or `data:` address would run in the reader's page. */
export function isSafeDocumentUrl(url: string): boolean {
	try {
		const parsed = new URL(url);
		return parsed.protocol === 'https:' || parsed.protocol === 'http:';
	} catch {
		return false;
	}
}

/**
 * The task overview (Tasks → Overview): the organization's tasks with who has them, their project's managers, the
 * estimate, the time logged ever and this week, the due date and the first document link, computed in one read.
 */
@Injectable()
export class TaskOverviewService {
	constructor(
		private readonly documentLinks: TypeOrmTaskDocumentLinkRepository,
		private readonly projects: OrganizationProjectService
	) {}

	private tenantId(input?: { tenantId?: ID }): ID {
		return RequestContext.currentTenantId() || input?.tenantId;
	}

	async overview(query: ITaskOverviewQuery): Promise<ITaskOverview> {
		const tenantId = this.tenantId(query);
		const { organizationId, projectId } = query;
		const manager = this.documentLinks.manager;
		const now = new Date();
		const weekStart = query.weekStart && !Number.isNaN(Date.parse(query.weekStart)) ? new Date(query.weekStart) : mondayOf(now);

		// Finished tasks are left out in the query, before the limit: read after it, they filled the limit with old
		// finished tasks (imported from Hubstaff) and pushed the tasks being worked on out of the overview.
		const openOnly = query.includeDone
			? {}
			: {
					status: Raw((alias) => p(`(${alias} IS NULL OR LOWER(${alias}) NOT IN ('done', 'completed', 'cancelled', 'deleted', 'archived'))`)),
					taskStatusId: Raw((alias) =>
						p(`(${alias} IS NULL OR ${alias} NOT IN (SELECT "id" FROM "task_status" WHERE "isDone" = :isDone))`),
						{ isDone: true }
					)
				};
		const found = await manager.getRepository(Task).find({
			where: { tenantId, organizationId, isArchived: false, ...(projectId ? { projectId } : {}), ...openOnly },
			relations: { project: true, members: { user: true }, taskStatus: true, organizationSprint: true },
			order: { dueDate: 'ASC', createdAt: 'ASC' },
			take: TASK_OVERVIEW_LIMIT + 1
		});
		const truncated = found.length > TASK_OVERVIEW_LIMIT;
		// Private projects the caller does not belong to stay out, as on every task list of the platform.
		const hidden = new Set(await this.projects.hiddenProjectIds());
		const tasks = found
			.slice(0, TASK_OVERVIEW_LIMIT)
			.filter((task) => !task.projectId || !hidden.has(task.projectId))
			.filter((task) => query.includeDone || !isOverviewTaskDone(task as any));
		if (!tasks.length) return { rows: [], weekStart: weekStart.toISOString(), truncated };

		const taskIds = tasks.map((task) => task.id);
		const projectIds = [...new Set(tasks.map((task) => task.projectId).filter(Boolean))];

		// The managers of each project.
		const managersByProject = new Map<ID, { id: ID; name: string }[]>();
		for (const ids of chunks(projectIds)) {
			const managers = await manager.getRepository(OrganizationProjectEmployee).find({
				where: { tenantId, organizationId, organizationProjectId: In(ids), isManager: true },
				relations: { employee: { user: true } }
			});
			for (const row of managers) {
				const list = managersByProject.get(row.organizationProjectId) ?? [];
				list.push({ id: row.employeeId, name: personName(row.employee?.user) });
				managersByProject.set(row.organizationProjectId, list);
			}
		}

		// The time logged on each task.
		const logs: TimeLog[] = [];
		for (const ids of chunks(taskIds)) {
			logs.push(
				...(await manager.getRepository(TimeLog).find({
					select: { id: true, taskId: true, startedAt: true, stoppedAt: true, isRunning: true },
					where: { tenantId, organizationId, taskId: In(ids) }
				}))
			);
		}
		const worked = sumWorked(logs, weekStart, now);

		// The first document link of each task.
		const documents = new Map<ID, { name: string; url: string }>();
		for (const ids of chunks(taskIds)) {
			const links = await this.documentLinks.find({
				where: { tenantId, organizationId, taskId: In(ids) },
				order: { position: 'ASC', createdAt: 'ASC' }
			});
			for (const link of links) {
				if (!documents.has(link.taskId)) documents.set(link.taskId, { name: link.name, url: link.url });
			}
		}

		// A task without an estimate gets a guess from finished tasks like it, unless none of them is without one.
		const guess = tasks.some((task) => !(Number(task.estimate) > 0))
			? estimateGuesser(await this.finishedSamples(tenantId, organizationId, hidden))
			: null;

		const rows: ITaskOverviewRow[] = tasks.map((task) => {
			const done = isOverviewTaskDone(task as any);
			const time = worked.get(task.id);
			const own = Number(task.estimate) || 0;
			const guessed = own > 0 || !guess ? null : guess(task);
			return {
				id: task.id,
				key: overviewKeyOf(task as any),
				title: task.title,
				status: task.taskStatus?.name || task.status,
				isDone: done,
				dueDate: task.dueDate ?? null,
				isOverdue: isOverdue(task.dueDate, done, now),
				project: task.project ? { id: task.project.id, name: task.project.name } : null,
				assignees: uniquePeople(
					(task.members || []).map((member) => ({ id: member.id, name: personName(member.user) }))
				),
				managers: uniquePeople(managersByProject.get(task.projectId) || []),
				estimate: guessed ? guessed.seconds : own,
				...(guessed ? { estimateGuessedFrom: guessed.from } : {}),
				worked: time?.worked ?? 0,
				workedThisWeek: time?.workedThisWeek ?? 0,
				document: documents.get(task.id) ?? null,
				sprint: task.organizationSprint
					? {
							id: task.organizationSprint.id,
							name: task.organizationSprint.name,
							startDate: task.organizationSprint.startDate ?? null,
							endDate: task.organizationSprint.endDate ?? null,
							// [GARD] A sprint is the organization's, with tasks of any project: it has no project to name.
							// The task's own project is in `project` above.
							projectName: null
					  }
					: null
			};
		});

		return { rows: sortOverview(rows), weekStart: weekStart.toISOString(), truncated };
	}

	/**
	 * The latest finished tasks of the organization the caller may see, each with the time it took: the time logged on
	 * it, else its estimate.
	 */
	private async finishedSamples(tenantId: ID, organizationId: ID, hidden: Set<ID>): Promise<IFinishedTaskSample[]> {
		const manager = this.documentLinks.manager;
		const recent = await manager.getRepository(Task).find({
			select: { id: true, projectId: true, issueType: true, estimate: true, status: true, updatedAt: true, taskStatus: { id: true, name: true, isDone: true } },
			where: { tenantId, organizationId },
			relations: { taskStatus: true },
			order: { updatedAt: 'DESC' },
			take: ESTIMATE_HISTORY_LIMIT * 4
		});
		const finished = recent
			.filter((task) => isOverviewTaskDone(task as any))
			.filter((task) => !task.projectId || !hidden.has(task.projectId))
			.slice(0, ESTIMATE_HISTORY_LIMIT);
		if (!finished.length) return [];

		const logs: TimeLog[] = [];
		for (const ids of chunks(finished.map((task) => task.id))) {
			logs.push(
				...(await manager.getRepository(TimeLog).find({
					select: { id: true, taskId: true, startedAt: true, stoppedAt: true, isRunning: true },
					where: { tenantId, organizationId, taskId: In(ids) }
				}))
			);
		}
		const worked = sumWorked(logs, new Date(0));
		return finished.map((task) => ({
			projectId: task.projectId,
			issueType: task.issueType,
			seconds: worked.get(task.id)?.worked || Number(task.estimate) || 0
		}));
	}

	/** A task's document links, in order. */
	async findLinks(input: { taskId: ID; organizationId: ID; tenantId?: ID }): Promise<ITaskDocumentLink[]> {
		await this.assertTaskVisible(input.taskId, input.organizationId);
		return this.documentLinks.find({
			where: { tenantId: this.tenantId(input), organizationId: input.organizationId, taskId: input.taskId },
			order: { position: 'ASC', createdAt: 'ASC' }
		});
	}

	/** Refuses a task of a private project the caller does not belong to, as one that does not exist. */
	private async assertTaskVisible(taskId: ID, organizationId: ID): Promise<void> {
		const task = await this.documentLinks.manager.getRepository(Task).findOne({
			where: { id: taskId, tenantId: this.tenantId(), organizationId },
			select: { id: true, projectId: true }
		});
		if (!task || (task.projectId && (await this.projects.hiddenProjectIds()).includes(task.projectId))) {
			throw new NotFoundException('Task not found');
		}
	}

	/** Adds a link at the end of a task's links. Its name defaults to the last part of the address. */
	async addLink(input: ITaskDocumentLinkCreateInput): Promise<ITaskDocumentLink> {
		const tenantId = this.tenantId(input);
		const { organizationId, taskId } = input;
		const url = input.url.trim();
		if (!isSafeDocumentUrl(url)) throw new BadRequestException('The link must be an http or https address');
		await this.assertTaskVisible(taskId, organizationId);

		const parsed = new URL(url);
		const lastPart = parsed.pathname.split('/').filter(Boolean).pop() || '';
		let fallbackName = parsed.host;
		try {
			fallbackName = decodeURIComponent(lastPart) || parsed.host;
		} catch {
			fallbackName = lastPart || parsed.host;
		}
		const position = await this.documentLinks.count({ where: { tenantId, organizationId, taskId } });
		return this.documentLinks.save(
			this.documentLinks.create({
				name: (input.name?.trim() || fallbackName).slice(0, 255),
				url,
				taskId,
				position,
				organizationId,
				tenantId
			})
		);
	}

	/** Removes a link. */
	async removeLink(id: ID, input: { organizationId: ID; tenantId?: ID }): Promise<void> {
		const result = await this.documentLinks.delete({
			id,
			tenantId: this.tenantId(input),
			organizationId: input.organizationId
		});
		if (!result.affected) throw new NotFoundException('Link not found');
	}
}

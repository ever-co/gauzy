import { HttpStatus, Injectable } from '@nestjs/common';
import { CommandBus } from '@nestjs/cqrs';
import { FindOptionsWhere } from 'typeorm';
import {
	ID,
	ITask,
	ITaskCreateInput,
	ITaskLinkedIssue,
	ITaskTemplate,
	ITaskTemplateInstantiatedLink,
	ITaskTemplateInstantiatedTask,
	ITaskTemplateInstantiateOptions,
	ITaskTemplateInstantiation,
	ITaskTemplateWorkingCalendar,
	TaskRelatedIssuesRelationEnum,
	TaskTemplateKindEnum
} from '@gauzy/contracts';
import { TenantAwareCrudService } from '../core/crud';
import { ApiErrorCode, ApiException } from '../core/errors';
import { OfficialHolidayService } from '../official-holiday/official-holiday.service';
import { OrganizationProjectService } from '../organization-project/organization-project.service';
import { TaskCreateCommand } from '../tasks/commands/task-create.command';
import { TaskLinkedIssueCreateCommand } from '../tasks/linked-issue/commands/task-linked-issue-create.command';
import { CalendarDay, knownTimeZone } from '../time-off-balance/working-days';
import { TaskTemplate } from './task-template.entity';
import { IPlannedTemplateLink, IPlannedTemplateTask, ITemplatePlan, planTemplate } from './task-template-plan';
import {
	calendarDayIn,
	OfficialHolidayWorkingCalendar,
	startOfCalendarDay,
	WorkingDayLine,
	workingDaySpanOf
} from './task-template-dates';
import { TypeOrmTaskTemplateRepository } from './repository/type-orm-task-template.repository';
import { MikroOrmTaskTemplateRepository } from './repository/mikro-orm-task-template.repository';

const SECONDS_PER_HOUR = 3600;

/** The fields of a task's place that only the plan sets: its parent and the records it is created under. */
const PLAN_PLACED_FIELDS = ['parentId', 'parent', 'project', 'organization', 'tenant'] as const;

/** A template task with its working days, as instantiation dates it. */
interface IDatedTemplateTask extends IPlannedTemplateTask {
	readonly startDay: CalendarDay;
	readonly dueDay: CalendarDay;
}

/** Where the tasks of one instantiation are created, and the zone their dates are read in. */
interface IInstantiationScope {
	readonly tenantId: ID;
	readonly organizationId: ID;
	readonly projectId: ID;
	readonly timeZone: string;
}

/**
 * The task templates shared by project templates and by employee onboarding and separation.
 *
 * Reads and writes of templates are the tenant-aware ones every core service has. {@link instantiate} turns a
 * template into tasks of a project through the task create command, so every rule a task created by hand goes
 * through applies to each of them.
 */
@Injectable()
export class TaskTemplateService extends TenantAwareCrudService<TaskTemplate> {
	constructor(
		typeOrmTaskTemplateRepository: TypeOrmTaskTemplateRepository,
		mikroOrmTaskTemplateRepository: MikroOrmTaskTemplateRepository,
		private readonly officialHolidayService: OfficialHolidayService,
		private readonly organizationProjectService: OrganizationProjectService,
		private readonly commandBus: CommandBus
	) {
		super(typeOrmTaskTemplateRepository, mikroOrmTaskTemplateRepository);
	}

	/**
	 * Dates the tasks of a template on working days from an anchor day and, unless it is a preview, creates them in
	 * a project with their parents and their blocking links.
	 *
	 * A task starts `offsetDays` working days from the anchor (a negative offset counts back from it) and lasts
	 * `durationDays` working days. The working days are the calendar's the caller passes; without one, Saturday,
	 * Sunday and the organization's official holidays are off. A task `createTask` leaves out is dated and not
	 * created: its children hang under its nearest created ancestor, and its dependencies are not linked.
	 *
	 * @param templateId The template, of the caller's tenant and organization.
	 * @param projectId The project the tasks are created in, of the template's organization.
	 * @param anchorDate The day the plan counts from: a `YYYY-MM-DD` day, or an instant read in `options.timeZone`.
	 * @param options A preview, the working calendar, which tasks to create and what else they carry.
	 * @returns Each template task with its days and, once created, its task; each dependency with its link.
	 * @throws ApiException `TASK_TEMPLATE_INACTIVE` (422) for an inactive or archived template.
	 * @throws ApiException `TASK_TEMPLATE_INVALID` (422) for a template whose keys do not hold together.
	 * @throws NotFoundException for a template the caller cannot reach, or of another kind than `options.kind`.
	 * @throws ApiException `RESOURCE_NOT_FOUND` (404) for a project outside the template's organization, or one the
	 * caller cannot see.
	 */
	async instantiate(
		templateId: ID,
		projectId: ID,
		anchorDate: Date | string,
		options: ITaskTemplateInstantiateOptions = {}
	): Promise<ITaskTemplateInstantiation> {
		const timeZone = knownTimeZone(options.timeZone);
		const anchorDay = this.anchorDayOf(anchorDate, timeZone);
		const template = await this.findInstantiableTemplate(templateId, options.kind);
		await this.assertProjectOfTemplate(projectId, template);

		const plan = planTemplate(template.tasks ?? [], template.dependencies ?? [], options.createTask);
		const calendar = options.calendar ?? this.officialHolidayCalendarOf(template);
		const tasks = await this.dateTasks(plan, anchorDay, calendar);
		const preview = options.preview === true;
		const instantiation: ITaskTemplateInstantiation = {
			templateId: template.id,
			projectId,
			anchorDay,
			preview,
			tasks: tasks.map((task) => instantiatedTaskOf(task)),
			links: plan.links.map((link) => instantiatedLinkOf(link))
		};
		if (preview) {
			return instantiation;
		}

		const scope: IInstantiationScope = {
			tenantId: template.tenantId,
			organizationId: template.organizationId,
			projectId,
			timeZone
		};
		const taskIds = await this.createTasks(tasks, scope, options);
		this.recordCreatedTasks(instantiation, taskIds);
		await this.createLinks(instantiation.links, scope);
		return instantiation;
	}

	private anchorDayOf(anchorDate: Date | string, timeZone: string): CalendarDay {
		const anchorDay = calendarDayIn(anchorDate, timeZone);
		if (!anchorDay) {
			throw new ApiException(
				HttpStatus.BAD_REQUEST,
				ApiErrorCode.VALIDATION_FAILED,
				'The anchor date is not a date',
				{
					field: 'anchorDate'
				}
			);
		}
		return anchorDay;
	}

	/** The template with its tasks and dependencies, refused when it cannot be instantiated. */
	private async findInstantiableTemplate(templateId: ID, kind?: TaskTemplateKindEnum): Promise<TaskTemplate> {
		const where: FindOptionsWhere<TaskTemplate> = {};
		if (kind) {
			where.kind = kind;
		}
		const template = await this.findOneByIdString(templateId, {
			where,
			relations: { tasks: true, dependencies: true }
		});
		const isArchived = template.isArchived === true;
		const isInactive = template.isActive === false;
		if (isArchived || isInactive) {
			throw new ApiException(
				HttpStatus.UNPROCESSABLE_ENTITY,
				ApiErrorCode.TASK_TEMPLATE_INACTIVE,
				'The template is inactive: activate it before creating tasks from it',
				{ templateId: template.id }
			);
		}
		return template;
	}

	/** Refuses a project outside the template's organization, or one the caller cannot see, as one that is not there. */
	private async assertProjectOfTemplate(projectId: ID, template: ITaskTemplate): Promise<void> {
		const projects = await this.organizationProjectService.countBy({
			id: projectId,
			tenantId: template.tenantId,
			organizationId: template.organizationId
		});
		if (projects === 0) {
			throw new ApiException(HttpStatus.NOT_FOUND, ApiErrorCode.RESOURCE_NOT_FOUND, 'The project was not found', {
				projectId
			});
		}
	}

	private officialHolidayCalendarOf(template: ITaskTemplate): ITaskTemplateWorkingCalendar {
		return new OfficialHolidayWorkingCalendar(() =>
			this.officialHolidayService.find({
				where: { tenantId: template.tenantId, organizationId: template.organizationId }
			})
		);
	}

	private async dateTasks(
		plan: ITemplatePlan,
		anchorDay: CalendarDay,
		calendar: ITaskTemplateWorkingCalendar
	): Promise<IDatedTemplateTask[]> {
		const spans = plan.tasks.map((planned) => workingDaySpanOf(planned.task));
		const line = new WorkingDayLine(anchorDay, calendar);
		await line.load(spans);
		return plan.tasks.map((planned, index) => ({
			...planned,
			startDay: line.dayAt(spans[index].start),
			dueDay: line.dayAt(spans[index].end)
		}));
	}

	/**
	 * Creates the tasks one after the other, parents first: the create command numbers each task from the highest
	 * number its project holds, so two at once could take the same number.
	 *
	 * @returns The created task of each template key.
	 */
	private async createTasks(
		tasks: ReadonlyArray<IDatedTemplateTask>,
		scope: IInstantiationScope,
		options: ITaskTemplateInstantiateOptions
	): Promise<Map<string, ID>> {
		const taskIds = new Map<string, ID>();
		for (const dated of tasks) {
			if (!dated.createsTask) {
				continue;
			}
			const extra = options.taskInput?.(dated.task) ?? {};
			const input = taskInputOf(dated, scope, taskIds.get(dated.parentKey), extra);
			const task = await this.commandBus.execute<TaskCreateCommand, ITask>(new TaskCreateCommand(input));
			taskIds.set(dated.task.key, task.id);
		}
		return taskIds;
	}

	private recordCreatedTasks(instantiation: ITaskTemplateInstantiation, taskIds: Map<string, ID>): void {
		for (const task of instantiation.tasks) {
			task.taskId = taskIds.get(task.key) ?? null;
			task.parentTaskId = taskIds.get(task.parentKey) ?? null;
		}
		for (const link of instantiation.links) {
			link.predecessorTaskId = taskIds.get(link.fromKey) ?? null;
			link.successorTaskId = taskIds.get(link.toKey) ?? null;
		}
	}

	/**
	 * Links each pair of created tasks a dependency ties, through the linked-issue create command. A link reads
	 * "taskFrom <action> taskTo", as the task page lists it and the Jira sync writes it: the predecessor blocks its
	 * successor, which the successor's page shows turned round as "is blocked by".
	 */
	private async createLinks(
		links: ReadonlyArray<ITaskTemplateInstantiatedLink>,
		scope: IInstantiationScope
	): Promise<void> {
		for (const link of links) {
			if (!link.createsLink) {
				continue;
			}
			const created = await this.commandBus.execute<TaskLinkedIssueCreateCommand, ITaskLinkedIssue>(
				new TaskLinkedIssueCreateCommand({
					tenantId: scope.tenantId,
					organizationId: scope.organizationId,
					taskFromId: link.predecessorTaskId,
					taskToId: link.successorTaskId,
					action: TaskRelatedIssuesRelationEnum.BLOCKS
				})
			);
			link.taskLinkedIssueId = created.id;
		}
	}
}

function instantiatedTaskOf(dated: IDatedTemplateTask): ITaskTemplateInstantiatedTask {
	return {
		key: dated.task.key,
		title: dated.task.title,
		startDay: dated.startDay,
		dueDay: dated.dueDay,
		parentKey: dated.parentKey,
		createsTask: dated.createsTask,
		taskId: null,
		parentTaskId: null
	};
}

function instantiatedLinkOf(planned: IPlannedTemplateLink): ITaskTemplateInstantiatedLink {
	return {
		fromKey: planned.dependency.fromKey,
		toKey: planned.dependency.toKey,
		kind: planned.dependency.kind,
		lagDays: planned.dependency.lagDays,
		createsLink: planned.createsLink,
		predecessorTaskId: null,
		successorTaskId: null,
		taskLinkedIssueId: null
	};
}

/**
 * The create input of one template task. What the template states wins over what `taskInput` adds: the caller may
 * add members, for example, but not move the task to another project or organization.
 */
function taskInputOf(
	dated: IDatedTemplateTask,
	scope: IInstantiationScope,
	parentId: ID | undefined,
	extra: Partial<ITaskCreateInput>
): ITaskCreateInput {
	const { task } = dated;
	const input: ITaskCreateInput = {
		...callerFieldsOf(extra),
		title: task.title,
		tenantId: scope.tenantId,
		organizationId: scope.organizationId,
		projectId: scope.projectId,
		startDate: startOfCalendarDay(dated.startDay, scope.timeZone),
		dueDate: startOfCalendarDay(dated.dueDay, scope.timeZone)
	};
	if (task.description) {
		input.description = task.description;
	}
	if (task.issueTypeId) {
		delete input.taskType;
		input.taskTypeId = task.issueTypeId;
	}
	if (parentId) {
		input.parentId = parentId;
	}
	const hasEstimate = task.estimate !== null && task.estimate !== undefined;
	if (hasEstimate) {
		input.estimate = Math.round(Number(task.estimate) * SECONDS_PER_HOUR);
	}
	return input;
}

/**
 * What `taskInput` adds, less the parent and the records the plan places the task under: a relation object would be
 * saved beside the id the plan sets, and a root task would keep a parent the plan does not give it.
 */
function callerFieldsOf(extra: Partial<ITaskCreateInput>): Partial<ITaskCreateInput> {
	const fields = { ...extra };
	for (const field of PLAN_PLACED_FIELDS) {
		delete fields[field];
	}
	return fields;
}

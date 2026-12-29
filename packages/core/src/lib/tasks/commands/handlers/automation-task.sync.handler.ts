import { NotFoundException } from '@nestjs/common';
import { ICommandHandler, CommandHandler, EventBus } from '@nestjs/cqrs';
import { InjectRepository } from '@nestjs/typeorm';
import { FindOptionsRelations } from 'typeorm';
import * as chalk from 'chalk';
import {
	ActionTypeEnum,
	ActorTypeEnum,
	BaseEntityEnum,
	ID,
	IIntegrationMap,
	ITask,
	ITaskCreateInput,
	ITaskUpdateInput,
	EntitySubscriptionTypeEnum,
	IEmployee
} from '@gauzy/contracts';
import { RequestContext } from '../../../core/context';
import { sanitizeRichHtml } from '../../../core/html-sanitizer';
import { IntegrationMap, TaskStatus } from '../../../core/entities/internal';
import { CreateEntitySubscriptionEvent } from '../../../entity-subscription/events';
import { EntitySubscriptionService } from '../../../entity-subscription/entity-subscription.service';
import { AutomationTaskSyncCommand } from './../automation-task.sync.command';
import { EmployeeService } from '../../../employee/employee.service';
import { ActivityLogService } from '../../../activity-log/activity-log.service';
import { TaskService } from './../../task.service';
import { Task } from './../../task.entity';
import { isMappedRowForeign } from '../../../integration-map/mapped-row-ownership';
import { TypeOrmIntegrationMapRepository } from '../../../integration-map/repository/type-orm-integration-map.repository';
import { TypeOrmTaskStatusRepository } from '../../statuses/repository/type-orm-task-status.repository';
import { TypeOrmTaskRepository } from '../../repository/type-orm-task.repository';

@CommandHandler(AutomationTaskSyncCommand)
export class AutomationTaskSyncHandler implements ICommandHandler<AutomationTaskSyncCommand> {
	constructor(
		@InjectRepository(Task) readonly typeOrmTaskRepository: TypeOrmTaskRepository,
		@InjectRepository(TaskStatus) readonly typeOrmTaskStatusRepository: TypeOrmTaskStatusRepository,
		@InjectRepository(IntegrationMap) readonly typeOrmIntegrationMapRepository: TypeOrmIntegrationMapRepository,
		private readonly _eventBus: EventBus,
		private readonly _taskService: TaskService,
		private readonly activityLogService: ActivityLogService,
		private readonly _employeeService: EmployeeService,
		private readonly _entitySubscriptionService: EntitySubscriptionService
	) {}

	/**
	 * Executes the synchronization of automation tasks with the integration map.
	 *
	 * @param {AutomationTaskSyncCommand} command - The command containing the input data.
	 * @returns {Promise<IIntegrationMap>} - The integration map after synchronization.
	 */
	async execute(command: AutomationTaskSyncCommand): Promise<IIntegrationMap> {
		try {
			const { input } = command;
			const { sourceId, integrationId, organizationId, entity } = input;
			const { projectId } = entity;
			const tenantId = RequestContext.currentTenantId() ?? input.tenantId;

			try {
				const taskStatus = await this.typeOrmTaskStatusRepository.findOneBy({
					tenantId,
					organizationId,
					projectId,
					name: entity.status
				});
				entity.taskStatus = taskStatus;
			} catch (error) {
				console.log(chalk.red(`Syncing GitHub Automation Task Status: %s`), entity.status);
			}

			let foreignMapId: ID | undefined;

			try {
				// Check if an integration map already exists for the issue
				const integrationMap = await this.typeOrmIntegrationMapRepository.findOneByOrFail({
					entity: command.entity,
					sourceId,
					integrationId,
					organizationId,
					tenantId
				});

				const isForeign = await isMappedRowForeign(this.typeOrmTaskRepository, integrationMap.gauzyId, {
					tenantId,
					organizationId
				});
				if (isForeign) {
					// Read as no map: the issue gets a task of its own below, and this map names it from then on
					foreignMapId = integrationMap.id;
					throw new NotFoundException('The mapped task belongs to another tenant or organization');
				}

				// Try to find the corresponding task
				try {
					await this._taskService.findOneByIdString(integrationMap.gauzyId);

					// Update the corresponding task with the new input data
					await this.updateTask(integrationMap.gauzyId, {
						...entity,
						projectId,
						organizationId,
						tenantId
					});
				} catch (error) {
					// Create a new task with the provided entity data
					await this.createTask(
						{ projectId, organizationId, tenantId },
						{
							...entity,
							id: integrationMap.gauzyId
						}
					);
				}

				// Return the integration map
				return integrationMap;
			} catch (error) {
				// Create a new task with the provided entity data
				const task = await this.createTask({ projectId, organizationId, tenantId }, entity);

				// Create a new integration map for the issue
				return await this.typeOrmIntegrationMapRepository.save(
					this.typeOrmIntegrationMapRepository.create({
						id: foreignMapId,
						gauzyId: task.id,
						entity: command.entity,
						integrationId,
						sourceId,
						organizationId,
						tenantId
					})
				);
			}
		} catch (error) {
			console.log('Failed to sync in issues and labels', error.message);
		}
	}

	/**
	 * Creates a new task within a project.
	 *
	 * @param options - An object containing parameters for task creation.
	 * @returns A Promise that resolves to the newly created task.
	 */
	async createTask(
		options: { projectId: ID; organizationId: ID; tenantId: ID },
		entity: ITaskCreateInput | ITaskUpdateInput
	): Promise<ITask> {
		try {
			// A webhook has no user, hence no creator to subscribe, and an issue names no members
			const user = RequestContext.currentUser();
			const { members = [] } = entity;

			// Retrieve the maximum task number for the project
			const maxNumber = await this._taskService.getMaxTaskNumberByProject(options, { withDeleted: true });

			// Create a new task with the provided entity data
			const newTask = this.typeOrmTaskRepository.create({
				...withSanitizedDescription(entity),
				number: maxNumber + 1,
				organizationId: options.organizationId,
				tenantId: options.tenantId
			});

			console.log(chalk.magenta(`Syncing GitHub Automation Task: %s`), newTask);

			// Save the new task
			const createdTask = await this.typeOrmTaskRepository.save(newTask);

			// Subscribe creator to the task
			const { organizationId, tenantId } = createdTask;

			if (user?.employeeId) {
				this._eventBus.publish(
					new CreateEntitySubscriptionEvent({
						entity: BaseEntityEnum.Task,
						entityId: createdTask.id,
						employeeId: user.employeeId,
						type: EntitySubscriptionTypeEnum.CREATED_ENTITY,
						organizationId,
						tenantId
					})
				);
			}

			// Subscribe assignees to the task
			if (members.length > 0) {
				try {
					const employeeIds = members.map(({ id }) => id);
					const employees = await this._employeeService.findActiveEmployeesByEmployeeIds(
						employeeIds,
						organizationId,
						tenantId
					);
					await Promise.all(
						employees.map((employee: IEmployee) =>
							this._eventBus.publish(
								new CreateEntitySubscriptionEvent({
									entity: BaseEntityEnum.Task,
									entityId: createdTask.id,
									employeeId: employee.id,
									type: EntitySubscriptionTypeEnum.ASSIGNMENT,
									organizationId,
									tenantId
								})
							)
						)
					);
				} catch (error) {
					console.error('Error subscribing new members to the task:', error);
				}
			}

			// Activity Log Task Creation
			this.activityLogService.logActivity<Task>(
				BaseEntityEnum.Task,
				ActionTypeEnum.Created,
				ActorTypeEnum.System,
				createdTask.id,
				createdTask.title,
				createdTask,
				organizationId,
				tenantId
			);

			// Return the created Task
			return createdTask;
		} catch (error) {
			// Handle and log errors, and return a rejected promise or throw an exception.
			console.log(chalk.red(`Error while creating task using Automation Task: %s`, error.message), entity);
		}
	}

	/**
	 * Updates a task with new data.
	 *
	 * @param id - The ID of the task to update.
	 * @param entity - The new data for the task.
	 * @returns A Promise that resolves to the updated task.
	 */
	async updateTask(id: ID, entity: ITaskUpdateInput): Promise<ITask> {
		try {
			const { members = [] } = entity;
			// Find task relations
			const relations: FindOptionsRelations<Task> = {
				tags: true,
				members: true,
				teams: true,
				modules: true,
				parent: true,
				project: true,
				organizationSprint: true,
				taskStatus: true,
				taskSize: true,
				taskPriority: true,
				linkedIssues: true,
				dailyPlans: true
			};

			// Find the existing task by its ID
			const existingTask = await this._taskService.findOneByIdString(id, { relations });
			if (!existingTask) {
				return;
			}
			const taskMembers = existingTask.members;

			// Separate members into removed and new members
			const memberIds = members.map(({ id }) => id);
			const existingMemberIds = taskMembers.map(({ id }) => id);

			const removedMembers = taskMembers.filter((member) => !memberIds.includes(member.id));
			const newMembers = members.filter((member) => !existingMemberIds.includes(member.id));

			// Update the existing task with the new entity data
			this.typeOrmTaskRepository.merge(existingTask, withSanitizedDescription(entity));

			// Save the updated task
			const updatedTask = await this.typeOrmTaskRepository.save(existingTask);
			const { organizationId, tenantId } = updatedTask;

			// Unsubscribe members who were unassigned from task
			if (removedMembers.length > 0) {
				try {
					await Promise.all(
						removedMembers.map(
							async (member) =>
								// `delete` is kept to the caller's own employee, whoever the criteria name
								await this._entitySubscriptionService.deleteForEmployee({
									entity: BaseEntityEnum.Task,
									entityId: updatedTask.id,
									employeeId: member.id,
									type: EntitySubscriptionTypeEnum.ASSIGNMENT,
									organizationId,
									tenantId
								})
						)
					);
				} catch (error) {
					console.error('Error subscribing new members to the task:', error);
				}
			}

			// Subscribe new assignees to the task
			if (newMembers.length) {
				try {
					await Promise.all(
						newMembers.map((employee: IEmployee) =>
							this._eventBus.publish(
								new CreateEntitySubscriptionEvent({
									entity: BaseEntityEnum.Task,
									entityId: updatedTask.id,
									employeeId: employee.id,
									type: EntitySubscriptionTypeEnum.ASSIGNMENT,
									organizationId,
									tenantId
								})
							)
						)
					);
				} catch (error) {
					console.error('Error subscribing new members to the task:', error);
				}
			}

			// Activity Log Task Update
			this.activityLogService.logActivity<Task>(
				BaseEntityEnum.Task,
				ActionTypeEnum.Updated,
				ActorTypeEnum.System,
				updatedTask.id,
				updatedTask.title,
				updatedTask,
				organizationId,
				tenantId,
				existingTask,
				entity
			);

			// Return the updated Task
			return updatedTask;
		} catch (error) {
			// Handle and log errors, and return a rejected promise or throw an exception.
			console.log(chalk.red(`Error while updating task using Automation Task: %s`), error.message);
		}
	}
}

/**
 * The synced issue with its description passed through the rich-text allowlist, as `TaskService.create()` and
 * `update()` pass every other task's.
 *
 * The description is the issue body as GitHub sends it, so anyone who can open or edit an issue on a synced
 * repository writes it. This handler saves through the repository rather than the service, and so stored that HTML
 * as it came: a `<script>` or an `onerror` attribute then ran in every client that renders task descriptions as HTML.
 */
function withSanitizedDescription<T extends { description?: string }>(entity: T): T {
	return typeof entity.description === 'string'
		? { ...entity, description: sanitizeRichHtml(entity.description) }
		: entity;
}

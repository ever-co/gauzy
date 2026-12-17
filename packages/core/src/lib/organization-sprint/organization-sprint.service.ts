import { EventBus } from '@nestjs/cqrs';
import { BadRequestException, ForbiddenException, HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { In } from 'typeorm';
import {
	BaseEntityEnum,
	ActorTypeEnum,
	ID,
	IEmployee,
	IOrganizationSprint,
	IOrganizationSprintCompleteInput,
	IOrganizationSprintCompleteResult,
	IOrganizationSprintCreateInput,
	IOrganizationSprintSummary,
	IOrganizationSprintUpdateInput,
	OrganizationSprintStatusEnum,
	RolesEnum,
	ActionTypeEnum,
	EntitySubscriptionTypeEnum
} from '@gauzy/contracts';
import { isNotEmpty } from '@gauzy/utils';
import { TenantAwareCrudService } from './../core/crud';
import { RequestContext } from '../core/context';
import { OrganizationSprintEmployee, OrganizationSprintTaskHistory, Task, TimeLog } from '../core/entities/internal';
import {
	isTaskFinished,
	nextSprintDates,
	nextSprintName,
	pickNextSprint,
	sprintConflict,
	sprintConflictMessage,
	workedSecondsWithin
} from './organization-sprint-rollover.utils';
import { FavoriteService } from '../core/decorators';
// import { prepareSQLQuery as p } from './../database/database.helper';
import { CreateEntitySubscriptionEvent } from '../entity-subscription/events';
import { EntitySubscriptionService } from '../entity-subscription/entity-subscription.service';
import { RoleService } from '../role/role.service';
import { EmployeeService } from '../employee/employee.service';
import { ActivityLogService } from '../activity-log/activity-log.service';
import { OrganizationSprint } from './organization-sprint.entity';
import { TypeOrmEmployeeRepository } from '../employee/repository/type-orm-employee.repository';
import { TypeOrmOrganizationSprintRepository } from './repository/type-orm-organization-sprint.repository';
import { TypeOrmOrganizationSprintEmployeeRepository } from './repository/type-orm-organization-sprint-employee.repository';
import { MikroOrmOrganizationSprintRepository } from './repository/mikro-orm-organization-sprint.repository';
import { MikroOrmOrganizationSprintEmployeeRepository } from './repository/mikro-orm-organization-sprint-employee.repository';
import { normalizePlannedHours } from './planned-hours.validator';

@FavoriteService(BaseEntityEnum.OrganizationSprint)
@Injectable()
export class OrganizationSprintService extends TenantAwareCrudService<OrganizationSprint> {
	constructor(
		readonly typeOrmOrganizationSprintRepository: TypeOrmOrganizationSprintRepository,
		readonly mikroOrmOrganizationSprintRepository: MikroOrmOrganizationSprintRepository,
		readonly typeOrmOrganizationSprintEmployeeRepository: TypeOrmOrganizationSprintEmployeeRepository,
		readonly mikroOrmOrganizationSprintEmployeeRepository: MikroOrmOrganizationSprintEmployeeRepository,
		readonly typeOrmEmployeeRepository: TypeOrmEmployeeRepository,
		private readonly _eventBus: EventBus,
		private readonly _roleService: RoleService,
		private readonly _employeeService: EmployeeService,
		private readonly _entitySubscriptionService: EntitySubscriptionService,
		private readonly _activityLogService: ActivityLogService
	) {
		super(typeOrmOrganizationSprintRepository, mikroOrmOrganizationSprintRepository);
	}

	/**
	 * Creates an organization sprint based on the provided input.
	 * @param input - Input data for creating the organization sprint.
	 * @returns A Promise resolving to the created organization sprint.
	 * @throws BadRequestException if there is an error in the creation process.
	 */
	async create(input: IOrganizationSprintCreateInput): Promise<IOrganizationSprint> {
		const tenantId = RequestContext.currentTenantId() || input.tenantId;
		const employeeId = RequestContext.currentEmployeeId();
		const currentRoleId = RequestContext.currentRoleId();

		// Destructure the input data
		// [GARD] A sprint belongs to the organization: a project (or project row) a client still sends is not kept.
		const { memberIds = [], managerIds = [], organizationId, projectId: _projectId, project: _project, ...entity } = input;
		// [GARD] The planned hours are kept rounded, without the people planned for none.
		if (entity.plannedHours !== undefined) entity.plannedHours = normalizePlannedHours(entity.plannedHours);

		// [GARD] The organization's sprints follow one another, whatever the projects of their tasks: one runs (active)
		// and the next ones may be planned ahead (upcoming), each in its own days, not overlapping an open sprint.
		const organizationSprints = await this.typeOrmRepository.find({ where: { tenantId, organizationId } });
		const conflict = sprintConflict(organizationSprints, entity);
		if (conflict) {
			throw new BadRequestException(sprintConflictMessage(conflict));
		}

		try {
			// If the current employee creates the sprint, default add him as a manager
			try {
				// Check if the current role is EMPLOYEE
				await this._roleService.findOneByIdString(currentRoleId, { where: { name: RolesEnum.EMPLOYEE } });

				// Add the current employee to the managerIds if they have the EMPLOYEE role and are not already included.
				if (!managerIds.includes(employeeId)) {
					// If not included, add the employeeId to the managerIds array.
					managerIds.push(employeeId);
				}
			} catch (error) {}

			// Combine memberIds and managerIds into a single array.
			const employeeIds = [...memberIds, ...managerIds].filter(Boolean);

			// Retrieve a collection of employees based on specified criteria.
			const employees = await this._employeeService.findActiveEmployeesByEmployeeIds(
				employeeIds,
				organizationId,
				tenantId
			);

			// Find the manager role
			const managerRole = await this._roleService.findOneByWhereOptions({
				name: RolesEnum.MANAGER
			});

			// Create a Set for faster membership checks
			const managerIdsSet = new Set(managerIds);

			// Use destructuring to directly extract 'id' from 'employee'
			const members = employees.map(({ id: employeeId }) => {
				// If the employee is manager, assign the existing manager with the latest assignedAt date.
				const isManager = managerIdsSet.has(employeeId);
				const assignedAt = new Date();

				return new OrganizationSprintEmployee({
					employeeId,
					organizationId,
					tenantId,
					isManager,
					assignedAt,
					role: isManager ? managerRole : null
				});
			});

			// Create the organization sprint with the prepared members.
			const sprint = await super.create({
				...entity,
				projectId: null,
				members,
				organizationId,
				tenantId
			});

			// Subscribe creator and assignees to the sprint
			try {
				await Promise.all(
					employees.map(({ id, userId }) =>
						this._eventBus.publish(
							new CreateEntitySubscriptionEvent({
								entity: BaseEntityEnum.OrganizationSprint,
								entityId: sprint.id,
								employeeId: id,
								type:
									id === employeeId
										? EntitySubscriptionTypeEnum.CREATED_ENTITY
										: EntitySubscriptionTypeEnum.ASSIGNMENT,
								organizationId,
								tenantId
							})
						)
					)
				);
			} catch (error) {}

			// Generate the activity log
			this._activityLogService.logActivity<OrganizationSprint>(
				BaseEntityEnum.OrganizationSprint,
				ActionTypeEnum.Created,
				ActorTypeEnum.User,
				sprint.id,
				sprint.name,
				sprint,
				organizationId,
				tenantId
			);

			return sprint;
		} catch (error) {
			// Handle errors and return an appropriate error response
			throw new HttpException(`Failed to create organization sprint: ${error.message}`, HttpStatus.BAD_REQUEST);
		}
	}

	/**
	 * Update an organization sprint.
	 *
	 * @param id - The ID of the organization sprint to be updated.
	 * @param input - The updated information for the organization sprint.
	 * @returns A Promise resolving to the updated organization sprint.
	 * @throws ForbiddenException if the user lacks permission or if certain conditions are not met.
	 * @throws BadRequestException if there's an error during the update process.
	 */
	async update(id: ID, input: IOrganizationSprintUpdateInput): Promise<IOrganizationSprint> {
		const tenantId = RequestContext.currentTenantId() || input.tenantId;

		// Destructure the input data
		// [GARD] A sprint belongs to the organization: the project a client still sends neither finds the sprint nor
		// is saved on it. A sprint made before, inside a project, keeps that project until it is deleted.
		const { projectId: _projectId, project: _project, ...changes } = input;
		const { memberIds = [], managerIds = [], organizationId } = changes;

		// [GARD] The planned hours of the people are the sprint creator's to change (a sprint made before its creator was
		// recorded: anyone who may edit sprints). Checked before the update, so the refusal is not turned into a 400.
		if (changes.plannedHours !== undefined) {
			const { createdByUserId } = await super.findOneByIdString(id, { where: { organizationId, tenantId } });
			if (createdByUserId && createdByUserId !== RequestContext.currentUserId()) {
				throw new ForbiddenException('Only the person who created the sprint can change its planned hours.');
			}
			changes.plannedHours = normalizePlannedHours(changes.plannedHours);
		}

		try {
			// Search for existing Organization Sprint
			const organizationSprint = await super.findOneByIdString(id, {
				where: { organizationId, tenantId },
				relations: { project: true, members: true, modules: true }
			});

			// [GARD] A sprint made active, or moved to other days, keeps to the rule of `create`: one active sprint, and
			// no open sprints overlapping. Only a change is checked, so an update that resends the same values passes.
			await this.checkSprintMove(organizationSprint, changes, organizationId, tenantId);

			// Retrieve members and managers IDs
			if (isNotEmpty(memberIds) || isNotEmpty(managerIds)) {
				// Combine memberIds and managerIds into a single array
				const employeeIds = [...memberIds, ...managerIds].filter(Boolean);

				// Retrieve a collection of employees based on specified criteria.
				const sprintMembers = await this._employeeService.findActiveEmployeesByEmployeeIds(
					employeeIds,
					organizationId,
					tenantId
				);

				// Update nested entity (Organization Sprint Members)
				await this.updateOrganizationSprintMembers(id, organizationId, sprintMembers, managerIds, memberIds);
			}

			// Update the organization sprint itself. This used to happen only together with a member change,
			// so an update without member ids (completing a sprint, editing its name or dates, moving a task
			// into it) saved nothing while the request still succeeded.
			const { id: organizationSprintId } = organizationSprint;
			const updatedSprint = await super.create({
				...changes,
				organizationId,
				tenantId,
				id: organizationSprintId
			});

			// Generate the activity log
			this._activityLogService.logActivity<OrganizationSprint>(
				BaseEntityEnum.OrganizationSprint,
				ActionTypeEnum.Updated,
				ActorTypeEnum.User,
				updatedSprint.id,
				// A partial update may not carry the name
				updatedSprint.name ?? organizationSprint.name,
				updatedSprint,
				organizationId,
				tenantId,
				organizationSprint,
				input
			);

			// return updated sprint
			return updatedSprint;
		} catch (error) {
			// Handle errors and return an appropriate error response
			throw new HttpException(`Failed to update organization sprint: ${error.message}`, HttpStatus.BAD_REQUEST);
		}
	}

	/**
	 * [GARD] Refuses an update that makes the sprint active while another one is, or moves its days onto an open
	 * sprint's. Nothing is checked when neither its status turns active nor its dates change.
	 */
	private async checkSprintMove(
		stored: OrganizationSprint,
		changes: Partial<IOrganizationSprintUpdateInput>,
		organizationId: ID,
		tenantId: ID
	): Promise<void> {
		const sameDay = (a: Date | string | null | undefined, b: Date | string | null | undefined) =>
			(a ? new Date(a).getTime() : null) === (b ? new Date(b).getTime() : null);
		const activating =
			changes.status === OrganizationSprintStatusEnum.ACTIVE && stored.status !== OrganizationSprintStatusEnum.ACTIVE;
		const moving =
			('startDate' in changes && !sameDay(changes.startDate, stored.startDate)) ||
			('endDate' in changes && !sameDay(changes.endDate, stored.endDate));
		const completing = changes.status === OrganizationSprintStatusEnum.COMPLETED || changes.isActive === false;
		if ((!activating && !moving) || completing) return;
		const organizationSprints = await this.typeOrmRepository.find({ where: { tenantId, organizationId } });
		const conflict = sprintConflict(
			organizationSprints,
			{
				status: changes.status ?? stored.status,
				startDate: 'startDate' in changes ? changes.startDate : stored.startDate,
				endDate: 'endDate' in changes ? changes.endDate : stored.endDate
			},
			stored.id
		);
		if (conflict) {
			throw new BadRequestException(sprintConflictMessage(conflict));
		}
	}

	/**
	 * Completes a sprint the way Hubstaff Tasks does: the sprint is marked completed and its unfinished tasks
	 * move on, to the organization's next sprint (created from this one's length when there is none), to the
	 * backlog, or to a sprint the caller names. [GARD] The tasks of every project move: a sprint is the organization's. Each move into a sprint is written to the sprint task history.
	 *
	 * @param id - The sprint to complete.
	 * @param input - The organization and where the unfinished tasks go (`next` by default).
	 */
	async complete(id: ID, input: IOrganizationSprintCompleteInput): Promise<IOrganizationSprintCompleteResult> {
		const tenantId = RequestContext.currentTenantId() || input.tenantId;
		const userId = RequestContext.currentUserId();
		const { organizationId, moveTo = 'next', next } = input;

		const sprint = await super.findOneByIdString(id, { where: { organizationId, tenantId } });
		if (sprint.status === OrganizationSprintStatusEnum.COMPLETED) {
			throw new BadRequestException('The sprint is already completed.');
		}
		if (next && moveTo !== 'next') {
			throw new BadRequestException('A new sprint is started only with moveTo "next".');
		}
		const nextStart = next ? new Date(next.startDate) : null;
		const nextEnd = next ? new Date(next.endDate) : null;
		if (next && (!next.name?.trim() || isNaN(nextStart.getTime()) || isNaN(nextEnd.getTime()) || nextEnd < nextStart)) {
			throw new BadRequestException('The new sprint needs a name, and an end date not before its start date.');
		}

		return await this.typeOrmRepository.manager.transaction(async (manager) => {
			const sprintRepository = manager.getRepository(OrganizationSprint);
			const taskRepository = manager.getRepository(Task);

			// The target sprint, when the tasks do not go to the backlog.
			let toSprint: OrganizationSprint | null = null;
			let createdNextSprint = false;
			if (moveTo === 'next' && next) {
				// [GARD] The new sprint starts as this one ends; it may not overlap a sprint planned ahead already.
				const organizationSprints = await sprintRepository.find({ where: { tenantId, organizationId } });
				const conflict = sprintConflict(
					organizationSprints,
					{ status: OrganizationSprintStatusEnum.UPCOMING, startDate: nextStart, endDate: nextEnd },
					sprint.id
				);
				if (conflict) {
					throw new BadRequestException(sprintConflictMessage(conflict));
				}
				const dayMs = 24 * 60 * 60 * 1000;
				toSprint = await sprintRepository.save(
					sprintRepository.create({
						name: next.name.trim(),
						goal: next.goal?.trim() || null,
						plannedHours: normalizePlannedHours(next.plannedHours),
						// [GARD] No project, also when the sprint completed was made inside one.
						projectId: null,
						dayStart: sprint.dayStart,
						status: OrganizationSprintStatusEnum.UPCOMING,
						startDate: nextStart,
						endDate: nextEnd,
						length: Math.max(1, Math.round((nextEnd.getTime() - nextStart.getTime()) / dayMs)),
						organizationId,
						tenantId
					})
				);
				createdNextSprint = true;
			} else if (moveTo === 'next') {
				// [GARD] The organization's next sprint, whatever project the older sprints were made in.
				const organizationSprints = await sprintRepository.find({ where: { tenantId, organizationId } });
				toSprint = pickNextSprint(sprint, organizationSprints);
				if (!toSprint) {
					const dates = nextSprintDates(sprint);
					toSprint = await sprintRepository.save(
						sprintRepository.create({
							name: nextSprintName(sprint.name),
							goal: null,
							projectId: null,
							dayStart: sprint.dayStart,
							status: OrganizationSprintStatusEnum.UPCOMING,
							...dates,
							organizationId,
							tenantId
						})
					);
					createdNextSprint = true;
				}
			} else if (moveTo !== 'backlog') {
				toSprint = await sprintRepository.findOne({ where: { id: moveTo, tenantId, organizationId } });
				if (!toSprint || toSprint.id === sprint.id) {
					throw new BadRequestException('The tasks can only go to another sprint of the organization.');
				}
			}

			// The sprint's unfinished tasks, of every project: they are found by their sprint alone.
			const tasks = await taskRepository.find({
				where: { tenantId, organizationId, organizationSprintId: sprint.id },
				relations: { taskStatus: true }
			});
			const unfinished = tasks.filter((task) => !isTaskFinished(task));
			const movedTaskIds = unfinished.map((task) => task.id);

			if (movedTaskIds.length) {
				await taskRepository.update({ id: In(movedTaskIds), tenantId, organizationId }, {
					organizationSprintId: toSprint ? toSprint.id : null
				} as any);
				// The history needs a sprint on both ends, so a move to the backlog is not written there.
				if (toSprint) {
					await manager.getRepository(OrganizationSprintTaskHistory).save(
						movedTaskIds.map((taskId) => ({
							taskId,
							fromSprintId: sprint.id,
							toSprintId: toSprint.id,
							movedById: userId,
							reason: `Sprint "${sprint.name}" completed`,
							organizationId,
							tenantId
						}))
					);
				}
			}

			// The completed sprint leaves the active ones; the next one starts.
			await sprintRepository.update(
				{ id: sprint.id, tenantId, organizationId },
				{ status: OrganizationSprintStatusEnum.COMPLETED, isActive: false }
			);
			if (toSprint && toSprint.status !== OrganizationSprintStatusEnum.ACTIVE) {
				await sprintRepository.update(
					{ id: toSprint.id, tenantId, organizationId },
					{ status: OrganizationSprintStatusEnum.ACTIVE, isActive: true }
				);
			}

			const completed = await sprintRepository.findOne({ where: { id: sprint.id } });
			const target = toSprint ? await sprintRepository.findOne({ where: { id: toSprint.id } }) : null;

			this._activityLogService.logActivity<OrganizationSprint>(
				BaseEntityEnum.OrganizationSprint,
				ActionTypeEnum.Updated,
				ActorTypeEnum.User,
				sprint.id,
				sprint.name,
				completed,
				organizationId,
				tenantId,
				sprint,
				{ status: OrganizationSprintStatusEnum.COMPLETED, movedTaskIds, toSprintId: target?.id ?? null } as any
			);

			return { sprint: completed, toSprint: target, createdNextSprint, movedTaskIds };
		});
	}

	/**
	 * [GARD] The sprint's tasks and hours for the sprint board's head: how many tasks, finished and not (as completing
	 * the sprint counts them), their estimates, and the time logged on them within the sprint's dates. The tasks of
	 * every project count: they are found by their sprint alone, and each keeps its own project.
	 *
	 * @param id - The sprint.
	 * @param organizationId - Its organization.
	 */
	async summary(id: ID, organizationId: ID): Promise<IOrganizationSprintSummary> {
		const tenantId = RequestContext.currentTenantId();
		const sprint = await super.findOneByIdString(id, { where: { organizationId, tenantId } });
		const manager = this.typeOrmRepository.manager;

		const tasks = await manager.getRepository(Task).find({
			where: { tenantId, organizationId, organizationSprintId: sprint.id },
			relations: { taskStatus: true }
		});
		const finishedCount = tasks.filter((task) => isTaskFinished(task)).length;
		const estimateSeconds = tasks.reduce((sum, task) => sum + (Number(task.estimate) || 0), 0);

		// The time logged on the sprint's tasks, a slice of ids at a time.
		const ids = tasks.map((task) => task.id);
		const logs: Array<Pick<TimeLog, 'startedAt' | 'stoppedAt' | 'employeeId'>> = [];
		for (let at = 0; at < ids.length; at += 500) {
			logs.push(
				...(await manager.getRepository(TimeLog).find({
					select: { startedAt: true, stoppedAt: true, employeeId: true },
					where: { tenantId, organizationId, taskId: In(ids.slice(at, at + 500)) }
				}))
			);
		}

		// [GARD] The same time, per person: what the sprint board sets against each one's planned hours.
		const logsByEmployee = new Map<string, typeof logs>();
		for (const log of logs) {
			if (!log.employeeId) continue;
			const key = String(log.employeeId);
			logsByEmployee.set(key, [...(logsByEmployee.get(key) ?? []), log]);
		}
		const workedSecondsByEmployee: Record<string, number> = {};
		for (const [employeeId, own] of logsByEmployee) {
			workedSecondsByEmployee[employeeId] = workedSecondsWithin(own, sprint.startDate, sprint.endDate);
		}

		return {
			taskCount: tasks.length,
			finishedCount,
			unfinishedCount: tasks.length - finishedCount,
			estimateSeconds,
			workedSeconds: workedSecondsWithin(logs, sprint.startDate, sprint.endDate),
			workedSecondsByEmployee
		};
	}

	/**
	 * Delete sprint members by IDs.
	 *
	 * @param memberIds - Array of member IDs to delete
	 * @returns A promise that resolves when all deletions are complete
	 */
	async deleteMemberByIds(memberIds: ID[]): Promise<void> {
		// Map member IDs to deletion promises
		const deletePromises = memberIds.map((memberId) =>
			this.typeOrmOrganizationSprintEmployeeRepository.delete(memberId)
		);

		// Wait for all deletions to complete
		await Promise.all(deletePromises);
	}

	/**
	 * Updates an organization sprint by managing its members and their roles.
	 *
	 * @param organizationSprintId - ID of the organization sprint
	 * @param organizationId - ID of the organization
	 * @param employees - Array of employees to be assigned to the sprint
	 * @param managerIds - Array of employee IDs to be assigned as managers
	 * @param memberIds - Array of employee IDs to be assigned as members
	 * @returns Promise<void>
	 */
	async updateOrganizationSprintMembers(
		organizationSprintId: ID,
		organizationId: ID,
		employees: IEmployee[],
		managerIds: ID[],
		memberIds: ID[]
	): Promise<void> {
		const tenantId = RequestContext.currentTenantId();
		const membersToUpdate = new Set([...managerIds, ...memberIds].filter(Boolean));

		// Find the manager role.
		const managerRole = await this._roleService.findOneByWhereOptions({
			name: RolesEnum.MANAGER
		});

		// Fetch existing sprint members with their roles.
		const sprintMembers = await this.typeOrmOrganizationSprintEmployeeRepository.find({
			where: { tenantId, organizationId, organizationSprintId }
		});

		// Create a map of existing members for quick lookup
		const existingMemberMap = new Map(sprintMembers.map((member) => [member.employeeId, member]));

		// The members whose work ended are never listed (`former-employees.ts`), so the edit could not keep them:
		// they stay, and Back to Work restores them
		const working = await this._employeeService.findWorkingEmployeeIds(
			sprintMembers.map(({ employeeId }) => employeeId)
		);

		// Separate members into removed, updated and new members
		const removedMembers = sprintMembers.filter(
			(member) => !membersToUpdate.has(member.employeeId) && working.has(member.employeeId)
		);
		const updatedMembers = sprintMembers.filter((member) => membersToUpdate.has(member.employeeId));
		const newMembers = employees.filter((employee) => !existingMemberMap.has(employee.id));

		// 1. Remove members who are no longer assigned to the sprint
		if (removedMembers.length) {
			await this.deleteMemberByIds(removedMembers.map((member) => member.id));

			// Unsubscribe members who were unassigned from sprint
			try {
				await Promise.all(
					removedMembers.map(
						async (member) =>
							// `member.employee` is not loaded (it threw, swallowed below, and the removed member stayed
							// subscribed); `deleteForEmployee` reaches that member's row for a manager without
							// CHANGE_SELECTED_EMPLOYEE, whose own employee `delete()` would target instead.
							await this._entitySubscriptionService.deleteForEmployee({
								entity: BaseEntityEnum.OrganizationSprint,
								entityId: organizationSprintId,
								employeeId: member.employeeId,
								type: EntitySubscriptionTypeEnum.ASSIGNMENT,
								organizationId,
								tenantId
							})
					)
				);
			} catch (error) {}
		}

		// 2. Update roles for existing members where necessary.
		await Promise.all(
			updatedMembers.map(async (member) => {
				const isManager = managerIds.includes(member.employeeId);
				const newRole = isManager ? managerRole : null;

				// Only update if the role or the manager flag has changed. A manager taken off the managers
				// (`newRole` null) used to be skipped and kept the manager role, and `isManager` was never set.
				if ((newRole?.id ?? null) !== (member.roleId ?? null) || !!member.isManager !== isManager) {
					await this.typeOrmOrganizationSprintEmployeeRepository.update(member.id, {
						role: newRole,
						isManager
					});
				}
			})
		);

		// 3. Add new members to the sprint
		if (newMembers.length) {
			const newSprintMembers = newMembers.map(
				(employee) =>
					new OrganizationSprintEmployee({
						organizationSprintId,
						employeeId: employee.id,
						tenantId,
						organizationId,
						isManager: managerIds.includes(employee.id),
						roleId: managerIds.includes(employee.id) ? managerRole.id : null
					})
			);

			// Subscribe new assignees to the sprint
			try {
				await Promise.all(
					newMembers.map((member: IEmployee) =>
						this._eventBus.publish(
							new CreateEntitySubscriptionEvent({
								entity: BaseEntityEnum.OrganizationSprint,
								entityId: organizationSprintId,
								employeeId: member.id,
								type: EntitySubscriptionTypeEnum.ASSIGNMENT,
								organizationId,
								tenantId
							})
						)
					)
				);
			} catch (error) {}

			await this.typeOrmOrganizationSprintEmployeeRepository.save(newSprintMembers);
		}
	}
}

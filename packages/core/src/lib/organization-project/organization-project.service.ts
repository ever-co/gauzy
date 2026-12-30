import { EventBus } from '@nestjs/cqrs';
import { holderOfProjectKey, takenProjectKeys, uniqueProjectKey } from '../tasks/task-reference';
import {
	BadRequestException,
	HttpException,
	HttpStatus,
	Injectable,
	ConflictException,
	NotFoundException
} from '@nestjs/common';
import {
	Brackets,
	DeleteResult,
	EntityMetadata,
	FindOptionsSelect,
	FindOptionsWhere,
	ILike,
	In,
	IsNull,
	Not,
	SaveOptions,
	SelectQueryBuilder
} from 'typeorm';
import { EntityProperty, FilterQuery, raw } from '@mikro-orm/core';
import {
	ActionTypeEnum,
	BaseEntityEnum,
	ActorTypeEnum,
	ID,
	IEmployee,
	IOrganizationGithubRepository,
	IOrganizationProject,
	IOrganizationProjectCreateInput,
	IOrganizationProjectEditByEmployeeInput,
	IOrganizationProjectsFindInput,
	IOrganizationProjectUpdateInput,
	IPagination,
	PermissionsEnum,
	RolesEnum,
	EntitySubscriptionTypeEnum
} from '@gauzy/contracts';
import { getConfig } from '@gauzy/config';
import { CustomEmbeddedFieldConfig } from '@gauzy/common';
import { isNotEmpty } from '@gauzy/utils';
import { RelationsQueryDTO } from '../shared/dto';
import { BaseQueryDTO, TenantAwareCrudService } from '../core/crud';
import { IFindOneOptions } from '../core/crud/icrud.service';
import { archivedStates, withArchivedLinks, withArchivedScope } from '../core/crud/archived-scope';
import { sanitizeRichHtml } from '../core/html-sanitizer';
import { RequestContext } from '../core/context';
import { LegacyFindOneOptions, MultiORMEnum, parseFindOptionsRelations } from '../core/utils';
import { OrganizationProjectEmployee } from '../core/entities/internal';
import { FavoriteService } from '../core/decorators';
import { prepareSQLQuery as p } from './../database/database.helper';
import { RoleService } from '../role/role.service';
import { CreateEntitySubscriptionEvent } from '../entity-subscription/events';
import { EntitySubscriptionService } from '../entity-subscription/entity-subscription.service';
import { ActivityLogService } from '../activity-log/activity-log.service';
import { EmployeeService } from '../employee/employee.service';
import { EmployeeRecentVisitService } from '../employee-recent-visit/employee-recent-visit.service';
import { OrganizationProject } from './organization-project.entity';
import { syncedProjectsConditionsOf } from './synced-projects-where';
import { OrganizationProjectChangedEvent } from './events/organization-project-changed.event';
import {
	IProjectChange,
	projectArchiveChangeOf,
	projectChangesOf,
	projectMemberAddedEvents
} from './project-notifications';
import { actorDisplayName } from '../entity-subscription/fan-out/follower-fan-out.service';
import { TypeOrmEmployeeRepository } from '../employee/repository/type-orm-employee.repository';
import { TypeOrmOrganizationProjectRepository } from './repository/type-orm-organization-project.repository';
import { MikroOrmOrganizationProjectRepository } from './repository/mikro-orm-organization-project.repository';
import { TypeOrmOrganizationProjectEmployeeRepository } from './repository/type-orm-organization-project-employee.repository';
import {
	IProjectWithMemberships,
	hiddenProjectIdsOf,
	whereWithoutHiddenProjects
} from './organization-project-visibility';

/** A project or team membership, as a read answers it under either ORM. */
type IMembership = { employeeId?: ID; employee?: { id?: ID } | ID };

/**
 * The employee of a membership. TypeORM answers its `employeeId` column; MikroORM maps that column through the
 * `employee` relation and leaves `employeeId` unset on a loaded row, so the relation is read too — the employee
 * when it was loaded, or its key as a serialized reference.
 */
function memberEmployeeId(member: IMembership): ID | undefined {
	const employee = member?.employee;
	return member?.employeeId ?? (typeof employee === 'string' ? employee : employee?.id);
}

/** How many times a create chooses its automatic task key again after a concurrent create took it. */
const AUTOMATIC_KEY_ATTEMPTS = 5;

@FavoriteService(BaseEntityEnum.OrganizationProject)
@Injectable()
export class OrganizationProjectService extends TenantAwareCrudService<OrganizationProject> {
	constructor(
		readonly typeOrmOrganizationProjectRepository: TypeOrmOrganizationProjectRepository,
		readonly mikroOrmOrganizationProjectRepository: MikroOrmOrganizationProjectRepository,
		readonly typeOrmOrganizationProjectEmployeeRepository: TypeOrmOrganizationProjectEmployeeRepository,
		readonly typeOrmEmployeeRepository: TypeOrmEmployeeRepository,
		private readonly _eventBus: EventBus,
		private readonly _roleService: RoleService,
		private readonly _employeeService: EmployeeService,
		private readonly _entitySubscriptionService: EntitySubscriptionService,
		private readonly _activityLogService: ActivityLogService,
		private readonly _employeeRecentVisitService: EmployeeRecentVisitService
	) {
		super(typeOrmOrganizationProjectRepository, mikroOrmOrganizationProjectRepository);
	}

	/**
	 * Creates an organization project based on the provided input.
	 * @param input - Input data for creating the organization project.
	 * @returns A Promise resolving to the created organization project.
	 */
	async create(input: IOrganizationProjectCreateInput): Promise<IOrganizationProject> {
		await this.assertMayChangeNamedRow(input as { id?: ID }, [
			PermissionsEnum.ALL_ORG_EDIT,
			PermissionsEnum.ORG_PROJECT_EDIT
		]);

		// Sanitize the rich-text description HTML through the shared server-side allowlist.
		if (typeof input.description === 'string') {
			input.description = sanitizeRichHtml(input.description);
		}
		const tenantId = RequestContext.currentTenantId() ?? input.tenantId;
		const employeeId = RequestContext.currentEmployeeId();
		const currentRoleId = RequestContext.currentRoleId();

		// Destructure the input data
		// The client rate is written through the project rate route only, which checks who may set it
		const { tags = [], memberIds = [], managerIds = [], organizationId, billRateValue: _rate, ...entity } = input;
		// A project created without a key gets the first letters of its name, unique in the organization (editable
		// later); an explicit `taskKey: null` keeps it without one.
		let automaticKey = false;
		if (!('taskKey' in entity) || entity.taskKey === undefined) {
			const proposed = await this.proposeTaskKey(entity.name, { tenantId, organizationId });
			if (proposed) {
				entity.taskKey = proposed;
				automaticKey = true;
			}
		}
		// The organization the project is created in, in either form the input may state it
		const keyScope = organizationId ?? (input as { organization?: { id?: ID } }).organization?.id;
		await this.prepareTaskKey(entity, { tenantId, organizationId: keyScope });
		void _rate;

		try {
			// If the employee creates the project, default add as a manager
			try {
				// Check if the current role is EMPLOYEE
				await this._roleService.findOneByIdString(currentRoleId, {
					where: { name: RolesEnum.EMPLOYEE }
				});

				// Add the current employee to the managerIds if they have the EMPLOYEE role and are not already included
				if (!managerIds.includes(employeeId)) {
					// If not included, add the employeeId to the managerIds array
					managerIds.push(employeeId);
				}
			} catch (error) {}

			// Combine memberIds and managerIds into a single array
			const employeeIds = [...memberIds, ...managerIds].filter(Boolean);

			// Retrieves a collection of employees based on specified criteria.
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

			// `isManager` lets a project manager act for the project's members (ManagedEmployeeService: their
			// time-tracking statistics and activity; the tracked-data guard). Only a caller who may already act for
			// every employee hands that on, as for teams (ever-co/ever-gauzy#11197). An employee, who picks the
			// members of a project they create and is made its manager above, gets the MANAGER role without the
			// flag; the role alone still lets them edit the project (`isManagerOfProject`).
			const flagsManagers = RequestContext.hasPermission(PermissionsEnum.CHANGE_SELECTED_EMPLOYEE);

			// Use destructuring to directly extract 'id' from 'employee'
			const members = employees.map(({ id: employeeId }) => {
				// If the employee is a manager, assign the existing manager with the latest assignedAt date
				const isManager = managerIdsSet.has(employeeId);
				const assignedAt = new Date();

				return new OrganizationProjectEmployee({
					employeeId,
					organizationId,
					tenantId,
					isManager: flagsManagers && isManager,
					assignedAt,
					role: isManager ? managerRole : null
				});
			});

			// Create the organization project with the prepared members. A key this create chose itself that a concurrent
			// create took first is chosen again (a few times); a key the caller chose is refused as taken.
			let project!: IOrganizationProject;
			for (let attempt = 1; ; attempt += 1) {
				try {
					project = await super.create({
						...entity,
						members,
						tags,
						organizationId,
						tenantId
					});
					break;
				} catch (error) {
					if (!automaticKey || attempt >= AUTOMATIC_KEY_ATTEMPTS || !isProjectKeyConflict(error)) throw error;
					const lost = entity.taskKey;
					const next = await this.proposeTaskKey(entity.name, { tenantId, organizationId }, [lost]);
					entity.taskKey = next ?? null;
					if (!next) automaticKey = false;
				}
			}

			// Subscribe creator and assignees to the project
			try {
				await Promise.all(
					employees.map(({ id }: IEmployee) =>
						this._eventBus.publish(
							new CreateEntitySubscriptionEvent({
								entity: BaseEntityEnum.OrganizationProject,
								entityId: project.id,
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
			} catch (error) {
				console.error('Error subscribing creators and assignees to the project:', error);
			}

			// Tell the members they were added (not the creator, about themselves)
			notifyAddedMembers(
				this._eventBus,
				{ id: project.id, name: project.name, organizationId, tenantId },
				employees.map(({ id }) => id)
			);

			// Generate the activity log
			this._activityLogService.logActivity<OrganizationProject>(
				BaseEntityEnum.OrganizationProject,
				ActionTypeEnum.Created,
				ActorTypeEnum.User,
				project.id,
				project.name,
				project,
				organizationId,
				tenantId
			);

			// Return the created project
			return project;
		} catch (error) {
			// Handle errors and return an appropriate error response
			if (error instanceof ConflictException) {
				throw error;
			}
			if (isProjectKeyConflict(error)) {
				throw new ConflictException('PROJECT_KEY_TAKEN: another project of the organization holds that key.');
			}
			throw new HttpException(`Failed to create organization project: ${error.message}`, HttpStatus.BAD_REQUEST);
		}
	}

	/**
	 * Update an organization project.
	 *
	 * @param id - The ID of the organization project to be updated.
	 * @param input - The updated information for the organization project.
	 * @returns A Promise resolving to the updated organization project.
	 */
	async update(id: ID, input: IOrganizationProjectUpdateInput): Promise<IOrganizationProject> {
		// Sanitize the rich-text description HTML through the shared server-side allowlist.
		if (typeof input.description === 'string') {
			input.description = sanitizeRichHtml(input.description);
		}
		const tenantId = RequestContext.currentTenantId() ?? input.tenantId;
		// `members` is never saved from the input: the relation cascades, so a membership row stated in the body
		// (`{ id, isManager: true }`) was written as given and raised the flag `updateOrganizationProjectMembers`
		// gates. The members change through `memberIds` / `managerIds` alone.
		const { memberIds, managerIds, organizationId, members: _members, billRateValue: _rate, ...entity } = input;
		void _members;
		void _rate;
		// A project kept private from the caller is not there for them, as for a read
		await this.assertProjectVisible(id);
		// A rate in the body is never saved here, so the activity log does not record it as changed either
		const { billRateValue: _discardedRate, ...loggedInput } = input;
		void _discardedRate;

		const organizationProject = await super.findOneByIdString(id, {
			where: { organizationId, tenantId },
			relations: { image: true, members: true, organizationContact: true, tags: true, teams: true }
		});
		await this.prepareTaskKey(entity, { tenantId, organizationId, existing: organizationProject });

		try {
			// Retrieve members and managers IDs
			// Combine memberIds and managerIds into a single array
			if (Array.isArray(managerIds) || Array.isArray(memberIds)) {
				const employeeIds = [...memberIds, ...managerIds].filter(Boolean);

				// Retrieves a collection of employees based on specified criteria.
				const projectMembers = await this._employeeService.findActiveEmployeesByEmployeeIds(
					employeeIds,
					organizationId,
					tenantId
				);

				await this.updateOrganizationProjectMembers(
					id,
					organizationId,
					tenantId,
					projectMembers,
					managerIds,
					memberIds,
					organizationProject.name
				);
			}
			// Update nested entity (Organization Project Members)

			const { id: organizationProjectId } = organizationProject;

			// A client edits the teams from a list that offers no archived team: the archived teams the project is
			// linked to are kept, or the save would unlink them
			if (Array.isArray(entity.teams)) {
				entity.teams = withArchivedLinks(entity.teams, organizationProject.teams);
			}

			// Update the organization project with the prepared members
			const updatedProject = await super.create({
				...entity,
				organizationId,
				tenantId,
				id: organizationProjectId
			});

			// Generate the activity log
			this._activityLogService.logActivity<OrganizationProject>(
				BaseEntityEnum.OrganizationProject,
				ActionTypeEnum.Updated,
				ActorTypeEnum.User,
				updatedProject.id,
				updatedProject.name,
				updatedProject,
				organizationId,
				tenantId,
				organizationProject,
				loggedInput
			);

			// Tell the members when the project's state or dates changed, or when the body archived it or brought it
			// back (as the archive routes tell them)
			const requestedArchive = (entity as Record<string, unknown>)['isArchived'];
			const archiveChange =
				typeof requestedArchive === 'boolean'
					? projectArchiveChangeOf(!!organizationProject.isArchived, requestedArchive)
					: null;
			this.publishProjectChanges(
				{
					id: organizationProjectId,
					name: updatedProject.name ?? organizationProject.name,
					organizationId,
					tenantId
				},
				[
					...projectChangesOf(organizationProject, entity as Record<string, unknown>),
					...(archiveChange ? [archiveChange] : [])
				]
			);

			return updatedProject;
		} catch (error) {
			// Handle errors and return an appropriate error response
			if (error instanceof ConflictException) {
				throw error;
			}
			if (isProjectKeyConflict(error)) {
				throw new ConflictException('PROJECT_KEY_TAKEN: another project of the organization holds that key.');
			}
			throw new HttpException(`Failed to update organization project: ${error.message}`, HttpStatus.BAD_REQUEST);
		}
	}

	/**
	 * Find an organization project by ID.
	 *
	 * @param id - The ID of the organization project to find.
	 * @param options - The options for finding the organization project.
	 * @returns A promise that resolves with the organization project.
	 */
	async findById(id: ID, options?: RelationsQueryDTO): Promise<OrganizationProject> {
		try {
			// A project kept private from the caller is answered as one that does not exist
			await this.assertProjectVisible(id);
			const organizationProject = await this.findOneByIdString(id, options);
			await this.withoutFormerEmployees([organizationProject]);

			// Register the last visited at date for the current employee
			try {
				await this._employeeRecentVisitService.emitSaveEmployeeRecentVisitEvent<OrganizationProject>(
					BaseEntityEnum.OrganizationProject,
					organizationProject.id,
					organizationProject,
					organizationProject.organizationId,
					organizationProject.tenantId ?? RequestContext.currentTenantId()
				);
			} catch (error) {
				console.error('[Project] Error emitting employee recent visit event:', error);
			}

			return organizationProject;
		} catch (error) {
			throw new HttpException(`Failed to find organization project: ${error.message}`, HttpStatus.BAD_REQUEST);
		}
	}

	/**
	 * Delete project members by IDs.
	 *
	 * @param memberIds - Array of member IDs to delete
	 * @returns A promise that resolves when all deletions are complete
	 */
	async deleteMemberByIds(memberIds: ID[]): Promise<void> {
		// Map member IDs to deletion promises
		const deletePromises = memberIds.map((memberId: ID) =>
			this.typeOrmOrganizationProjectEmployeeRepository.delete(memberId)
		);

		// Wait for all deletions to complete
		await Promise.all(deletePromises);
	}

	/**
	 * Updates an organization project by managing its members and their roles.
	 *
	 * @param organizationProjectId - ID of the organization project
	 * @param organizationId - ID of the organization
	 * @param employees - Array of employees to be assigned to the project
	 * @param managerIds - Array of employee IDs to be assigned as managers
	 * @param memberIds - Array of employee IDs to be assigned as members
	 * @param projectName - The project's name, which tells the new members where they were added
	 * @returns Promise<void>
	 */
	async updateOrganizationProjectMembers(
		organizationProjectId: ID,
		organizationId: ID,
		tenantId: ID,
		employees: IEmployee[],
		managerIds: ID[],
		memberIds: ID[],
		projectName?: string
	): Promise<void> {
		const membersToUpdate = new Set([...managerIds, ...memberIds].filter(Boolean));

		// `isManager` lets a project manager act for the project's members (ManagedEmployeeService). Only a caller
		// who may already act for every employee sets it, on a new manager or on an existing member, and repairs a
		// manager row that lacks it. Anyone else who edits the members (a project manager, through
		// ProjectManagerOrPermissionGuard) changes the MANAGER role only: the flag is never raised by them, and is
		// cleared when the role is taken away, as teams do (ever-co/ever-gauzy#11197).
		const flagsManagers = RequestContext.hasPermission(PermissionsEnum.CHANGE_SELECTED_EMPLOYEE);

		// Find the manager role
		const managerRole = await this._roleService.findOneByWhereOptions({
			name: RolesEnum.MANAGER
		});

		// Fetch existing project members with their roles
		const projectMembers = await this.typeOrmOrganizationProjectEmployeeRepository.find({
			where: { tenantId, organizationId, organizationProjectId }
		});

		// Create a map of existing members for quick lookup
		const existingMemberMap = new Map(projectMembers.map((member) => [member.employeeId, member]));

		// The members whose work ended are never listed (`withoutFormerEmployees`), so an edit never sends them back:
		// their rows are kept rather than removed, and Back to Work restores them to the project.
		const workingEmployeeIds = await this.findWorkingEmployeeIds(
			projectMembers.map(({ employeeId }) => employeeId)
		);

		// Separate members into removed, updated, and new members
		const removedMembers = projectMembers.filter(
			(member) => !membersToUpdate.has(member.employeeId) && workingEmployeeIds.has(member.employeeId)
		);
		const updatedMembers = projectMembers.filter((member) => membersToUpdate.has(member.employeeId));
		const newMembers = employees.filter((employee) => !existingMemberMap.has(employee.id));

		// 1. Remove members who are no longer assigned to the project
		if (removedMembers.length) {
			await this.deleteMemberByIds(removedMembers.map((member) => member.id));

			// Unsubscribe members who were unassigned from project
			try {
				await Promise.all(
					removedMembers.map(
						async (member) =>
							// `member.employee` is not loaded (it threw, swallowed below, and the removed member stayed
							// subscribed); `deleteForEmployee` reaches that member's row for a manager without
							// CHANGE_SELECTED_EMPLOYEE, whose own employee `delete()` would target instead.
							await this._entitySubscriptionService.deleteForEmployee({
								entity: BaseEntityEnum.OrganizationProject,
								entityId: organizationProjectId,
								employeeId: member.employeeId,
								type: EntitySubscriptionTypeEnum.ASSIGNMENT,
								organizationId,
								tenantId
							})
					)
				);
			} catch (error) {
				console.error('Error unsubscribing members from the project:', error);
			}
		}

		// 2. Update roles for existing members where necessary
		await Promise.all(
			updatedMembers.map(async (member) => {
				const isManager = managerIds.includes(member.employeeId);
				const newRole = isManager ? managerRole : null;
				// Without CHANGE_SELECTED_EMPLOYEE a manager keeps the flag they already have, and a member gets none
				const flag = flagsManagers ? isManager : isManager && !!member.isManager;

				// Only update if the role or the manager flag has changed
				if ((newRole?.id ?? null) !== (member.roleId ?? null) || !!member.isManager !== flag) {
					await this.typeOrmOrganizationProjectEmployeeRepository.update(member.id, {
						role: newRole,
						isManager: flag
					});
				}
			})
		);

		// 3. Add new members to the project
		if (newMembers.length) {
			const newProjectMembers = newMembers.map(
				(employee) =>
					new OrganizationProjectEmployee({
						organizationProjectId,
						employeeId: employee.id,
						tenantId,
						organizationId,
						isManager: flagsManagers && managerIds.includes(employee.id),
						roleId: managerIds.includes(employee.id) ? managerRole.id : null
					})
			);

			// Subscribe new assignees to the project
			try {
				await Promise.all(
					newMembers.map((member: IEmployee) =>
						this._eventBus.publish(
							new CreateEntitySubscriptionEvent({
								entity: BaseEntityEnum.OrganizationProject,
								entityId: organizationProjectId,
								employeeId: member.id,
								type: EntitySubscriptionTypeEnum.ASSIGNMENT,
								organizationId,
								tenantId
							})
						)
					)
				);
			} catch (error) {}

			await this.typeOrmOrganizationProjectEmployeeRepository.save(newProjectMembers);

			// Tell the new members they were added (not the editor, about themselves)
			notifyAddedMembers(
				this._eventBus,
				{ id: organizationProjectId, name: projectName, organizationId, tenantId },
				newMembers.map(({ id }) => id)
			);
		}
	}

	/**
	 * Finds projects assigned to a specific employee based on the provided options.
	 *
	 * @param employeeId - The ID of the employee to find projects for.
	 * @param input - Filter options for finding organization projects.
	 * @returns A promise that resolves with a list of projects assigned to the employee.
	 */
	async findByEmployee(employeeId: ID, input: IOrganizationProjectsFindInput): Promise<IOrganizationProject[]> {
		// Builds its own query, so the check in the CRUD read methods never runs: assert the
		// sensitive-relation table on the client-supplied relations before anything is loaded.
		this.assertRelationsPermitted(input);

		const tenantId = RequestContext.currentTenantId() ?? input.tenantId; // Use the current tenant ID or fallback to input tenantId
		const { organizationId, organizationContactId, organizationTeamId, relations = [] } = input;
		// The employee's projects that are not archived, unless the caller states `isArchived` (see archivedStates)
		const isArchived = archivedStates(input?.isArchived);
		// The private projects the caller may not see stay out, another employee's included (see hiddenProjectIds)
		const hiddenProjectIds = await this.hiddenProjectIds();

		switch (this.ormType) {
			case MultiORMEnum.MikroORM: {
				const where: any = {
					tenantId,
					organizationId,
					members: { employeeId },
					isArchived: { $in: isArchived }
				};
				if (isNotEmpty(organizationContactId)) {
					where.organizationContactId = organizationContactId;
				}
				if (isNotEmpty(organizationTeamId)) {
					where.teams = { id: organizationTeamId };
				}
				if (hiddenProjectIds.length) {
					where.id = { $nin: hiddenProjectIds };
				}
				const items = await this.mikroOrmRepository.find(where, {
					populate: relations as any[]
				});
				return this.withoutFormerEmployees(items.map((e) => this.serialize(e)) as IOrganizationProject[]);
			}
			case MultiORMEnum.TypeORM:
			default: {
				// Create a query to fetch organization projects
				const query = this.typeOrmRepository.createQueryBuilder(this.tableName);
				query.setFindOptions({
					select: {
						id: true,
						name: true,
						imageUrl: true,
						currency: true,
						billing: true,
						public: true,
						owner: true,
						taskListType: true
					},
					relations: parseFindOptionsRelations(relations)
				});
				query
					.innerJoin(`${query.alias}.members`, 'project_members')
					.leftJoin(`${query.alias}.teams`, 'project_team');
				query
					.where(`project_members.employeeId = :employeeId`, { employeeId })
					.andWhere(p(`"${query.alias}"."tenantId" = :tenantId`), { tenantId })
					.andWhere(p(`"${query.alias}"."organizationId" = :organizationId`), { organizationId })
					.andWhere(p(`"${query.alias}"."isArchived" IN (:...isArchived)`), { isArchived });

				// Apply additional filters if organizationContactId is provided
				if (isNotEmpty(organizationContactId)) {
					query.andWhere(p(`"${query.alias}"."organizationContactId" = :organizationContactId`), {
						organizationContactId
					});
				}

				// Apply additional filters if organizationTeamId is provided
				if (isNotEmpty(organizationTeamId)) {
					query.andWhere(`project_team.id = :organizationTeamId`, { organizationTeamId });
				}

				if (hiddenProjectIds.length) {
					query.andWhere(p(`"${query.alias}"."id" NOT IN (:...hiddenProjectIds)`), { hiddenProjectIds });
				}

				// Get the results
				return this.withoutFormerEmployees(await query.getMany());
			}
		}
	}

	/**
	 * Overrides the organization project find all method to handle special cases.
	 *
	 * @param options - Pagination parameters with optional filters.
	 * @returns A promise that resolves with the paginated result of organization projects.
	 */
	public async findAll(options?: BaseQueryDTO<OrganizationProject>): Promise<IPagination<OrganizationProject>> {
		// Check and handle the case where `organizationContactId` is explicitly set to 'null'
		if (options?.where?.organizationContactId === 'null') {
			options.where.organizationContactId = IsNull();
		}

		// Call the parent class's findAll method with the modified options, on the projects that are not archived
		// unless the caller states `isArchived`
		const hidden = await this.hiddenProjectIds();
		const result = await super.findAll({
			...options,
			where: whereWithoutHiddenProjects(withArchivedScope(options?.where), hidden, this.ormType)
		});
		await this.withoutFormerEmployees(result.items);
		return result;
	}

	/**
	 * Overrides the organization project pagination method to handle filtering by tags.
	 *
	 * @param options - Pagination parameters with optional filters.
	 * @returns A promise that resolves with the paginated result of organization projects.
	 */
	public async pagination(options?: BaseQueryDTO<OrganizationProject>): Promise<IPagination<OrganizationProject>> {
		// Check if there is a `where` clause and handle the `tags` filter
		if (options?.where?.tags) {
			options.where.tags = {
				id: In(options.where.tags as string[])
			};
		}

		if (options?.where?.name) {
			options.where.name = ILike(`%${options.where.name}%`);
		}

		// Call the parent class's paginate method with the modified options, on the projects that are not archived
		// unless the caller states `isArchived` (the Projects page's "Include Archived" states both)
		const hidden = await this.hiddenProjectIds();
		const result = await super.paginate({
			...options,
			where: whereWithoutHiddenProjects(withArchivedScope(options?.where), hidden, this.ormType)
		});
		await this.withoutFormerEmployees(result.items);
		return result;
	}

	/**
	 * Counts the projects that are not archived, unless the caller states `isArchived`: an archived project is
	 * counted nowhere it is not listed.
	 *
	 * @param options - The caller's `where`.
	 * @returns The number of projects.
	 */
	public async countBy(options?: FindOptionsWhere<OrganizationProject>): Promise<number> {
		const hidden = await this.hiddenProjectIds();
		return super.countBy(
			whereWithoutHiddenProjects(
				withArchivedScope(options),
				hidden,
				this.ormType
			) as FindOptionsWhere<OrganizationProject>
		);
	}

	/**
	 * Deletes a project. One kept private from the caller is answered as one that does not exist.
	 *
	 * @param criteria - The project's id, or the conditions of the delete.
	 * @param options - Further conditions.
	 * @returns The result of the delete.
	 */
	public async delete(
		criteria: string | FindOptionsWhere<OrganizationProject>,
		options?: LegacyFindOneOptions<OrganizationProject>
	): Promise<DeleteResult> {
		if (typeof criteria === 'string') {
			await this.assertProjectVisible(criteria);
		}
		return super.delete(criteria, options);
	}

	/**
	 * Withdraws (soft-deletes) a project (`DELETE /organization-projects/:id/soft`, `softDeleteOrganizationProject`).
	 * One kept private from the caller is answered as one that does not exist.
	 *
	 * @param id - The project.
	 * @param options - Find options, passed to the base method unchanged.
	 * @param saveOptions - Save options, passed to the base method unchanged.
	 * @returns The withdrawn project.
	 */
	public async softRemove(
		id: ID,
		options?: IFindOneOptions<OrganizationProject>,
		saveOptions?: SaveOptions
	): Promise<OrganizationProject> {
		await this.assertProjectVisible(id);
		return super.softRemove(id, options, saveOptions);
	}

	/**
	 * Restores a withdrawn project (`PUT /organization-projects/:id/recover`, `recoverOrganizationProject`). One kept
	 * private from the caller is answered as one that does not exist; the check reads withdrawn projects too, since
	 * the project to restore is one.
	 *
	 * @param id - The project.
	 * @param options - Find options, passed to the base method unchanged.
	 * @param saveOptions - Save options, passed to the base method unchanged.
	 * @returns The restored project.
	 */
	public async softRecover(
		id: ID,
		options?: IFindOneOptions<OrganizationProject>,
		saveOptions?: SaveOptions
	): Promise<OrganizationProject> {
		await this.assertProjectVisible(id, { withDeleted: true });
		return super.softRecover(id, options, saveOptions);
	}

	/**
	 * The projects the caller may not see.
	 *
	 * Where an organization keeps its private projects private (`enforcePrivateProjects`), a project stated private
	 * (`public` false; unset reads as public) is kept to its members and managers and to those who hold
	 * `ACCESS_PRIVATE_PROJECTS`. Nothing is hidden from a caller who holds it, nor in a request without a user (a job, a
	 * public route), nor where no organization of the tenant has the setting on: the reads then run as they did before
	 * the setting.
	 *
	 * @returns The ids of the projects to leave out of the caller's reads.
	 */
	async hiddenProjectIds(options: { withDeleted?: boolean } = {}): Promise<ID[]> {
		const read = await this.readPrivateProjects({ withDeleted: options.withDeleted, withNames: false });
		if (!read) {
			return [];
		}
		return hiddenProjectIdsOf(read.privateProjects, read.employeeId);
	}

	/** Whether a name is a column or a relation of a project. */
	isProjectProperty(name: string): boolean {
		const { metadata } = this.typeOrmRepository;
		return metadata.hasRelationWithPropertyPath(name) || !!metadata.findColumnWithPropertyPathStrict(name);
	}

	/**
	 * The projects the caller may not see (see {@link hiddenProjectIds}), each with its name: the records that name
	 * one of them answer it as its id and `projectHidden`, and the history of a time entry, which quotes the name of
	 * its project, is read without it. A withdrawn (soft-deleted) private project is among them: the history of its
	 * entries still names it.
	 *
	 * @returns The hidden projects, by id, with their names; none where nothing is hidden.
	 */
	async hiddenProjects(): Promise<Map<ID, string>> {
		const hidden = new Map<ID, string>();
		const read = await this.readPrivateProjects({ withDeleted: true, withNames: true });
		if (!read) {
			return hidden;
		}
		const hiddenIds = new Set(hiddenProjectIdsOf(read.privateProjects, read.employeeId));
		for (const project of read.privateProjects) {
			if (hiddenIds.has(project.id)) {
				hidden.set(project.id, project.name ?? '');
			}
		}
		return hidden;
	}

	/**
	 * The private projects of the organizations that keep them private, with their memberships, and the caller's
	 * employee: what the visibility rule reads. None where nothing can be hidden from the caller: no user (a job, a
	 * public route), no tenant, or `ACCESS_PRIVATE_PROJECTS` held.
	 */
	private async readPrivateProjects(options: {
		withDeleted?: boolean;
		withNames: boolean;
	}): Promise<{ privateProjects: Array<IProjectWithMemberships & { name?: string }>; employeeId: ID | null } | null> {
		const user = RequestContext.currentUser();
		const tenantId = RequestContext.currentTenantId();
		if (!user || !tenantId || RequestContext.hasPermission(PermissionsEnum.ACCESS_PRIVATE_PROJECTS)) {
			return null;
		}
		// `currentEmployeeId()` answers null for a CHANGE_SELECTED_EMPLOYEE holder: their own employee is read off the
		// user, so a manager who may act for others still sees the projects they belong to.
		const employeeId = RequestContext.currentEmployeeId() ?? user.employeeId ?? null;
		const where = { tenantId, public: false, organization: { enforcePrivateProjects: true } };

		// Read through TypeORM under either ORM, as the task-key reads of this service are: a MikroORM membership
		// leaves `employeeId` unset (the column is mapped through `employee`), and `serialize()` drops the unloaded
		// `employee` reference, so a MikroORM read could not name any member and hid every private project from its
		// own members. TypeORM answers the `employeeId` column itself.
		const select: FindOptionsSelect<OrganizationProject> = { id: true, members: { id: true, employeeId: true } };
		if (options.withNames) {
			select.name = true;
		}
		const privateProjects = await this.typeOrmRepository.find({
			select,
			where: where as FindOptionsWhere<OrganizationProject>,
			relations: { members: true },
			// A withdrawn (soft-deleted) project is read too where the caller is about to restore it
			...(options.withDeleted ? { withDeleted: true } : {})
		});
		return { privateProjects, employeeId };
	}

	/**
	 * Refuses a project the caller may not see (see {@link hiddenProjectIds}) as one that does not exist.
	 *
	 * @param id - The project.
	 * @param options - `withDeleted` reads withdrawn (soft-deleted) projects too, for a restore.
	 * @throws NotFoundException when the project is kept private from the caller.
	 */
	private async assertProjectVisible(id: ID, options: { withDeleted?: boolean } = {}): Promise<void> {
		if ((await this.hiddenProjectIds(options)).includes(id)) {
			throw new NotFoundException('The requested record was not found');
		}
	}

	/**
	 * Archives a project, or brings an archived one back.
	 *
	 * An archived project is one the organization finished with. It keeps everything it holds — members, tasks,
	 * time logged — and stays readable by its id, but no list offers it unless the caller asks for archived
	 * projects (`archivedStates`): not the pickers, the timers, the dashboards. Deleting a project is still there,
	 * for one created by mistake.
	 *
	 * @param id - The project.
	 * @param isArchived - `true` to archive it, `false` to bring it back.
	 * @returns The project, in its new state.
	 */
	async setArchived(id: ID, isArchived: boolean): Promise<IOrganizationProject> {
		await this.assertProjectVisible(id);
		const project = await this.findOneByIdString(id);
		const { organizationId, tenantId } = project;

		// The two archive columns alone: a save of the whole row would run its update hooks over every column
		const archive = { isArchived, archivedAt: isArchived ? new Date() : null };
		await super.update(project.id, archive);
		const updated = { ...project, ...archive };

		this._activityLogService.logActivity<OrganizationProject>(
			BaseEntityEnum.OrganizationProject,
			ActionTypeEnum.Updated,
			ActorTypeEnum.User,
			project.id,
			project.name,
			updated,
			organizationId,
			tenantId,
			project,
			{ isArchived }
		);

		// Tell the members the project was archived, or brought back
		const archiveChange = projectArchiveChangeOf(!!project.isArchived, isArchived);
		this.publishProjectChanges(
			{ id: project.id, name: project.name, organizationId, tenantId },
			archiveChange ? [archiveChange] : []
		);

		return updated;
	}

	/**
	 * Leaves out of the projects' member lists, and of the member lists of their teams, the employees who no longer
	 * work in the organization.
	 *
	 * "End Work" deactivates and archives an employee but keeps their memberships, so that "Back to Work" restores
	 * them. Until then they are not listed: not among a project's members or managers, nor in its edit form, whose
	 * employee picker offers working employees only and so could not take them off. Their memberships are kept
	 * when the project is edited (`updateOrganizationProjectMembers`), and `membersCount` leaves them out too.
	 *
	 * @param projects - The projects read, changed in place. A project read without its members is left as it is.
	 * @returns The same projects.
	 */
	private async withoutFormerEmployees<T extends IOrganizationProject>(projects: T[]): Promise<T[]> {
		const memberLists = (projects ?? [])
			.filter(Boolean)
			.flatMap((project) => [project.members, ...(project.teams ?? []).map((team) => team?.members)])
			.filter(Array.isArray);
		if (!memberLists.length) {
			return projects;
		}

		const workingEmployeeIds = await this.findWorkingEmployeeIds(memberLists.flat().map(memberEmployeeId));
		// A member whose employee cannot be named is kept: only an employee known not to work is left out
		const isWorking = (member: IMembership) => {
			const employeeId = memberEmployeeId(member);
			return !employeeId || workingEmployeeIds.has(employeeId);
		};

		for (const project of projects.filter(Boolean)) {
			if (Array.isArray(project.members)) {
				project.members = project.members.filter(isWorking);
			}
			for (const team of project.teams ?? []) {
				if (Array.isArray(team?.members)) {
					team.members = team.members.filter(isWorking);
				}
			}
		}
		return projects;
	}

	/**
	 * The employees, among the given ones, who still work in the organization: active and not archived. End Work
	 * sets both flags (EmployeeSubscriber); a deleted employee is not found.
	 *
	 * @param employeeIds - The employees to look up; empty values are ignored.
	 * @returns The IDs of the working employees.
	 */
	private async findWorkingEmployeeIds(employeeIds: ID[]): Promise<Set<ID>> {
		const ids = [...new Set(employeeIds.filter(Boolean))];
		if (!ids.length) {
			return new Set();
		}

		const employees = await this._employeeService.find({
			where: { id: In(ids), isActive: true, isArchived: false }
		});
		return new Set(employees.map(({ id }) => id));
	}

	/**
	 * Get organization projects associated with a specific repository.
	 *
	 * @param repositoryId - The ID of the repository.
	 * @param options - An object containing organization, tenant, and integration information.
	 * @returns A Promise that resolves to an array of organization projects.
	 */
	public async getProjectsByGithubRepository(
		repositoryId: IOrganizationGithubRepository['repositoryId'],
		options: { organizationId: ID; tenantId: ID; integrationId: ID; projectId?: ID }
	): Promise<IOrganizationProject[]> {
		try {
			const tenantId = RequestContext.currentTenantId() || options.tenantId;
			const { organizationId, projectId, integrationId } = options;

			// Attempt to retrieve the organization projects by the provided parameters.
			const projects = await this.find({
				where: {
					...(projectId ? { id: projectId } : {}),
					organizationId,
					tenantId,
					customFields: {
						repository: {
							repositoryId,
							integrationId,
							organizationId,
							tenantId,
							isActive: true,
							isArchived: false,
							hasSyncEnabled: true
						}
					},
					isActive: true,
					isArchived: false
				}
			});

			// Return the projects
			return projects;
		} catch (error) {
			return [];
		}
	}

	/**
	 * Adds custom joins and selects based on the presence of custom fields.
	 *
	 * @param query - The TypeORM query builder instance.
	 * @param customFields - The array of custom fields.
	 * @returns The modified query builder instance.
	 */
	addCustomFieldJoins<T>(
		query: SelectQueryBuilder<T>,
		customFields: CustomEmbeddedFieldConfig[]
	): SelectQueryBuilder<T> {
		const hasRepositoryField = customFields.some((field: CustomEmbeddedFieldConfig) => field.name === 'repository');

		if (hasRepositoryField) {
			// Join with the `Repository` entity and left join with `Issue` entity
			query.innerJoinAndSelect(`${query.alias}.customFields.repository`, 'repository');
			query.leftJoin('repository.issues', 'issue');

			// Select and count issues, and group the result by project and repository
			query.addSelect('COUNT(issue.id)', 'issueCount');
			query.groupBy(`${query.alias}.id, repository.id`);
		}

		return query;
	}

	/**
	 * Adds custom where conditions based on provided options and tenant ID.
	 *
	 * @param query - The TypeORM query builder instance.
	 * @param tenantId - The tenant ID to be used in the where conditions.
	 * @param options - Additional options containing where conditions.
	 * @returns The modified query builder instance.
	 */
	addWhereConditions<T>(
		query: SelectQueryBuilder<T>,
		options?: { where?: Record<string, any> }
	): SelectQueryBuilder<T> {
		const tenantId = RequestContext.currentTenantId();
		const repositoryJoin = query.expressionMap.joinAttributes.find((join) => join.alias.name === 'repository');

		// The caller's conditions apply to the project, and to its repository when it is joined
		const aliases = [query.alias];
		const entities: (EntityMetadata | undefined)[] = [this.typeOrmRepository.metadata];
		if (repositoryJoin) {
			aliases.push('repository');
			entities.push(repositoryJoin.metadata);
		}
		const conditions = syncedProjectsConditionsOf(options?.where, entities);

		// Define where conditions for the query
		query.where((qb: SelectQueryBuilder<OrganizationProject>) => {
			qb.andWhere(p(`"${qb.alias}"."tenantId" = :tenantId`), { tenantId });

			// Conditionally add repository tenantId condition only if repository is joined
			if (repositoryJoin) {
				qb.andWhere(p(`"repository"."tenantId" = :tenantId`), { tenantId });
			}

			for (const [index, { value, columns }] of conditions.entries()) {
				// A name of its own: a key such as `tenantId` would replace the credential's tenant bound above
				const parameter = `callerCondition${index}`;
				for (const [position, column] of columns.entries()) {
					qb.andWhere(p(`"${aliases[position]}"."${column}" = :${parameter}`), { [parameter]: value });
				}
			}

			qb.andWhere(p(`"${qb.alias}"."repositoryId" IS NOT NULL`));
		});

		return query;
	}

	/**
	 * Find synchronized organization projects with options and count their associated issues.
	 *
	 * @param options - Query and pagination options (optional).
	 * @returns A paginated list of synchronized organization projects with associated issue counts.
	 */
	async findSyncedProjects(options?: BaseQueryDTO<OrganizationProject>): Promise<IPagination<OrganizationProject>> {
		switch (this.ormType) {
			case MultiORMEnum.MikroORM: {
				// The TypeORM branch below reads a project's link from the GitHub plugin's custom fields: it
				// inner-joins `customFields.repository` (filtered on the tenant and on every key of `where`, like
				// the project) and requires the row's `repositoryId` column. This branch used to name that column
				// as a property of the entity, `{ repositoryId: { $ne: null } }`, but under MikroORM it is a member
				// of the `customFields` embeddable, so every call failed with "Trying to query by not existing
				// property OrganizationProject.repositoryId" — the GraphQL field `syncedOrganizationProjects` and
				// `GET /organization-projects/synced` alike. Where MikroORM maps the plugin's relation, it is
				// filtered and loaded the way TypeORM joins it; where it does not (no GitHub plugin, or custom
				// fields registered after MikroORM discovered the entities), the column is read directly, which is
				// what TypeORM does when there is no `repository` custom field to join.
				const tenantId = RequestContext.currentTenantId();
				if (!tenantId) {
					// No credential tenant, no rows: a criterion `{ tenantId: undefined }` would scope nothing.
					return { items: [], total: 0 };
				}

				// The caller's keys first and the credential's tenant last, so a stated `tenantId` cannot widen
				// the read. Each key is a column (never `$or`, `$not` or a relation), compared for equality as
				// TypeORM binds it: a MikroORM criterion would read an object value as operators (`{ $ne: … }`),
				// which TypeORM never does.
				const joinsRepository = this.mikroOrmMapsCustomField('repository');
				const { metadata } = this.typeOrmRepository;
				const entities: (EntityMetadata | undefined)[] = [metadata];
				if (joinsRepository) {
					const repository = metadata.findRelationWithPropertyPath('customFields.repository');
					entities.push(repository?.inverseEntityMetadata);
				}
				const criteria: Record<string, unknown> = {};
				for (const { property, value } of syncedProjectsConditionsOf(options?.where, entities)) {
					criteria[property] = value;
				}
				criteria['tenantId'] = tenantId;

				let where: Record<string, unknown>;
				if (joinsRepository) {
					where = { ...criteria, customFields: { repository: { ...criteria } } };
				} else {
					const column = this.mikroOrmRepository
						.getEntityManager()
						.getPlatform()
						.quoteIdentifier('repositoryId');
					where = { ...criteria, [raw((alias: string) => `${alias}.${column}`)]: { $ne: null } };
				}
				// The private projects the caller may not see stay out (see hiddenProjectIds): on the project alone, in
				// the entity-level `$and`, beside the caller's own `where[id]` rather than over it
				where = whereWithoutHiddenProjects(where, await this.hiddenProjectIds(), MultiORMEnum.MikroORM);

				const [items, total] = await this.mikroOrmRepository.findAndCount(
					where as FilterQuery<OrganizationProject>,
					{
						...(joinsRepository ? { populate: ['customFields.repository'] as never } : {}),
						limit: options?.take || 10,
						offset: options?.skip ? (options.take || 10) * (options.skip - 1) : 0
					}
				);
				return { items: items.map((e) => this.serialize(e)) as OrganizationProject[], total };
			}
			case MultiORMEnum.TypeORM:
			default: {
				// Get the list of custom fields for the specified entity, defaulting to an empty array if none are found
				const customFields = getConfig().customFields?.['OrganizationProject'] ?? [];

				// Create a query builder for the `OrganizationProject` entity
				const query = this.typeOrmRepository.createQueryBuilder(this.tableName);

				// Set find options (skip, take, and relations)
				query.skip(options && options.skip ? options.take * (options.skip - 1) : 0);
				query.take(options && options.take ? options.take : 10);

				// Conditionally add joins based on custom fields
				this.addCustomFieldJoins(query, customFields);

				// Add where conditions
				this.addWhereConditions(query, options);

				// The private projects the caller may not see stay out (see hiddenProjectIds)
				const hiddenProjectIds = await this.hiddenProjectIds();
				if (hiddenProjectIds.length) {
					query.andWhere(p(`"${query.alias}"."id" NOT IN (:...hiddenProjectIds)`), { hiddenProjectIds });
				}

				// Execute the query and return the paginated result
				const [items, total] = await query.getManyAndCount();
				return { items, total };
			}
		}
	}

	/**
	 * Whether MikroORM maps a custom field of the project's `customFields` embeddable.
	 *
	 * The TypeORM branch of {@link findSyncedProjects} asks the configuration whether a plugin declared the field.
	 * MikroORM has to be asked itself: a custom field reaches its metadata only when it was registered before
	 * MikroORM discovered the entities, and a criterion naming a member it does not map is refused
	 * ("property 'repository' does not exist in embeddable 'MikroOrmOrganizationProjectEntityCustomFields'").
	 *
	 * @param name - The custom field's name, e.g. `repository`.
	 * @returns `true` when MikroORM maps `customFields.<name>` of `OrganizationProject`.
	 */
	private mikroOrmMapsCustomField(name: string): boolean {
		const meta = this.mikroOrmRepository
			.getEntityManager()
			.getMetadata()
			.find(this.mikroOrmRepository.getEntityName());
		const customFields = meta?.properties?.['customFields' as never] as EntityProperty | undefined;

		return !!customFields?.embeddedProps?.[name];
	}

	/**
	 * Updates the employee's project associations.
	 *
	 * This method adds or removes projects for an employee based on the provided input. If the employee is added to
	 * new projects, the respective project members are updated. If the employee is removed from projects, the project
	 * membership records are deleted.
	 *
	 * @param input The input data containing information about the employee, projects to add, projects to remove, and the organization.
	 * @returns A Promise that resolves to `true` when the update is successful.
	 */
	async updateByEmployee(input: IOrganizationProjectEditByEmployeeInput): Promise<boolean> {
		// A project kept private from the caller is not there for them: no membership of it is added or removed,
		// or an editor could join a private project and then see it as its member (see hiddenProjectIds). A withdrawn
		// (soft-deleted) one counts too: its memberships are kept for its restore, and are not the caller's to remove.
		const listedProjectIds = [...(input?.addedProjectIds ?? []), ...(input?.removedProjectIds ?? [])];
		if (listedProjectIds.length) {
			const hidden = new Set(await this.hiddenProjectIds({ withDeleted: true }));
			if (listedProjectIds.some((projectId) => hidden.has(projectId))) {
				throw new NotFoundException('The requested record was not found');
			}
		}
		try {
			const tenantId = RequestContext.currentTenantId() ?? input.tenantId;
			const { organizationId, addedProjectIds = [], removedProjectIds = [], member } = input;

			// The member id comes from the request body and keys the raw-repository DELETE below: an
			// empty value used to be dropped from the criteria, removing EVERY member of the listed
			// projects. Fail closed.
			if (!member?.id) {
				throw new BadRequestException('member.id is required');
			}
			if (!tenantId) {
				throw new BadRequestException('Tenant context is required');
			}
			if (!organizationId) {
				throw new BadRequestException('organizationId is required');
			}

			// Handle adding projects
			if (addedProjectIds.length > 0) {
				const projectsToAdd = await this.find({
					where: { id: In(addedProjectIds), organizationId, tenantId },
					relations: { members: true }
				});

				const updatedProjectsToAdd = projectsToAdd
					.filter((project: IOrganizationProject) => {
						// Filter only projects where the member is not already assigned
						return !project.members?.some(({ employeeId }) => employeeId === member.id);
					})
					.map((project: IOrganizationProject) => {
						// Create new member object for the projects where the member is not yet assigned
						const newMember = new OrganizationProjectEmployee({
							employeeId: member.id,
							organizationProjectId: project.id,
							organizationId,
							tenantId
						});

						// Return the project with the new member added to the members array
						return {
							...project,
							members: [...project.members, newMember] // Add new member while keeping existing members intact
						};
					});

				// Save updated projects
				await this.saveMany(updatedProjectsToAdd);

				// The member follows the projects they were added to, and is told of it, as when a project's own form adds them
				for (const project of updatedProjectsToAdd) {
					this.followProject(project.id, member.id, organizationId, tenantId);
					notifyAddedMembers(
						this._eventBus,
						{ id: project.id, name: project.name, organizationId, tenantId },
						[member.id]
					);
				}
			}

			// Handle removing projects
			if (removedProjectIds.length > 0) {
				await this.typeOrmOrganizationProjectEmployeeRepository.delete({
					organizationProjectId: In(removedProjectIds),
					employeeId: member.id,
					organizationId,
					tenantId
				});

				// The member no longer follows the projects they were taken off
				await this.unfollowProjects(removedProjectIds, member.id, organizationId, tenantId);
			}

			return true;
		} catch (error) {
			console.log('Error while updating project by employee:', error);
			throw new HttpException({ message: 'Error while updating project by employee' }, HttpStatus.BAD_REQUEST);
		}
	}

	/**
	 * Tells a project's members what changed in its state, its dates or its archiving, through its followers (when
	 * follower notifications are on). Best effort, as above.
	 *
	 * @param project - The project, its organization and its tenant.
	 * @param changes - What changed; nothing is published when nothing did.
	 */
	private publishProjectChanges(
		project: { id: ID; name?: string | null; organizationId: ID; tenantId: ID },
		changes: IProjectChange[]
	): void {
		if (!changes.length) {
			return;
		}
		try {
			this._eventBus.publish(new OrganizationProjectChangedEvent(project, changes));
		} catch (error) {
			console.error('Error publishing the changes of the project:', error);
		}
	}

	/** Makes an employee a follower of a project they were added to. Best effort, as above. */
	private followProject(projectId: ID, employeeId: ID, organizationId: ID, tenantId: ID): void {
		try {
			this._eventBus.publish(
				new CreateEntitySubscriptionEvent({
					entity: BaseEntityEnum.OrganizationProject,
					entityId: projectId,
					employeeId,
					type: EntitySubscriptionTypeEnum.ASSIGNMENT,
					organizationId,
					tenantId
				})
			);
		} catch (error) {
			console.error('Error subscribing the member to the project:', error);
		}
	}

	/** Ends an employee's following of the projects they were taken off. Best effort, as above. */
	private async unfollowProjects(projectIds: ID[], employeeId: ID, organizationId: ID, tenantId: ID): Promise<void> {
		try {
			await Promise.all(
				projectIds.map((projectId) =>
					this._entitySubscriptionService.deleteForEmployee({
						entity: BaseEntityEnum.OrganizationProject,
						entityId: projectId,
						employeeId,
						type: EntitySubscriptionTypeEnum.ASSIGNMENT,
						organizationId,
						tenantId
					})
				)
			);
		} catch (error) {
			console.error('Error unsubscribing the member from the projects:', error);
		}
	}

	/**
	 * Checks if a given employee is a manager of a specific project.
	 *
	 * A manager is a member flagged `isManager` or holding the MANAGER role on the project. It is what lets them
	 * edit the project (ProjectManagerOrPermissionGuard, and the app's project-manager route guard). The flag is
	 * set only by a caller holding CHANGE_SELECTED_EMPLOYEE, because it also lets the manager act for the
	 * project's members (ManagedEmployeeService); an employee who creates a project gets the role alone, as a team
	 * manager does, and still edits the project they created.
	 *
	 * @param projectId - The ID of the project.
	 * @param employeeId - The ID of the employee.
	 * @returns A boolean indicating whether the employee is a manager of the project.
	 */
	async isManagerOfProject(projectId: ID, employeeId: ID): Promise<boolean> {
		switch (this.ormType) {
			case MultiORMEnum.MikroORM: {
				const project = await this.mikroOrmRepository.findOne({
					id: projectId,
					members: {
						employeeId,
						isActive: true,
						isArchived: false,
						$or: [{ isManager: true }, { role: { name: RolesEnum.MANAGER } }]
					}
				} as any);
				return !!project;
			}
			case MultiORMEnum.TypeORM:
			default: {
				const project = await this.typeOrmRepository
					.createQueryBuilder('project')
					.innerJoin('project.members', 'members')
					.leftJoin('members.role', 'memberRole')
					.where('project.id = :projectId', { projectId })
					.andWhere('members.employeeId = :employeeId', { employeeId })
					.andWhere('members.isActive = :isActive', { isActive: true })
					.andWhere('members.isArchived = :isArchived', { isArchived: false })
					.andWhere(
						new Brackets((qb) => {
							qb.where('members.isManager = :isManager', { isManager: true });
							qb.orWhere('memberRole.name = :managerRoleName', { managerRoleName: RolesEnum.MANAGER });
						})
					)
					.getOne();

				return !!project;
			}
		}
	}

	/** The key a new project of the organization is given: its name's first letters, unique among every key held there. */
	private async proposeTaskKey(
		name: string | null | undefined,
		scope: { tenantId?: ID | null; organizationId?: ID | null },
		alsoTaken: ReadonlyArray<string | null | undefined> = []
	): Promise<string | null> {
		if (!scope.tenantId || !scope.organizationId) return null;
		try {
			const projects = await this.typeOrmRepository.find({
				where: { tenantId: scope.tenantId, organizationId: scope.organizationId },
				select: { id: true, name: true, taskKey: true, taskKeyHistory: true },
				withDeleted: true
			});
			// Nothing will key a project left without one here, so its alias is reserved too (it still answers to it).
			const taken = takenProjectKeys(projects, { reserveKeylessAliases: true });
			for (const key of alsoTaken) if (key) taken.add(String(key).toUpperCase());
			return uniqueProjectKey(name, taken);
		} catch {
			// A key is optional: the project is created without one (a manager can set it) rather than not at all.
			return null;
		}
	}

	/**
	 * Normalizes a task key on its way in and keeps the organization's keys unique: the key is upper-cased and
	 * trimmed (`null` clears it), refused with 409 (`PROJECT_KEY_TAKEN`) when another project of the organization
	 * answers to it (see {@link assertTaskKeyFree}), and a replaced key is kept in `taskKeyHistory` so old references
	 * keep resolving. A body without a `taskKey` leaves both untouched; the history is never written from a body.
	 */
	private async prepareTaskKey(
		entity: { taskKey?: string | null; taskKeyHistory?: string[] | null },
		scope: {
			tenantId: ID;
			organizationId: ID;
			existing?: { id?: ID; organizationId?: ID; taskKey?: string | null; taskKeyHistory?: string[] | null } | null;
		}
	): Promise<void> {
		delete entity.taskKeyHistory;
		if (!('taskKey' in entity)) {
			return;
		}
		const key = entity.taskKey === null || entity.taskKey === undefined ? null : String(entity.taskKey).trim().toUpperCase();
		entity.taskKey = key || null;
		const previous = scope.existing?.taskKey ? String(scope.existing.taskKey).toUpperCase() : null;
		// A body that sends the project's own key back (a client saving the whole project) changes nothing to check: the
		// unique index keeps current keys apart, and a key the project held before this rule stays its own.
		if (entity.taskKey && entity.taskKey !== previous) {
			await this.assertTaskKeyFree(entity.taskKey, scope);
		}
		if (previous && previous !== entity.taskKey) {
			const history = Array.isArray(scope.existing?.taskKeyHistory) ? scope.existing.taskKeyHistory : [];
			entity.taskKeyHistory = [...new Set([...history.map((item) => String(item).toUpperCase()), previous])].filter(
				(item) => item !== entity.taskKey
			);
		}
	}

	/**
	 * Refuses with 409 (`PROJECT_KEY_TAKEN`) a key another project of the organization answers to: its key, a key it
	 * held before (old references such as `API-42` keep resolving to it), or the key derived from its name (its tasks
	 * keep answering to it). Giving such a key to a second project would make those references name two projects, and
	 * `resolveReferences` would open whichever of them holds the number. Deleted projects count too: their keys stay
	 * in the unique index, and a restored project answers to them again. The project being saved is left out, so it
	 * may take back a key it held before.
	 */
	private async assertTaskKeyFree(
		key: string,
		scope: { tenantId: ID; organizationId: ID; existing?: { id?: ID; organizationId?: ID } | null }
	): Promise<void> {
		// The project's own organization (a stored project's, else the one the create names): a read without one would
		// span every organization of the tenant and name another organization's project in the refusal.
		const organizationId = scope.existing?.organizationId ?? scope.organizationId;
		if (!scope.tenantId || !organizationId) {
			throw new BadRequestException('PROJECT_KEY_SCOPE_REQUIRED: a project key is checked within the organization of the project; state it.');
		}
		const others = await this.typeOrmRepository.find({
			where: {
				tenantId: scope.tenantId,
				organizationId,
				...(scope.existing?.id ? { id: Not(scope.existing.id) } : {})
			},
			select: { id: true, name: true, taskKey: true, taskKeyHistory: true },
			withDeleted: true
		});
		const holder = holderOfProjectKey(others, key);
		if (!holder) {
			return;
		}
		const name = holder.project.name;
		switch (holder.hold) {
			case 'current':
				throw new ConflictException(`PROJECT_KEY_TAKEN: the key ${key} belongs to the project "${name}".`);
			case 'former':
				throw new ConflictException(
					`PROJECT_KEY_TAKEN: the key ${key} was a key of the project "${name}", and its old references still resolve to it.`
				);
			default:
				throw new ConflictException(
					`PROJECT_KEY_TAKEN: the tasks of the project "${name}" answer to ${key}, the key derived from its name.`
				);
		}
	}
}

/**
 * Whether a save was refused by the unique index on the project key (two concurrent saves that both found the key
 * free): Postgres `23505`, MySQL `ER_DUP_ENTRY`, SQLite's constraint error, each naming the index or the column.
 */
export function isProjectKeyConflict(error: unknown): boolean {
	const candidate = error as { code?: string | number; message?: string; driverError?: { code?: string | number; message?: string } } | null;
	const codes = [candidate?.code, candidate?.driverError?.code].map((code) => String(code ?? ''));
	const message = `${candidate?.message ?? ''} ${candidate?.driverError?.message ?? ''}`;
	const isUniqueViolation =
		codes.includes('23505') || codes.includes('ER_DUP_ENTRY') || codes.includes('1062') || codes.some((code) => code.startsWith('SQLITE_CONSTRAINT'));
	return isUniqueViolation && /UQ_organization_project_organization_task_key|taskKey/i.test(message);
}

/**
 * Tells employees they were added to a project (an `Assignment` notification about it, as a task's new assignees are
 * told), except the one who added them. Best effort: a notification that cannot be published never fails the change
 * that was saved.
 *
 * @param eventBus - The bus the notifications travel on.
 * @param project - The project, its organization and its tenant.
 * @param employeeIds - The employees just added.
 */
function notifyAddedMembers(
	eventBus: EventBus,
	project: { id: ID; name?: string | null; organizationId: ID; tenantId: ID },
	employeeIds: ID[]
): void {
	try {
		const user = RequestContext.currentUser();
		const actor = {
			employeeId: RequestContext.currentEmployeeId() ?? user?.employeeId ?? null,
			name: actorDisplayName(user)
		};
		for (const event of projectMemberAddedEvents(project, employeeIds, actor)) {
			eventBus.publish(event);
		}
	} catch (error) {
		console.error('Error notifying the members added to the project:', error);
	}
}

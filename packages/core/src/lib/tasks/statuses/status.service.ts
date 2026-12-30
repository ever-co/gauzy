import { BadRequestException, HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common';
import { DeleteResult, FindOptionsWhere, IsNull } from 'typeorm';
import { Knex as KnexConnection } from 'knex';
import { InjectConnection } from 'nest-knexjs';
import {
	ID,
	IOrganization,
	IPagination,
	IReorderDTO,
	ITaskStatus,
	ITaskStatusCreateInput,
	ITaskStatusFindInput,
	ITaskStatusUpdateInput,
	ITenant
} from '@gauzy/contracts';
import { isPostgres } from '@gauzy/config';
import { isJSON } from '@gauzy/utils';
import { RequestContext } from '../../core/context';
import { MultiORMEnum } from '../../core/utils';
import { IPartialEntity } from '../../core/crud/icrud.service';
import { TaskMetadataService } from '../task-metadata.service';
import { TaskStatus } from './status.entity';
import { DEFAULT_GLOBAL_STATUSES } from './default-global-statuses';
import { TASK_STATUSES_TEMPLATES } from './standard-statuses-template';
import { TypeOrmTaskStatusRepository } from './repository/type-orm-task-status.repository';
import { MikroOrmTaskStatusRepository } from './repository/mikro-orm-task-status.repository';

/**
 * A status listed with raw Knex, with its customer labels as the ORMs answer them: raw Knex reads the text column as
 * the JSON string it stores.
 */
function withParsedCustomerLabels(status: TaskStatus): TaskStatus {
	const labels: unknown = status.customerLabels;
	if (typeof labels === 'string') {
		status.customerLabels = isJSON(labels) ? JSON.parse(labels) : null;
	}
	return status;
}

@Injectable()
export class TaskStatusService extends TaskMetadataService<TaskStatus> {
	readonly logger = new Logger(TaskStatusService.name);

	constructor(
		readonly typeOrmTaskStatusRepository: TypeOrmTaskStatusRepository,
		readonly mikroOrmTaskStatusRepository: MikroOrmTaskStatusRepository,
		@InjectConnection() readonly knexConnection: KnexConnection
	) {
		super(typeOrmTaskStatusRepository, mikroOrmTaskStatusRepository, knexConnection);
	}

	/**
	 * Create task status
	 *
	 * @param entity - object that contains the input values and template to be used
	 * @returns - a promise that resolves after task status created
	 */
	public async create(entity: IPartialEntity<TaskStatus>): Promise<ITaskStatus> {
		try {
			// Extract the template from the entity (with an uploaded icon stored as `withStoredIcon` completes it)
			const { template, ...partialEntity } = await this.withStoredIcon(entity);

			// Get the work flow for the template
			const workFlow = TASK_STATUSES_TEMPLATES[template];

			// Save the entity with the work flow
			return await this.save({ ...partialEntity, ...workFlow });
		} catch (error) {
			// Handle errors and return an appropriate error response
			throw new HttpException(`Failed to add task status: ${error.message}`, HttpStatus.BAD_REQUEST);
		}
	}

	/**
	 * GET statuses by filters
	 * If parameters not match, retrieve global statuses
	 *
	 * @param params
	 * @returns
	 */
	async fetchAll(params: ITaskStatusFindInput): Promise<IPagination<TaskStatus>> {
		try {
			if (this.ormType == MultiORMEnum.TypeORM && isPostgres()) {
				const { items, total } = await super.fetchAllByKnex(params);
				return { items: items.map(withParsedCustomerLabels), total };
			} else {
				return await super.fetchAll(params);
			}
		} catch (error) {
			this.logger.error(
				'Failed to retrieve task statuses. Ensure that the provided parameters are valid and complete.',
				error
			);
			throw new BadRequestException(
				'Failed to retrieve task statuses. Ensure that the provided parameters are valid and complete.',
				error
			);
		}
	}

	/**
	 * Few Statuses can't be removed/delete because they are global
	 *
	 * @param id
	 * @returns
	 */
	async delete(id: ID): Promise<DeleteResult> {
		return await super.delete(id, {
			where: { isSystem: false }
		});
	}

	/**
	 * Creates default task statuses for multiple tenants.
	 *
	 * This method generates a Cartesian product between the provided tenants
	 * and the DEFAULT_GLOBAL_STATUSES, creating system-independent task statuses
	 * for each tenant.
	 *
	 * @param tenants Array of tenants for which task statuses should be created
	 * @returns Promise resolving to an array of created task statuses
	 */
	async bulkCreateTenantsStatus(tenants: ITenant[]): Promise<TaskStatus[]> {
		if (!tenants?.length) {
			return [];
		}

		// Generate task statuses for each tenant using default global statuses
		const statuses: TaskStatus[] = tenants.flatMap((tenant: ITenant) =>
			DEFAULT_GLOBAL_STATUSES.map(
				(status) =>
					new TaskStatus({
						...status,
						icon: `ever-icons/${status.icon}`,
						isSystem: false,
						tenant
					})
			)
		);

		// Save statuses without tenant enrichment to preserve
		// the original tenantId assigned to each entity.
		return await this.saveManyWithoutEnrichment(statuses);
	}

	/**
	 * Creates bulk task statuses for a specific organization.
	 *
	 * @param organization The organization for which the task statuses will be created.
	 * @returns A promise that resolves to an array of created task statuses.
	 */
	async bulkCreateOrganizationStatus(organization: IOrganization): Promise<ITaskStatus[] & TaskStatus[]> {
		try {
			const tenantId = RequestContext.currentTenantId();
			const { items = [] } = await super.fetchAll({ tenantId });

			const statuses = items.map(
				(item, index) =>
					new TaskStatus({
						tenantId: item.tenantId,
						name: item.name,
						value: item.value,
						description: item.description,
						icon: item.icon,
						color: item.color,
						organization,
						isSystem: false,
						order: item.order ?? index,
						isCollapsed: item.isCollapsed,
						isTodo: item.isTodo,
						isInProgress: item.isInProgress,
						isDone: item.isDone,
						isWaiting: item.isWaiting,
						isClosed: item.isClosed,
						customerLabels: item.customerLabels
					})
			);

			return (await this.saveMany(statuses)) as ITaskStatus[] & TaskStatus[];
		} catch (error) {
			this.logger.error('Error while creating task statuses for organization', error.message);
			return [] as any;
		}
	}

	/**
	 * Creates bulk task statuses based on the properties of a given entity.
	 *
	 * @param entity A partial representation of the entity from which properties will be extracted for creating task statuses.
	 * @returns A promise that resolves to an array of created task statuses.
	 */
	async createBulkStatusesByEntity(entity: Partial<ITaskStatusCreateInput>): Promise<ITaskStatus[]> {
		try {
			const { organizationId } = entity;
			const tenantId = RequestContext.currentTenantId();

			const { items = [] } = await super.fetchAll({ tenantId, organizationId });

			const entities = items.map((item, index) => ({
				...entity,
				name: item.name,
				value: item.value,
				description: item.description,
				icon: item.icon,
				color: item.color,
				isSystem: false,
				order: item.order ?? index,
				isCollapsed: item.isCollapsed,
				isTodo: item.isTodo,
				isInProgress: item.isInProgress,
				isDone: item.isDone,
				isWaiting: item.isWaiting,
				isClosed: item.isClosed,
				customerLabels: item.customerLabels
			}));

			return await this.createMany(entities);
		} catch (error) {
			this.logger.error('Error while creating task statuses', error);
			return [];
		}
	}

	/**
	 * Reorders a list of items based on the given ReorderDTO array.
	 * @param list - An array of ReorderDTO representing the IDs and their new orders.
	 * @returns An object indicating success or failure, along with the updated list.
	 * @throws BadRequestException if an error occurs during reordering.
	 */
	async reorder(list: IReorderDTO[]): Promise<{ success: boolean; list?: IReorderDTO[] }> {
		try {
			// Loop through the list and update each item's order
			for await (const item of list) {
				this.logger.log(`Updating item with ID: ${item.id} to order: ${item.order}`); // Logging operation

				// Update the entity with the new order value
				if (item.id) {
					await super.update({ id: item.id, isSystem: false }, { order: item.order });
				}
			}

			// Return a success status and the updated list
			return { success: true, list };
		} catch (error) {
			// Handle errors during reordering
			this.logger.error('Error during reordering of task statues:', error); // Log the error for debugging
			throw new BadRequestException('An error occurred while reordering task statues. Please try again.', error); // Return error
		}
	}

	/**
	 * Marks an task status as default and updates other task statuses accordingly.
	 *
	 * @param id The ID of the task status to mark as default.
	 * @param input An object containing input parameters, including organization, team, and project IDs.
	 * @returns A Promise that resolves to an array of updated task statuses.
	 */
	async markAsDefault(id: ID, input: ITaskStatusUpdateInput): Promise<ITaskStatus[]> {
		try {
			const { organizationId, organizationTeamId, projectId } = input;
			const tenantId = RequestContext.currentTenantId() || input.tenantId;

			// Find the task status by ID
			const taskStatus: ITaskStatus = await this.findOneByIdString(id, { where: { isSystem: false } });

			// Update the task status to mark it as default
			taskStatus.isDefault = true;

			// The scope of the marked row, completed from the row itself: a request naming only its project (as GraphQL
			// allows) would otherwise pin the organization to NULL and match none of the project's rows
			const scope = {
				organizationId: organizationId || taskStatus.organizationId,
				organizationTeamId: organizationTeamId || taskStatus.organizationTeamId,
				projectId: projectId || taskStatus.projectId
			};

			// Define options to find task statuses to update. A scope the input does not supply is pinned to NULL (as
			// fetchAll reads it): left out, marking an organization's default cleared its projects' and teams' defaults.
			const findOptions: FindOptionsWhere<TaskStatus> = {
				organizationId: scope.organizationId || IsNull(),
				organizationTeamId: scope.organizationTeamId || IsNull(),
				projectId: scope.projectId || IsNull(),
				tenantId,
				isSystem: false
			};

			// Update other task statuses to mark them as non-default
			await super.update(findOptions, { isDefault: false });

			// Save the updated issue type
			await super.save(taskStatus);

			// Fetch and return all task statuses based on the specified parameters
			const { items = [] } = await super.fetchAll({ tenantId, ...scope });

			return items;
		} catch (error) {
			// If an error occurs, throw a BadRequestException
			throw new BadRequestException(error);
		}
	}
}

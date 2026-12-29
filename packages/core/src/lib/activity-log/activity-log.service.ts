import { BadRequestException, Injectable } from '@nestjs/common';
import { EventBus } from '@nestjs/cqrs';
import { And, FindManyOptions, FindOperator, FindOptionsOrder, FindOptionsWhere, In, Like, Not } from 'typeorm';
import {
	ActionTypeEnum,
	ActorTypeEnum,
	BaseEntityEnum,
	DOCUMENT_HISTORY_ENTITY_PREFIX,
	IActivityLog,
	IActivityLogInput,
	ID,
	IPagination
} from '@gauzy/contracts';
import { isNotNullOrUndefined } from '@gauzy/utils';
import { isBetterSqlite3, isSqlite } from '@gauzy/config';
import { TenantAwareCrudService } from './../core/crud';
import { RequestContext } from '../core/context';
import { parseFindOptionsRelations } from '../core/utils';
import {
	activityLogUpdatedFieldsAndValues,
	generateActivityLogDescription,
	serializeActivityLogForSqlite
} from './activity-log.helper';
import { historyKindsReadByGrant, isHistoryReadByGrant } from './activity-log-read-access';
import { ActivityLogEvent } from './events/activity-log.event';
import { GetActivityLogsDTO, allowedOrderDirections, allowedOrderFields } from './dto/get-activity-logs.dto';
import { ActivityLog } from './activity-log.entity';
import { TypeOrmActivityLogRepository } from './repository/type-orm-activity-log.repository';
import { MikroOrmActivityLogRepository } from './repository/mikro-orm-activity-log.repository';

@Injectable()
export class ActivityLogService extends TenantAwareCrudService<ActivityLog> {
	constructor(
		readonly typeOrmActivityLogRepository: TypeOrmActivityLogRepository,
		readonly mikroOrmActivityLogRepository: MikroOrmActivityLogRepository,
		private readonly _eventBus: EventBus
	) {
		super(typeOrmActivityLogRepository, mikroOrmActivityLogRepository);
	}

	/**
	 * Creates a new activity log entry with the provided input, while associating it with the current employee and tenant.
	 *
	 * @param input - The data required to create an activity log entry.
	 * @returns The created activity log entry.
	 * @throws BadRequestException when the log creation fails.
	 */
	async create(input: IActivityLogInput): Promise<IActivityLog> {
		try {
			// Retrieve the current tenant ID from the request context or use the provided tenantId
			const tenantId = RequestContext.currentTenantId() ?? input.tenantId;

			// Retrieve the current employee's ID from the request context
			const employeeId = RequestContext.currentEmployeeId() ?? input.employeeId;

			// Prepare input data - serialize JSON fields for SQLite to prevent "Too many parameter values" error
			let preparedInput: Record<string, any> = { ...input, employeeId, tenantId };

			if (isSqlite() || isBetterSqlite3()) {
				preparedInput = serializeActivityLogForSqlite(preparedInput);
			}

			// Create the activity log entry using the prepared input
			return await super.create(preparedInput);
		} catch (error) {
			console.log('Error while creating activity log:', error);
			throw new BadRequestException('Error while creating activity log', error);
		}
	}

	/**
	 * Finds and retrieves activity logs based on the given filters criteria.
	 *
	 * @param {GetActivityLogsDTO} filters - Filter criteria to find activity logs, including entity, entityId, action, actorType, isActive, isArchived, orderBy, and order.
	 * @returns {Promise<IPagination<IActivityLog>>} - A promise that resolves to a paginated list of activity logs.
	 *
	 * Example usage:
	 * ```
	 * const logs = await findActivityLogs({
	 *     entity: 'User',
	 *     action: 'CREATE',
	 *     orderBy: 'updatedAt',
	 *     order: 'ASC'
	 * });
	 * ```
	 */
	public async findActivityLogs(filters: GetActivityLogsDTO): Promise<IPagination<IActivityLog>> {
		const {
			organizationId,
			entity,
			entityId,
			action,
			actorType,
			isActive = true,
			isArchived = false,
			orderBy = 'createdAt',
			order = 'DESC',
			relations = []
		} = filters;

		// Fallback to default if invalid orderBy/order values are provided
		const orderField = allowedOrderFields.includes(orderBy) ? orderBy : 'createdAt';
		const orderDirection = allowedOrderDirections.includes(order.toUpperCase()) ? order.toUpperCase() : 'DESC';

		// A time entry history is read through the time log routes, which apply the time scoping: this route checks no
		// permission, so it never answers those rows.
		if (entity === BaseEntityEnum.TimeLog) {
			return { items: [], total: 0 };
		}

		// A business document's history is read under the view permission of its type, so it is left out here as well.
		const generalEntities = And<string>(
			Not(BaseEntityEnum.TimeLog),
			Not(Like(`${DOCUMENT_HISTORY_ENTITY_PREFIX}%`))
		) as FindOperator<BaseEntityEnum>;
		let entityCondition: FindOptionsWhere<ActivityLog>['entity'] = entity ?? generalEntities;
		if (isHistoryReadByGrant()) {
			const kinds = historyKindsReadByGrant(entityId).filter((kind) => !entity || kind === entity);
			if (kinds.length === 0) {
				return { items: [], total: 0 };
			}
			entityCondition = In(kinds);
		}

		// Define order option
		const orderOption: FindOptionsOrder<ActivityLog> = { [orderField]: orderDirection };

		// Build the 'where' condition using concise syntax
		const where: FindOptionsWhere<ActivityLog> = {
			...(organizationId && { organizationId }),
			entity: entityCondition,
			...(entityId && { entityId }),
			...(action && { action }),
			...(isNotNullOrUndefined(actorType) && { actorType }),
			isActive,
			isArchived
		};

		const take = filters.take ? filters.take : 100; // Default take value if not provided
		// Pagination: ensure `filters.skip` is a positive integer starting from 1
		const skip = filters.skip && Number.isInteger(filters.skip) && filters.skip > 0 ? filters.skip : 1;

		// Ensure that filters are properly defined
		const queryOptions: FindManyOptions<ActivityLog> = {
			where,
			...(relations && { relations: parseFindOptionsRelations(relations) }),
			take: take,
			skip: take * (skip - 1) // Calculate offset (skip) based on validated skip value
		};

		// Apply sorting options (if provided)
		queryOptions.order = orderOption;

		// Retrieve activity logs using the base class method
		return await super.findAll(queryOptions);
	}

	/**
	 * @description Create or Update Activity Log
	 * @template T
	 * @param {BaseEntityEnum} entity - Entity type for whom creating activity log (E.g : Task, OrganizationProject, etc.)
	 * @param {string} entityName - Name or Title of the entity
	 * @param {ActorTypeEnum} actor - The actor type performing the action (User or System)
	 * @param {ID} organizationId
	 * @param {ID} tenantId
	 * @param {ActionTypeEnum} actionType - Action performed (Created or Updated)
	 * @param {T} data - Entity data (for Created action) or Updated entity data (for Updated action)
	 * @param {Partial<T>} [originalValues] - Entity data before update (optional for Update action)
	 * @param {Partial<T>} [newValues] - Entity updated data per field (optional for Update action)
	 */
	logActivity<T>(
		entity: BaseEntityEnum,
		actionType: ActionTypeEnum,
		actor: ActorTypeEnum,
		entityId: ID,
		entityName: string,
		data: T,
		organizationId: ID,
		tenantId: ID,
		originalValues?: Partial<T>,
		newValues?: Partial<T>
	) {
		let jsonFields: Record<string, any> = new Object();

		// If it's an update action, add updated fields and values
		if (actionType === ActionTypeEnum.Updated && originalValues && newValues) {
			const { updatedFields, previousValues, updatedValues } = activityLogUpdatedFieldsAndValues(
				originalValues,
				newValues
			);

			// Add updated fields and values to the log
			jsonFields = Object.assign({}, { updatedFields, previousValues, updatedValues });
		}

		// Emit the event to log the activity
		this._eventBus.publish(
			new ActivityLogEvent({
				entity,
				entityId,
				action: actionType,
				actorType: actor,
				description: generateActivityLogDescription(actionType, entity, entityName),
				data,
				organizationId,
				tenantId,
				...jsonFields
			})
		);
	}
}

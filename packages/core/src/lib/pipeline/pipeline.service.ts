import { BadRequestException, HttpException, Injectable, NotFoundException } from '@nestjs/common';
import {
	And,
	EntityNotFoundError,
	Equal,
	FindManyOptions,
	FindOneOptions,
	FindOperator,
	FindOptionsWhere,
	IsNull,
	Or,
	Raw,
	UpdateResult
} from 'typeorm';
import { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
import { ID, IDeal, IPagination, IPipeline, IPipelineStage } from '@gauzy/contracts';
import { isNotEmpty } from '@gauzy/utils';
import { ConnectionEntityManager } from '../database/connection-entity-manager';
import { Pipeline } from './pipeline.entity';
import { Deal, PipelineStage } from './../core/entities/internal';
import { RequestContext } from '../core/context/request-context';
import { LIKE_OPERATOR } from '../core/util';
import { assertSensitiveRelationsAllowed } from '../core/util/sensitive-relations.helper';
import { parseFindOptionsRelations } from '../core/utils';
import { currentOrganizationBoundary } from './../core/crud/organization-boundary';
import { TenantAwareCrudService } from './../core/crud/tenant-aware-crud.service';
import { IPartialEntity } from './../core/crud/icrud.service';
import { TypeOrmDealRepository } from '../deal/repository/type-orm-deal.repository';
import { TypeOrmUserRepository } from '../user/repository/type-orm-user.repository';
import { TypeOrmPipelineRepository } from './repository/type-orm-pipeline.repository';
import { MikroOrmPipelineRepository } from './repository/mikro-orm-pipeline.repository';

@Injectable()
export class PipelineService extends TenantAwareCrudService<Pipeline> {
	public constructor(
		readonly typeOrmPipelineRepository: TypeOrmPipelineRepository,
		readonly mikroOrmPipelineRepository: MikroOrmPipelineRepository,
		readonly typeOrmDealRepository: TypeOrmDealRepository,
		readonly typeOrmUserRepository: TypeOrmUserRepository,
		readonly connectionEntityManager: ConnectionEntityManager
	) {
		super(typeOrmPipelineRepository, mikroOrmPipelineRepository);
	}

	/**
	 * Find a Pipeline by ID
	 *
	 * @param id - The ID of the Pipeline to find
	 * @param relations - Optional relations to include in the query
	 * @returns The found Pipeline
	 */
	async findById(id: ID, options?: FindOneOptions<Pipeline>): Promise<IPipeline> {
		return await super.findOneByIdString(id, options);
	}

	/**
	 * Finds deals for a given pipeline.
	 *
	 * @param pipelineId - The ID of the pipeline to find deals for.
	 * @param where - Additional conditions to filter the deals.
	 * @returns An object containing an array of deals and the total number of deals.
	 */
	public async getPipelineDeals(
		pipelineId: ID,
		where?: FindOptionsWhere<Pipeline>,
		relations: string[] = []
	): Promise<IPagination<IDeal>> {
		// Builds its own query, so the check in the CRUD read methods never runs: assert the
		// sensitive-relation table on the client-supplied relations before anything is loaded.
		// The deals are read through the deal repository, so the table is walked from `Deal`.
		assertSensitiveRelationsAllowed(this.typeOrmDealRepository.metadata, relations);

		// Destructure organizationId and tenantId from where; fallback to current tenant if not provided
		const organizationId = this.withinCallerOrganization(where?.organizationId);
		const tenantId = RequestContext.currentTenantId() ?? where?.tenantId;

		// Prepare query options with ordering; add relations only if provided
		const queryOptions: FindManyOptions<Deal> = {
			// Build the where clause for the query
			where: {
				organizationId,
				tenantId,
				stage: {
					pipelineId,
					tenantId,
					organizationId
				}
			},
			order: { stage: { index: 'ASC' } }
		};

		if (relations.length) {
			queryOptions.relations = parseFindOptionsRelations(relations);
		}

		try {
			// Fetch deals and their total count
			const [items, total] = await this.typeOrmDealRepository.findAndCount(queryOptions);
			return { items, total };
		} catch (error) {
			console.error(`Error fetching pipeline deals: ${error.message}`, error);
			return { items: [], total: 0 };
		}
	}

	/**
	 * The organization condition of a read this service builds itself, kept inside the caller's organization boundary
	 * as the CRUD base keeps its own reads: a caller who names no organization reads their own and the rows stored
	 * without one, and a tenant admin reads the whole tenant.
	 *
	 * @param organizationId - The organization the request names, if any.
	 * @returns The condition; `undefined` leaves the organization open.
	 */
	private withinCallerOrganization(
		organizationId?: FindOptionsWhere<Pipeline>['organizationId']
	): string | FindOperator<string> | undefined {
		const boundary = currentOrganizationBoundary();
		if (!boundary) {
			return organizationId;
		}

		const own = isNotEmpty(boundary.organizationId) ? Or(Equal(boundary.organizationId), IsNull()) : IsNull();
		if (!isNotEmpty(organizationId)) {
			return own;
		}

		const named = organizationId instanceof FindOperator ? organizationId : Equal(organizationId);
		return And(named, own);
	}

	/**
	 * Updates a Pipeline entity and its stages within a transaction.
	 *
	 * @param id - The ID of the Pipeline to update.
	 * @param entity - The partial entity data to update.
	 * @returns The result of the update operation.
	 * @throws NotFoundException when the pipeline is not found, BadRequestException when the transaction rolled back.
	 */
	public async update(id: ID, partialEntity: QueryDeepPartialEntity<Pipeline>): Promise<UpdateResult | Pipeline> {
		// Retrieve the current tenant ID from the request context
		const tenantId = RequestContext.currentTenantId();

		// The stages below are saved by primary key alone, so run the nested check create() and save() run.
		// It stays outside the try block, whose catch would swallow the refusal.
		await this.assertNestedGraphNotForeign([{ ...partialEntity, id } as IPartialEntity<Pipeline>], tenantId);

		const queryRunner = this.connectionEntityManager.rawConnection.createQueryRunner();

		try {
			// Connect and start transaction
			await queryRunner.connect();
			await queryRunner.startTransaction();

			// Fetch the existing pipeline
			const existing = await queryRunner.manager.findOneByOrFail(Pipeline, { id, tenantId });

			// Create a new pipeline instance with the updated data
			const pipeline: Pipeline = queryRunner.manager.create(
				Pipeline,
				new Pipeline({
					...partialEntity,
					id,
					tenantId
				})
			);

			// Only an edit that states `stages` replaces them. One that leaves the key out (a rename, an archive)
			// keeps every stage: a removed stage takes the deals filed in it.
			const replacesStages = partialEntity.stages !== undefined;

			// Fetch existing pipeline stages
			let existingStages: IPipelineStage[] = [];
			if (replacesStages) {
				existingStages = await queryRunner.manager.findBy(PipelineStage, {
					pipelineId: id,
					tenantId
				});
			}

			// Get the updated and existing stages
			const updatedStages: IPipelineStage[] = pipeline.stages?.filter((stage: IPipelineStage) => stage.id) || [];

			// Create a list of stage IDs that are being updated
			const requestStageIds = updatedStages.map((stage) => stage.id);

			// Identify stages to be deleted
			const deletedStages = existingStages.filter((stage) => !requestStageIds.includes(stage.id));

			//Identify stages to be created
			const createdStages = (pipeline.stages ?? []).filter(
				(stage) => !updatedStages.some((updatedStage) => updatedStage.id === stage.id)
			);

			// A new stage the body files under no tenant or organization (GraphQL never states them) takes the
			// pipeline's, or the deals read and the next edit would never see it.
			for (const stage of createdStages) {
				stage.tenantId ??= tenantId;
				stage.organizationId ??= pipeline.organizationId ?? existing.organizationId;
			}

			// Prepare the pipeline for saving
			pipeline.__before_persist();
			delete pipeline.stages;

			// Perform stage deletions, creations, and updates concurrently
			await Promise.all([
				...deletedStages.map((stage) => queryRunner.manager.remove(PipelineStage, stage)),
				...createdStages.map((stage) => queryRunner.manager.save(PipelineStage, stage)),
				...updatedStages.map((stage) => queryRunner.manager.save(PipelineStage, stage))
			]);

			// Save the updated pipeline
			const updatePipeline = await queryRunner.manager.save(Pipeline, pipeline);
			await queryRunner.commitTransaction();

			return updatePipeline;
		} catch (error) {
			console.log('Rollback Pipeline Transaction', error);
			await queryRunner.rollbackTransaction();

			// Nothing was written: report the failure rather than answer an empty edit as a success
			if (error instanceof HttpException) {
				throw error;
			}
			if (error instanceof EntityNotFoundError) {
				throw new NotFoundException('Record not found');
			}
			throw new BadRequestException(error?.message);
		} finally {
			await queryRunner.release();
		}
	}

	/**
	 * Perform pagination with filtering based on the provided options.
	 *
	 * @param filter - The filtering options.
	 * @returns The paginated result.
	 */
	public async pagination(filters?: FindManyOptions<Pipeline>): Promise<IPagination<IPipeline>> {
		const whereOptions = filters?.where as FindOptionsWhere<Pipeline>;

		if (whereOptions) {
			const { name, description, stages } = whereOptions as FindOptionsWhere<Pipeline>;
			const additionalFilters: FindOptionsWhere<Pipeline> = {};

			if (name) {
				additionalFilters['name'] = Raw((alias: string) => `${alias} ${LIKE_OPERATOR} :name`, {
					name: `%${name}%`
				});
			}

			if (description) {
				additionalFilters['description'] = Raw((alias: string) => `${alias} ${LIKE_OPERATOR} :description`, {
					description: `%${description}%`
				});
			}

			if (stages) {
				additionalFilters['stages'] = {
					name: Raw((alias: string) => `${alias} ${LIKE_OPERATOR} :stages`, { stages: `%${stages}%` })
				};
			}

			// Merge existing 'where' conditions with the new 'conditions'
			filters.where = { ...whereOptions, ...additionalFilters };
		}

		return super.paginate(filters ?? {});
	}
}

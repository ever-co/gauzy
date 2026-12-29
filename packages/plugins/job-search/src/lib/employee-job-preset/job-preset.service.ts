import {
	BadRequestException,
	ConflictException,
	ForbiddenException,
	Injectable,
	NotFoundException
} from '@nestjs/common';
import { GauzyAIService } from '@gauzy/plugin-integration-ai';
import { CommandBus } from '@nestjs/cqrs';
import { DeleteResult, SelectQueryBuilder } from 'typeorm';
import { isNotEmpty } from 'class-validator';
import {
	ID,
	IEmployeePresetInput,
	IEmployeeUpworkJobsSearchCriterion,
	IGetJobPresetCriterionInput,
	IGetJobPresetInput,
	IGetMatchingCriterions,
	IJobPreset,
	IMatchingCriterions,
	PermissionsEnum
} from '@gauzy/contracts';
import {
	andWithinOrganizationBoundary,
	currentOrganizationBoundary,
	isWithinOrganizationBoundary,
	LIKE_OPERATOR,
	MultiORMEnum,
	parseFindOptionsRelations,
	RequestContext,
	TenantAwareCrudService,
	TypeOrmEmployeeRepository
} from '@gauzy/core';
import { prepareSQLQuery as p } from '@gauzy/core';
import { JobPreset } from './job-preset.entity';
import { employeeCriteriaTarget } from './employee-criteria-target';
import { criterionOrganization, syncSavedCriteria } from './commands/handlers/sync-saved-criteria';
import { jobPresetListQuery } from './job-preset-list.query';
import {
	CreateJobPresetCommand,
	SaveEmployeeCriterionCommand,
	SaveEmployeePresetCommand,
	SavePresetCriterionCommand
} from './commands';
import { TypeOrmJobPresetRepository } from './repository/type-orm-job-preset.repository';
import { MikroOrmJobPresetRepository } from './repository/mikro-orm-job-preset.repository';
import { TypeOrmJobPresetUpworkJobSearchCriterionRepository } from './repository/type-orm-job-preset-upwork-job-search-criterion.repository';
import { TypeOrmEmployeeUpworkJobsSearchCriterionRepository } from './repository/type-orm-employee-upwork-jobs-search-criterion.repository';

@Injectable()
export class JobPresetService extends TenantAwareCrudService<JobPreset> {
	private readonly commandBus: CommandBus;
	private readonly gauzyAIService: GauzyAIService;

	constructor(
		readonly typeOrmJobPresetRepository: TypeOrmJobPresetRepository,
		readonly mikroOrmJobPresetRepository: MikroOrmJobPresetRepository,
		private readonly typeOrmJobPresetUpworkJobSearchCriterionRepository: TypeOrmJobPresetUpworkJobSearchCriterionRepository,
		private readonly typeOrmEmployeeUpworkJobsSearchCriterionRepository: TypeOrmEmployeeUpworkJobsSearchCriterionRepository,
		private readonly typeOrmEmployeeRepository: TypeOrmEmployeeRepository,
		commandBus: CommandBus,
		gauzyAIService: GauzyAIService
	) {
		super(typeOrmJobPresetRepository, mikroOrmJobPresetRepository);
		this.commandBus = commandBus;
		this.gauzyAIService = gauzyAIService;
	}

	/**
	 * The caller's tenant. The lookups and deletes below go through raw repositories, which scope nothing, and a
	 * `tenantId: undefined` key is dropped from the SQL (GHSA-44pv-34gx-q9p4), so there is no fallback: no tenant,
	 * no query.
	 *
	 * @throws ForbiddenException without a tenant in the request context.
	 */
	private requireTenantId(): ID {
		const tenantId = RequestContext.currentTenantId();
		if (!tenantId) {
			throw new ForbiddenException('Tenant context is required');
		}
		return tenantId;
	}

	/**
	 * Retrieves all job presets optionally filtered by tenant ID, organization ID, search string, or employee ID.
	 *
	 * @param request Additional parameters for filtering the job presets.
	 * @returns A Promise that resolves to an array of job presets.
	 */
	public async getAll(request?: IGetJobPresetInput) {
		// Tenant ID is required for the query
		const tenantId = this.requireTenantId();
		// Extract parameters from the request object
		let { organizationId, search, employeeId } = request || {};

		// If the user does not have the permission to change selected employee, use the current employee ID
		if (!RequestContext.hasPermission(PermissionsEnum.CHANGE_SELECTED_EMPLOYEE)) {
			employeeId = RequestContext.currentEmployeeId();
		}
		if (employeeId) {
			const { employee } = await this.criteriaOwner(employeeId, organizationId);
			organizationId = employee.organizationId;
		}

		switch (this.ormType) {
			case MultiORMEnum.MikroORM: {
				// MikroORM: Use Knex for left join on employees relation
				const knex = (this.mikroOrmRepository as any).getKnex();
				const boundary = currentOrganizationBoundary();
				const qb = jobPresetListQuery(knex, { tenantId, organizationId, search, employeeId, boundary });

				const rawItems = await qb;
				return rawItems.map((row: any) => this.mikroOrmRepository.map(row));
			}
			case MultiORMEnum.TypeORM:
			default: {
				// Create a query builder for the JobPreset entity
				const query = this.typeOrmRepository.createQueryBuilder('job_preset');

				// typeorm-v1: the legacy `join` find-option was removed. Left join the `employees`
				// relation explicitly so the raw `"employees"."id" = :employeeId` filter below can
				// resolve the alias.
				query.leftJoin('job_preset.employees', 'employees');

				// Set the find options for the query
				query.setFindOptions({
					// Include job preset criterions in the query result
					relations: { jobPresetCriterions: true },
					// Order the results by job preset name in ascending order
					order: { name: 'ASC' }
				});

				// Add conditions to the query using the query builder
				query.where((qb: SelectQueryBuilder<JobPreset>) => {
					// Filter by tenant ID
					qb.andWhere(p(`"${qb.alias}"."tenantId" = :tenantId`), { tenantId });
					andWithinOrganizationBoundary(qb, qb.alias);

					// Filter by organization ID if provided
					if (isNotEmpty(organizationId)) {
						qb.andWhere(p(`"${qb.alias}"."organizationId" = :organizationId`), { organizationId });
					}

					// Filter by search string if provided
					if (isNotEmpty(search)) {
						qb.andWhere(p(`"${query.alias}"."name" ${LIKE_OPERATOR} :search`), { search: `%${search}%` });
					}

					// Filter by employee ID if provided
					if (isNotEmpty(employeeId)) {
						qb.andWhere(p(`"employees"."id" = :employeeId`), { employeeId });
					}
				});

				// Execute the query and return the result
				return await query.getMany();
			}
		}
	}

	/**
	 * Retrieves a job preset by its ID along with its job preset criteria and employee criteria if requested.
	 *
	 * @param id The ID of the job preset to retrieve.
	 * @param request Additional parameters for the query, such as employeeId for fetching employee criteria.
	 * @returns A Promise that resolves to the retrieved job preset.
	 */
	public async get(id: ID, request?: IGetJobPresetCriterionInput) {
		const jobPreset = await this.findPresetOfTenant(id, request);
		if (!jobPreset || !isWithinOrganizationBoundary(jobPreset.organizationId)) {
			return null;
		}
		return jobPreset;
	}

	/** The preset with its criteria, in the caller's tenant. */
	private async findPresetOfTenant(id: ID, request?: IGetJobPresetCriterionInput) {
		const selected = request?.employeeId ? await this.criteriaOwner(request.employeeId) : undefined;
		switch (this.ormType) {
			case MultiORMEnum.MikroORM: {
				// MikroORM: Use repository find with populate (a preset of another tenant is not found)
				const populate = ['jobPresetCriterions'] as any[];
				if (selected) {
					populate.push('employeeCriterions');
				}

				const result = await this.mikroOrmRepository.findOne({ id, tenantId: this.requireTenantId() } as any, {
					populate
				});

				// Filter employeeCriterions by employeeId if needed
				if (selected && result?.employeeCriterions) {
					result.employeeCriterions = (result.employeeCriterions as any).filter(
						(ec: IEmployeeUpworkJobsSearchCriterion) =>
							ec.employeeId === selected.employee.id &&
							ec.tenantId === selected.employee.tenantId &&
							(ec.organizationId == null || ec.organizationId === selected.employee.organizationId)
					);
				}

				return result;
			}
			case MultiORMEnum.TypeORM:
			default: {
				const tenantId = this.requireTenantId();
				const query = this.typeOrmRepository.createQueryBuilder();

				// Left join job preset criterions
				query.leftJoinAndSelect(`${query.alias}.jobPresetCriterions`, 'jobPresetCriterions');

				// Left join employee criterions if employeeId is provided in the request
				if (selected) {
					const { id: employeeId, organizationId } = selected.employee;
					query.leftJoinAndSelect(
						`${query.alias}.employeeCriterions`,
						'employeeCriterions',
						'employeeCriterions.employeeId = :employeeId AND employeeCriterions.tenantId = :tenantId ' +
							'AND (employeeCriterions.organizationId = :organizationId OR employeeCriterions.organizationId IS NULL)',
						{ employeeId, tenantId, organizationId }
					);
				}

				// Filter by job preset ID, in the caller's tenant: a preset of another tenant is not found
				query.andWhere(`${query.alias}.id = :id`, { id });
				query.andWhere(`${query.alias}.tenantId = :tenantId`, { tenantId });

				// Execute the query and return the result
				return await query.getOne();
			}
		}
	}

	/**
	 * Retrieves job preset criterion based on the preset ID.
	 * @param presetId The ID of the job preset.
	 * @returns A Promise that resolves to an array of job preset criterion.
	 */
	public async getJobPresetCriterion(presetId: string) {
		// Use the job preset ID to find related job preset criterion
		const criteria = await this.typeOrmJobPresetUpworkJobSearchCriterionRepository.findBy({
			jobPresetId: presetId,
			tenantId: this.requireTenantId()
		});
		return criteria.filter(({ organizationId }) => isWithinOrganizationBoundary(organizationId));
	}

	/** Scope reads and removals to the same employee as the save handlers. */
	private async criteriaOwner(employeeId: ID, requestedOrganization?: ID) {
		const where = employeeCriteriaTarget(employeeId, requestedOrganization);
		const { tenantId, organizationId } = where;
		const employee = await this.typeOrmEmployeeRepository.findOne({ where });
		if (!employee) throw new NotFoundException('Employee not found in the selected organization.');
		return { employee, scope: { employeeId, tenantId, organizationId: criterionOrganization(organizationId) } };
	}

	/**
	 * Retrieves employee criteria based on the provided input.
	 * @param input The input data for retrieving employee criteria.
	 * @returns A Promise that resolves to the employee criteria matching the input.
	 */
	public async getEmployeeCriterion(input: IGetMatchingCriterions) {
		const { scope } = await this.criteriaOwner(input.employeeId);
		return await this.typeOrmEmployeeUpworkJobsSearchCriterionRepository.findBy({
			...(input.jobPresetId ? { jobPresetId: input.jobPresetId } : {}),
			...scope
		});
	}

	/**
	 * Creates a new job preset using the provided request data.
	 * @param request The request data for creating the job preset.
	 * @returns A Promise that resolves to the created job preset.
	 */
	public async createJobPreset(request: IJobPreset) {
		return await this.commandBus.execute(new CreateJobPresetCommand(request));
	}

	/**
	 * Saves job preset criterion based on the provided criteria.
	 * @param request The criteria for saving job preset criterion.
	 * @returns A Promise that resolves to the result of the command execution.
	 */
	async saveJobPresetCriterion(request: IMatchingCriterions) {
		// Execute the SavePresetCriterionCommand with the provided criteria
		return this.commandBus.execute(new SavePresetCriterionCommand(request));
	}

	/**
	 * Saves employee criterion based on the provided criteria.
	 * @param request The criteria for saving employee criterion.
	 * @returns A Promise that resolves to the result of the command execution.
	 */
	async saveEmployeeCriterion(request: IMatchingCriterions) {
		// Execute the SaveEmployeeCriterionCommand with the provided criteria
		return this.commandBus.execute(new SaveEmployeeCriterionCommand(request));
	}

	/**
	 * Retrieves the job presets associated with the specified employee.
	 * @param employeeId The ID of the employee.
	 * @returns A Promise that resolves to the job presets associated with the employee.
	 */
	async getEmployeePreset(employeeId: ID): Promise<IJobPreset[]> {
		// Find the employee with the specified ID and include jobPresets relation
		const employee = await this.typeOrmEmployeeRepository.findOne({
			where: employeeCriteriaTarget(employeeId),
			relations: parseFindOptionsRelations(['customFields.jobPresets'])
		});
		if (!employee) {
			throw new NotFoundException(`Employee with id ${employeeId} not found`);
		}

		// Return the job presets associated with the employee
		return employee.customFields['jobPresets'];
	}

	/**
	 * Saves employee presets based on the provided input.
	 * @param request The input containing employee presets to be saved.
	 * @returns A Promise that resolves to the result of the command execution.
	 */
	async saveEmployeePreset(request: IEmployeePresetInput): Promise<IJobPreset[]> {
		// Execute the SaveEmployeePresetCommand with the provided input
		return await this.commandBus.execute(new SaveEmployeePresetCommand(request));
	}

	/**
	 * Deletes the employee criterion with the specified ID associated with the employee ID.
	 * @param creationId The ID of the employee criterion to be deleted.
	 * @param employeeId The ID of the employee.
	 * @returns A Promise that resolves to the result of the deletion operation.
	 */
	async deleteEmployeeCriterion(creationId: string, employeeId: string): Promise<DeleteResult> {
		if (!creationId) throw new BadRequestException('Criterion ID is required.');
		const { employee, scope } = await this.criteriaOwner(employeeId);
		const repository = this.typeOrmEmployeeUpworkJobsSearchCriterionRepository;
		const result = await repository.delete({ id: creationId, ...scope });
		if (result.affected === 0) throw new NotFoundException('Employee criterion not found.');
		if (result.affected !== 1)
			throw new ConflictException('Could not confirm local removal. Refresh the criteria.');
		// A confirmed removal can intentionally leave no active rows. The usual scoped approval
		// and revision gates still apply, and a failed receipt must not trigger a repeat deletion.
		await syncSavedCriteria(this.gauzyAIService, employee, repository, true);
		return result;
	}

	/**
	 * Deletes the job preset criterion with the specified ID.
	 * @param creationId The ID of the job preset criterion to be deleted.
	 * @returns A Promise that resolves to the result of the deletion operation.
	 */
	async deleteJobPresetCriterion(creationId: string) {
		const scope = { id: creationId, tenantId: this.requireTenantId() };
		const criterion = await this.typeOrmJobPresetUpworkJobSearchCriterionRepository.findOneBy(scope);
		if (criterion && !isWithinOrganizationBoundary(criterion.organizationId)) {
			throw new NotFoundException('Job preset criterion not found');
		}
		// Delete the job preset criterion with the specified ID, in the caller's tenant only
		return await this.typeOrmJobPresetUpworkJobSearchCriterionRepository.delete(scope);
	}
}

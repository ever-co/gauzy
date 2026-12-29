import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { CommandHandler, ICommandHandler } from '@nestjs/cqrs';
import { FindOptionsWhere, In } from 'typeorm';
import { Employee, isWithinOrganizationBoundary, RequestContext, TypeOrmEmployeeRepository } from '@gauzy/core';
import { JobPresetUpworkJobSearchCriterion } from '../../job-preset-upwork-job-search-criterion.entity';
import { JobPreset } from '../../job-preset.entity';
import { CreateJobPresetCommand } from '../create-job-preset.command';
import { TypeOrmJobPresetRepository } from '../../repository/type-orm-job-preset.repository';
import { TypeOrmJobPresetUpworkJobSearchCriterionRepository } from '../../repository/type-orm-job-preset-upwork-job-search-criterion.repository';
import { ID, IJobPreset, PermissionsEnum } from '@gauzy/contracts';
import { assertCriterionReferences } from './criterion-references';

@CommandHandler(CreateJobPresetCommand)
export class CreateJobPresetHandler implements ICommandHandler<CreateJobPresetCommand> {
	constructor(
		private readonly typeOrmJobPresetRepository: TypeOrmJobPresetRepository,
		private readonly typeOrmJobPresetUpworkJobSearchCriterionRepository: TypeOrmJobPresetUpworkJobSearchCriterionRepository,
		private readonly typeOrmEmployeeRepository: TypeOrmEmployeeRepository
	) {}

	/**
	 * Executes the command to create a job preset.
	 *
	 * @param command The command containing the input data for creating the job preset.
	 * @returns A Promise that resolves to the created job preset.
	 */
	public async execute(command: CreateJobPresetCommand): Promise<JobPreset> {
		const { input } = command;

		// The caller's tenant, and no other: the writes below go through raw repositories, which scope nothing
		const tenantId = RequestContext.currentTenantId();
		if (!tenantId) {
			throw new ForbiddenException('Tenant context is required');
		}
		input.tenantId = tenantId;

		// An id updates a preset, which must be one of this tenant: a raw `save` with the id of another tenant's
		// preset updated that preset and moved it into this tenant
		if (input.id) {
			const existing = await this.typeOrmJobPresetRepository.findOneBy({ id: input.id, tenantId });
			if (!existing || !isWithinOrganizationBoundary(existing.organizationId)) {
				throw new NotFoundException('Job preset not found');
			}
		}

		const employees = await this.employeeLinks(input, tenantId);

		// Before the preset is saved, so a refused criterion leaves no preset behind without it
		await assertCriterionReferences(
			this.typeOrmJobPresetUpworkJobSearchCriterionRepository,
			input.jobPresetCriterions ?? [],
			tenantId
		);

		// Create a new job preset
		const jobPreset = new JobPreset({ ...input, employees });
		delete jobPreset.jobPresetCriterions; // Remove jobPresetCriterions property from input
		// Saving a preset moves every row named here onto it, whoever owns it. Their own routes write them.
		delete jobPreset.employeeCriterions;
		await this.typeOrmJobPresetRepository.save(jobPreset);

		// Prepare job preset criteria
		let jobPresetCriterion: JobPresetUpworkJobSearchCriterion[] = [];
		if (input.jobPresetCriterions && input.jobPresetCriterions.length > 0) {
			// New rows of this preset: the preset's criteria are replaced below, so a criterion id from the request
			// would only update a row of another preset (or tenant) through the raw `save`, and a relation object
			// from the request would be stored in preference to the id stated beside it
			jobPresetCriterion = input.jobPresetCriterions.map(
				(criterion) =>
					new JobPresetUpworkJobSearchCriterion({
						...criterion,
						id: undefined,
						jobPreset: undefined,
						jobPresetId: jobPreset.id,
						tenant: undefined,
						tenantId,
						organization: undefined,
						organizationId: jobPreset.organizationId
					})
			);

			// Delete existing job preset criteria
			await this.typeOrmJobPresetUpworkJobSearchCriterionRepository.delete({
				jobPresetId: jobPreset.id
			});

			// Save new job preset criteria
			await this.typeOrmJobPresetUpworkJobSearchCriterionRepository.save(jobPresetCriterion);

			// Update job preset with the new job preset criteria
			jobPreset.jobPresetCriterions = jobPresetCriterion;
		}

		return jobPreset;
	}

	/**
	 * The employees the preset is linked to, reduced to their ids. `JobPreset.employees` cascades, so any other member
	 * of the request would be written onto the employee its id names, in whatever tenant that employee is.
	 *
	 * @param input The preset as requested.
	 * @param tenantId The caller's tenant.
	 * @returns The links to save, or what the request states when it names no employee.
	 */
	private async employeeLinks(input: IJobPreset, tenantId: ID): Promise<IJobPreset['employees']> {
		const { id: jobPresetId, employees, organizationId } = input;
		if (jobPresetId && !employees) {
			return employees;
		}

		const employeeIds = new Set((employees ?? []).map(({ id }) => id));

		// Without the permission to change the selected employee, a preset is linked to the caller's own employee
		if (!RequestContext.hasPermission(PermissionsEnum.CHANGE_SELECTED_EMPLOYEE)) {
			const ownEmployeeId = RequestContext.currentEmployeeId();
			const namesAnother = [...employeeIds].some((id) => id !== ownEmployeeId);
			if (namesAnother) {
				throw new ForbiddenException('Cannot select another employee.');
			}
			if (ownEmployeeId) {
				employeeIds.add(ownEmployeeId);
			}
		}

		if (employeeIds.size === 0) {
			return employees;
		}

		const ids = [...employeeIds];
		const areAllIds = ids.every((id) => typeof id === 'string' && id.length > 0);
		if (!areAllIds) {
			throw new NotFoundException('Employee not found');
		}

		const where: FindOptionsWhere<Employee> = { id: In(ids), tenantId };
		if (organizationId) {
			where.organizationId = organizationId;
		}
		const found = await this.typeOrmEmployeeRepository.find({ where, select: { id: true } });
		if (found.length !== ids.length) {
			throw new NotFoundException('Employee not found');
		}

		return found.map(({ id }) => ({ id }));
	}
}

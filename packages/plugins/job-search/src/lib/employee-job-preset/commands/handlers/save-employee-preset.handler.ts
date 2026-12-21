import { In } from 'typeorm';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { CommandHandler, ICommandHandler } from '@nestjs/cqrs';
import { GauzyAIService } from '@gauzy/plugin-integration-ai';
import { parseFindOptionsRelations, TypeOrmEmployeeRepository } from '@gauzy/core';
import { employeeCriteriaWriteTarget } from '../../employee-criteria-target';
import { EmployeeUpworkJobsSearchCriterion } from '../../employee-upwork-jobs-search-criterion.entity';
import { JobPreset } from '../../job-preset.entity';
import { SaveEmployeePresetCommand } from '../save-employee-preset.command';
import { presetCriterionForEmployee } from './preset-criterion-for-employee';
import { criterionOrganization, syncSavedCriteria } from './sync-saved-criteria';
import { TypeOrmJobPresetRepository } from '../../repository/type-orm-job-preset.repository';
import { TypeOrmEmployeeUpworkJobsSearchCriterionRepository } from '../../repository/type-orm-employee-upwork-jobs-search-criterion.repository';

@CommandHandler(SaveEmployeePresetCommand)
export class SaveEmployeePresetHandler implements ICommandHandler<SaveEmployeePresetCommand> {
	constructor(
		private readonly _typeOrmJobPresetRepository: TypeOrmJobPresetRepository,
		private readonly _typeOrmEmployeeRepository: TypeOrmEmployeeRepository,
		private readonly _typeOrmEmployeeUpworkJobsSearchCriterionRepository: TypeOrmEmployeeUpworkJobsSearchCriterionRepository,
		private readonly _gauzyAIService: GauzyAIService
	) {}

	/**
	 * Saves employee presets and syncs job search criteria.
	 *
	 * @param command The SaveEmployeePresetCommand object containing input data.
	 * @returns A Promise resolving to an array of JobPreset objects.
	 */
	public async execute(command: SaveEmployeePresetCommand): Promise<JobPreset[]> {
		const { input } = command;
		// Validate the full target before the raw criteria replacement in the transaction below.
		const where = employeeCriteriaWriteTarget(input);
		const { id: employeeId, tenantId } = where;
		if (!Array.isArray(input.jobPresetIds) || input.jobPresetIds.length === 0) {
			throw new BadRequestException('jobPresetIds is required');
		}

		// Find the employee with related data — scoped to the caller's tenant.
		let employee = await this._typeOrmEmployeeRepository.findOne({
			where,
			relations: parseFindOptionsRelations(['customFields.jobPresets'])
		});
		if (!employee) {
			throw new NotFoundException(`Employee with id ${employeeId} not found`);
		}

		// Find ALL requested job presets with their criteria — in this tenant. Every requested id must
		// resolve, or a foreign / unknown preset id would be stored on the employee anyway.
		const jobPresetIds = [...new Set(input.jobPresetIds)];
		const jobPresets = await this._typeOrmJobPresetRepository.find({
			where: { id: In(jobPresetIds), tenantId },
			relations: { jobPresetCriterions: true }
		});
		if (
			jobPresets.length !== jobPresetIds.length ||
			jobPresets.some(
				(preset) =>
					(preset.organizationId && preset.organizationId !== employee.organizationId) ||
					!Array.isArray(preset.jobPresetCriterions) ||
					preset.jobPresetCriterions.some(
						(item) =>
							item.tenantId !== tenantId ||
							(item.organizationId && item.organizationId !== employee.organizationId)
					)
			)
		) {
			throw new NotFoundException('Job preset not found');
		}

		// Map every preset's criteria to employee criterions
		const employeeCriterions = jobPresets.flatMap((jobPreset) =>
			(jobPreset.jobPresetCriterions ?? []).map(
				(item) =>
					new EmployeeUpworkJobsSearchCriterion({
						...presetCriterionForEmployee(item, employeeId),
						tenantId,
						organizationId: employee.organizationId
					})
			)
		);

		// Update employee custom fields with the (verified) job presets
		employee.customFields['jobPresets'] = jobPresets.map(({ id }) => new JobPreset({ id }));
		// Commit the preset selection and its rows together. Keep network I/O out of this transaction.
		await this._typeOrmEmployeeRepository.manager.transaction(async (manager) => {
			await manager.save(employee);
			const criteria = manager.getRepository(EmployeeUpworkJobsSearchCriterion);
			await criteria.delete({
				employeeId,
				tenantId,
				organizationId: criterionOrganization(employee.organizationId)
			});
			await criteria.save(employeeCriterions);
		});
		await syncSavedCriteria(
			this._gauzyAIService,
			employee,
			this._typeOrmEmployeeUpworkJobsSearchCriterionRepository,
			employeeCriterions.length === 0
		);

		// Find the employee with related data
		employee = await this._typeOrmEmployeeRepository.findOne({
			where,
			relations: parseFindOptionsRelations(['customFields.jobPresets'])
		});

		return employee.customFields['jobPresets'];
	}
}

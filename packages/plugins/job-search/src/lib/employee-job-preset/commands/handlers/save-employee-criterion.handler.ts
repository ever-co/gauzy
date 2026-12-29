import { BadRequestException, NotFoundException } from '@nestjs/common';
import { CommandHandler, ICommandHandler } from '@nestjs/cqrs';
import { GauzyAIService } from '@gauzy/plugin-integration-ai';
import { IMatchingCriterions } from '@gauzy/contracts';
import { TypeOrmEmployeeRepository } from '@gauzy/core';
import { employeeCriteriaWriteTarget } from '../../employee-criteria-target';
import { EmployeeUpworkJobsSearchCriterion } from '../../employee-upwork-jobs-search-criterion.entity';
import { SaveEmployeeCriterionCommand } from '../save-employee-criterion.command';
import { TypeOrmEmployeeUpworkJobsSearchCriterionRepository } from '../../repository/type-orm-employee-upwork-jobs-search-criterion.repository';
import { TypeOrmJobPresetRepository } from '../../repository/type-orm-job-preset.repository';
import { assertCriterionReferences } from './criterion-references';
import { criterionOrganization, syncSavedCriteria } from './sync-saved-criteria';

@CommandHandler(SaveEmployeeCriterionCommand)
export class SaveEmployeeCriterionHandler implements ICommandHandler<SaveEmployeeCriterionCommand> {
	constructor(
		private readonly typeOrmEmployeeRepository: TypeOrmEmployeeRepository,
		private readonly typeOrmEmployeeUpworkJobsSearchCriterionRepository: TypeOrmEmployeeUpworkJobsSearchCriterionRepository,
		private readonly _gauzyAIService: GauzyAIService,
		private readonly typeOrmJobPresetRepository: TypeOrmJobPresetRepository
	) {}

	/**
	 * Executes the logic to save employee criterion.
	 * @param command The command containing the input data.
	 * @returns Promise<IMatchingCriterions> A promise resolving to the created matching criterion.
	 */
	public async execute(command: SaveEmployeeCriterionCommand): Promise<IMatchingCriterions> {
		const { input } = command;

		const where = employeeCriteriaWriteTarget(input);
		const { id: employeeId, tenantId, organizationId } = where;
		const employee = await this.typeOrmEmployeeRepository.findOne({ where });
		if (!employee) {
			throw new NotFoundException('Employee not found in the selected organization.');
		}
		for (const id of [input.id, input.jobPresetId, input.categoryId, input.occupationId]) {
			if (id != null && (typeof id !== 'string' || !id.trim()))
				throw new BadRequestException('Invalid criterion reference.');
		}

		// A preset must be one of this tenant, and an id may only name one of this employee's own criteria: the
		// raw `save` below updates whatever row the id names, in any tenant, and moves it into this one
		if (input.jobPresetId) {
			const preset = await this.typeOrmJobPresetRepository.findOneBy({ id: input.jobPresetId, tenantId });
			if (!preset || (preset.organizationId && preset.organizationId !== employee.organizationId)) {
				throw new NotFoundException('Job preset not found');
			}
		}
		if (
			input.id &&
			!(await this.typeOrmEmployeeUpworkJobsSearchCriterionRepository.findOneBy({
				id: input.id,
				employeeId,
				organizationId: criterionOrganization(employee.organizationId),
				tenantId
			}))
		) {
			throw new NotFoundException('Employee job search criterion not found');
		}

		// TypeORM can take a foreign key from a nested relation in preference to the scalar ID.
		// Never pass request-supplied relations or ownership fields to the raw save.
		const { id, jobPresetId, categoryId, occupationId, keyword, jobType } = input;
		await assertCriterionReferences(
			this.typeOrmEmployeeUpworkJobsSearchCriterionRepository,
			[{ categoryId, occupationId }],
			tenantId
		);
		const creation = new EmployeeUpworkJobsSearchCriterion({
			id,
			jobPresetId,
			categoryId,
			occupationId,
			keyword,
			jobType,
			employeeId,
			tenantId,
			organizationId
		});
		const saved = await this.typeOrmEmployeeUpworkJobsSearchCriterionRepository.save(creation);

		await syncSavedCriteria(
			this._gauzyAIService,
			employee,
			this.typeOrmEmployeeUpworkJobsSearchCriterionRepository,
			false,
			saved.id
		);

		return saved;
	}
}

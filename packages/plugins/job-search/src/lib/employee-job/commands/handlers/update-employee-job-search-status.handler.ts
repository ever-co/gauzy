import { CommandHandler, ICommandHandler } from '@nestjs/cqrs';
import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { UpdateResult } from 'typeorm';
import { ID, IEmployee, PermissionsEnum } from '@gauzy/contracts';
import { EmployeeService, RequestContext } from '@gauzy/core';
import { UpdateEmployeeJobSearchStatusCommand } from '../update-employee-job-search-status.command';

@CommandHandler(UpdateEmployeeJobSearchStatusCommand)
export class UpdateEmployeeJobSearchStatusHandler implements ICommandHandler<UpdateEmployeeJobSearchStatusCommand> {
	private readonly employeeService: EmployeeService;

	constructor(employeeService: EmployeeService) {
		this.employeeService = employeeService;
	}

	/**
	 * Executes the command to update an employee's job search status.
	 *
	 * @param command - The command containing the employee ID and input data.
	 * @returns A promise resolving to the updated employee or the update result.
	 */
	public async execute(command: UpdateEmployeeJobSearchStatusCommand): Promise<IEmployee | UpdateResult> {
		const { input } = command;
		const { isJobSearchActive } = input;

		const employeeId = this.targetEmployee(command.employeeId);
		const tenantId = RequestContext.currentTenantId();
		const organizationId = RequestContext.currentOrganizationId();
		// Never query with an empty id: `where: { id: null }` used to drop the predicate and resolve
		// to an arbitrary employee of the tenant.
		if (!employeeId) {
			throw new BadRequestException('Employee context is required to update the job search status.');
		}
		if (!tenantId) {
			throw new BadRequestException('Tenant context is required to update the job search status.');
		}

		if (!organizationId || (input.organizationId && input.organizationId !== organizationId)) {
			throw new BadRequestException('Matching organization context is required to update the job search status.');
		}

		// A local availability setting is not permission to send profiles or start a remote worker.
		const employee = await this.employeeService.findOneByIdString(employeeId, {
			where: { organizationId, tenantId }
		});

		// Check if employee was found
		if (!employee) {
			throw new BadRequestException('Employee not found in the selected organization.');
		}

		const result = await this.employeeService.update(
			{ id: employeeId, tenantId, organizationId },
			{ isJobSearchActive }
		);
		if (!result || ('affected' in result && result.affected === 0)) {
			throw new NotFoundException('Employee availability was not updated.');
		}
		return result;
	}

	private targetEmployee(requested: ID) {
		// currentEmployeeId() intentionally returns null for users who can select other
		// employees. Their authenticated account still identifies their own profile.
		const current = RequestContext.currentEmployeeId() ?? RequestContext.currentUser()?.employeeId;
		if (!RequestContext.hasPermission(PermissionsEnum.CHANGE_SELECTED_EMPLOYEE)) return current;
		// The endpoint also accepts PROFILE_EDIT. That grant alone does not permit editing another employee.
		if (current !== requested && !RequestContext.hasPermission(PermissionsEnum.ORG_EMPLOYEES_EDIT)) {
			throw new ForbiddenException('Permission to edit other employees is required.');
		}
		return requested;
	}
}

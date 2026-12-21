import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { PermissionsEnum } from '@gauzy/contracts';
import { RequestContext } from '@gauzy/core';
import { JobSearchPresetController } from './job-search-preset.controller';
import { EmployeeJobPostController } from '../employee-job/employee-job.controller';
import { UpdateEmployeeJobSearchStatusHandler } from '../employee-job/commands/handlers/update-employee-job-search-status.handler';
import { UpdateEmployeeJobSearchStatusCommand } from '../employee-job/commands/update-employee-job-search-status.command';

jest.mock('@gauzy/contracts', () => ({
	PermissionsEnum: {
		ORG_JOB_MATCHING_VIEW: 'matching',
		CHANGE_SELECTED_EMPLOYEE: 'select',
		ORG_EMPLOYEES_EDIT: 'edit'
	}
}));
jest.mock('@gauzy/core', () => ({
	EmployeeService: jest.fn(),
	PermissionGuard: jest.fn(),
	TenantPermissionGuard: jest.fn(),
	Permissions: () => jest.fn(),
	UUIDValidationPipe: jest.fn(),
	UseValidationPipe: () => jest.fn(),
	RequestContext: {
		currentTenantId: jest.fn(),
		currentOrganizationId: jest.fn(),
		currentEmployeeId: jest.fn(),
		currentUser: jest.fn(),
		hasPermission: jest.fn()
	}
}));
jest.mock('@gauzy/plugin-integration-ai', () => ({ GauzyAIService: jest.fn() }));
jest.mock('./job-preset.service', () => ({ JobPresetService: jest.fn() }));
jest.mock('./job-preset.entity', () => ({ JobPreset: jest.fn() }));
jest.mock('./job-preset-upwork-job-search-criterion.entity', () => ({ JobPresetUpworkJobSearchCriterion: jest.fn() }));
jest.mock('./dto', () => ({}));
jest.mock('../employee-job/dto', () => ({}));
jest.mock('../employee-job/employee-job.service', () => ({ EmployeeJobPostService: jest.fn() }));
jest.mock('../employee-job/employee-job.entity', () => ({ EmployeeJobPost: jest.fn() }));
jest.mock('../employee-job/queries', () => ({ GetEmployeeJobStatisticsQuery: jest.fn() }));

beforeEach(() => {
	jest.mocked(RequestContext.currentTenantId).mockReturnValue('tenant');
	jest.mocked(RequestContext.currentEmployeeId).mockReturnValue('own');
	jest.mocked(RequestContext.currentUser).mockReturnValue({ employeeId: 'own' } as never);
	jest.mocked(RequestContext.currentOrganizationId).mockReturnValue('org');
	jest.mocked(RequestContext.hasPermission).mockReturnValue(false);
});

it('lists presets without looking up staff or forwarding profiles', async () => {
	const getAll = jest.fn().mockResolvedValue([{ id: 'preset' }]);
	const findAllActive = jest.fn().mockResolvedValue([{ user: { hash: 'private-hash' } }]);
	const syncEmployees = jest.fn();
	const controller = Object.assign(Object.create(JobSearchPresetController.prototype), {
		jobPresetService: { getAll },
		employeeService: { findAllActive },
		gauzyAIService: { syncEmployees }
	});
	await expect(controller.getAll({})).resolves.toEqual([{ id: 'preset' }]);
	expect(getAll).toHaveBeenCalledWith({});
	expect(findAllActive).not.toHaveBeenCalled();
	expect(syncEmployees).not.toHaveBeenCalled();
});

function fixture() {
	const findOneByIdString = jest.fn().mockResolvedValue({ id: 'own', tenantId: 'tenant', organizationId: 'org' });
	const update = jest.fn().mockResolvedValue({ affected: 1 });
	const syncEmployees = jest.fn().mockResolvedValue(true);
	const updateEmployeeStatus = jest.fn();
	const handler = Object.assign(Object.create(UpdateEmployeeJobSearchStatusHandler.prototype), {
		employeeService: { findOneByIdString, update },
		gauzyAIService: { syncEmployees, updateEmployeeStatus }
	});
	const run = (isJobSearchActive: boolean, employeeId = 'someone-else') =>
		handler.execute(
			new UpdateEmployeeJobSearchStatusCommand(employeeId, {
				tenantId: 'body-tenant',
				organizationId: 'org',
				isJobSearchActive
			} as never)
		);
	return { run, findOneByIdString, update, syncEmployees, updateEmployeeStatus };
}

it.each([true, false])('keeps job search status %s local, scoped and free of user credentials', async (active) => {
	const { run, findOneByIdString, update, syncEmployees, updateEmployeeStatus } = fixture();
	await expect(run(active)).resolves.toEqual({ affected: 1 });
	expect(findOneByIdString).toHaveBeenCalledWith('own', { where: { tenantId: 'tenant', organizationId: 'org' } });
	expect(update).toHaveBeenCalledWith(
		{ id: 'own', tenantId: 'tenant', organizationId: 'org' },
		{ isJobSearchActive: active }
	);
	expect(syncEmployees).not.toHaveBeenCalled();
	expect(updateEmployeeStatus).not.toHaveBeenCalled();
});

it('rejects a tenant supplied only in the request body', async () => {
	jest.mocked(RequestContext.currentTenantId).mockReturnValue(null);
	const { run, findOneByIdString, update, syncEmployees } = fixture();
	await expect(run(true)).rejects.toBeInstanceOf(BadRequestException);
	expect(findOneByIdString).not.toHaveBeenCalled();
	expect(update).not.toHaveBeenCalled();
	expect(syncEmployees).not.toHaveBeenCalled();
});

it('cannot use a profile grant to edit another employee', async () => {
	jest.mocked(RequestContext.currentEmployeeId).mockReturnValue(null);
	jest.mocked(RequestContext.hasPermission).mockImplementation(
		(permission) => permission === PermissionsEnum.CHANGE_SELECTED_EMPLOYEE
	);
	const { run, findOneByIdString, update } = fixture();
	await expect(run(true)).rejects.toBeInstanceOf(ForbiddenException);
	expect(findOneByIdString).not.toHaveBeenCalled();
	expect(update).not.toHaveBeenCalled();
});

it('allows a user with selection permission to edit their own profile without an organization edit grant', async () => {
	jest.mocked(RequestContext.currentEmployeeId).mockReturnValue(null);
	jest.mocked(RequestContext.hasPermission).mockImplementation(
		(permission) => permission === PermissionsEnum.CHANGE_SELECTED_EMPLOYEE
	);
	const { run, update } = fixture();
	await expect(run(false, 'own')).resolves.toEqual({ affected: 1 });
	expect(update).toHaveBeenCalledWith(
		{ id: 'own', tenantId: 'tenant', organizationId: 'org' },
		{ isJobSearchActive: false }
	);
});

it('preserves selected employee updates by authorized editors within the current organization', async () => {
	jest.mocked(RequestContext.hasPermission).mockReturnValue(true);
	const { run, findOneByIdString, update } = fixture();
	findOneByIdString.mockResolvedValueOnce({ id: 'someone-else' });
	await expect(run(true)).resolves.toEqual({ affected: 1 });
	expect(update).toHaveBeenCalledWith(
		{ id: 'someone-else', tenantId: 'tenant', organizationId: 'org' },
		{ isJobSearchActive: true }
	);
});

it.each([null, 'elsewhere'])('rejects missing or mismatched organization context %s', async (organization) => {
	jest.mocked(RequestContext.currentOrganizationId).mockReturnValue(organization);
	const { run, findOneByIdString, update } = fixture();
	await expect(run(true)).rejects.toBeInstanceOf(BadRequestException);
	expect(findOneByIdString).not.toHaveBeenCalled();
	expect(update).not.toHaveBeenCalled();
});

it('does not report a concurrent local removal as a successful update', async () => {
	const { run, update } = fixture();
	update.mockResolvedValueOnce({ affected: 0 });
	await expect(run(false)).rejects.toBeInstanceOf(NotFoundException);
});

it('reports a local write with explicit remote skip and propagates local failures', async () => {
	const execute = jest
		.fn()
		.mockResolvedValueOnce({ affected: 1 })
		.mockRejectedValueOnce(new Error('local write failed'));
	const controller = new EmployeeJobPostController({} as never, { execute } as never, {} as never);
	const input = { isJobSearchActive: false } as never;
	await expect(controller.updateJobSearchStatus('own', input)).resolves.toEqual({
		affected: 1,
		gauzyAISync: 'skipped'
	});
	await expect(controller.updateJobSearchStatus('own', input)).rejects.toThrow('local write failed');
});

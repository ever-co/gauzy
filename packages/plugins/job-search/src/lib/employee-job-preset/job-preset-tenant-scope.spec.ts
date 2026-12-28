// `@gauzy/core` and the AI plugin drag in the whole entity graph: stand-ins are enough here.
// Every name is usable as a decorator factory; the base entity copies its input as the real one does.
const mockContext = {
	tenantId: 'tenant-1' as string | null,
	organizationId: 'org' as string | null,
	hasPermission: true,
	/** The one organization the caller reaches, or null for a tenant admin, who reaches them all. */
	boundary: null as string | null
};

jest.mock('@gauzy/core', () => {
	function stub(this: unknown) {
		return new.target ? undefined : () => undefined;
	}
	class TenantOrganizationBaseEntity {
		constructor(input?: object) {
			if (input) Object.assign(this, input);
		}
	}
	const target: Record<string, unknown> = {
		TenantOrganizationBaseEntity,
		MultiORMEnum: { MikroORM: 'mikro', TypeORM: 'type' },
		RequestContext: {
			currentTenantId: () => mockContext.tenantId,
			currentOrganizationId: () => mockContext.organizationId,
			hasPermission: () => mockContext.hasPermission,
			currentEmployeeId: () => 'employee-own',
			currentUser: () => null
		},
		parseFindOptionsRelations: () => ({}),
		isWithinOrganizationBoundary: (organizationId?: string | null) =>
			!mockContext.boundary || !organizationId || organizationId === mockContext.boundary
	};
	return new Proxy(target, {
		get: (object, name: string) => (name in object ? object[name] : name === '__esModule' ? true : stub)
	});
});
jest.mock('@gauzy/plugin-integration-ai', () => ({ GauzyAIService: class GauzyAIService {} }));

import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { Equal, In, IsNull, Or } from 'typeorm';
import { CreateJobPresetCommand } from './commands/create-job-preset.command';
import { SaveEmployeeCriterionCommand } from './commands/save-employee-criterion.command';
import { SavePresetCriterionCommand } from './commands/save-preset-criterion.command';
import { CreateJobPresetHandler } from './commands/handlers/create-job-preset.handler';
import { SaveEmployeeCriterionHandler } from './commands/handlers/save-employee-criterion.handler';
import { SavePresetCriterionHandler } from './commands/handlers/save-preset-criterion.handler';
import { JobPresetService } from './job-preset.service';

/**
 * The job preset routes reach raw TypeORM repositories, which scope nothing to the tenant. A preset or criterion id
 * of another tenant was read, deleted, or, through `save` with that id, updated and moved into the caller's tenant.
 * Every id from a request must now name a row of the caller's tenant.
 */
const repository = (found: unknown = null) => ({
	findOneBy: jest.fn().mockResolvedValue(found),
	findOne: jest.fn().mockResolvedValue(found),
	findBy: jest.fn().mockResolvedValue([]),
	find: jest.fn().mockResolvedValue([]),
	save: jest.fn(),
	delete: jest.fn()
});

beforeEach(() => {
	mockContext.tenantId = 'tenant-1';
	mockContext.organizationId = 'org';
	mockContext.hasPermission = true;
	mockContext.boundary = null;
});

describe('CreateJobPresetHandler', () => {
	const build = (existingPreset: unknown, foundEmployees: unknown[] = []) => {
		const presets = repository(existingPreset);
		const criteria = repository();
		const employees = repository();
		employees.find.mockResolvedValue(foundEmployees);
		const handler = new CreateJobPresetHandler(presets as any, criteria as any, employees as any);
		return { handler, presets, criteria, employees };
	};

	it("refuses an id that names another tenant's preset, and saves nothing", async () => {
		const { handler, presets } = build(null);

		await expect(
			handler.execute(new CreateJobPresetCommand({ id: 'foreign-preset', name: 'x', employees: [] } as any))
		).rejects.toBeInstanceOf(NotFoundException);
		expect(presets.findOneBy).toHaveBeenCalledWith({ id: 'foreign-preset', tenantId: 'tenant-1' });
		expect(presets.save).not.toHaveBeenCalled();
	});

	it("updates a preset of the caller's tenant", async () => {
		const { handler, presets } = build({ id: 'own-preset', tenantId: 'tenant-1' });

		await handler.execute(new CreateJobPresetCommand({ id: 'own-preset', name: 'x', employees: [] } as any));

		expect(presets.save).toHaveBeenCalledWith(expect.objectContaining({ id: 'own-preset', tenantId: 'tenant-1' }));
	});

	it("refuses a preset of an organization outside the caller's reach", async () => {
		mockContext.boundary = 'organization-1';
		const { handler, presets } = build({ id: 'preset', organizationId: 'organization-2' });

		await expect(
			handler.execute(new CreateJobPresetCommand({ id: 'preset', name: 'x', employees: [] } as any))
		).rejects.toBeInstanceOf(NotFoundException);
		expect(presets.save).not.toHaveBeenCalled();
	});

	it("saves the preset's criteria as new rows of the preset's tenant and organization", async () => {
		const { handler, criteria } = build(null);

		await handler.execute(
			new CreateJobPresetCommand({
				name: 'x',
				organizationId: 'organization-1',
				tenantId: 'tenant-2',
				employees: [],
				jobPresetCriterions: [{ id: 'foreign-criterion', tenantId: 'tenant-2', keyword: 'angular' }]
			} as any)
		);

		const [saved] = criteria.save.mock.calls[0][0];
		expect(saved.id).toBeUndefined();
		expect(saved).toMatchObject({ keyword: 'angular', tenantId: 'tenant-1', organizationId: 'organization-1' });
	});

	it('keeps a criterion on the preset being saved, whatever relation objects the request carries', async () => {
		const { handler, criteria } = build(null);

		await handler.execute(
			new CreateJobPresetCommand({
				name: 'x',
				organizationId: 'organization-1',
				jobPresetCriterions: [
					{
						keyword: 'angular',
						jobPreset: { id: 'foreign-preset' },
						tenant: { id: 'tenant-2' },
						organization: { id: 'foreign-organization' }
					}
				]
			} as any)
		);

		const [saved] = criteria.save.mock.calls[0][0];
		expect(saved).toMatchObject({ tenantId: 'tenant-1', organizationId: 'organization-1' });
		expect(saved.jobPreset).toBeUndefined();
		expect(saved.tenant).toBeUndefined();
		expect(saved.organization).toBeUndefined();
	});

	it('links the employees it is given by id, and writes nothing else onto them', async () => {
		const { handler, presets, employees } = build(null, [{ id: 'employee-1' }]);

		await handler.execute(
			new CreateJobPresetCommand({
				name: 'x',
				organizationId: 'organization-1',
				employees: [{ id: 'employee-1', tenantId: 'tenant-1', billRateValue: 1, userId: 'another-user' }]
			} as any)
		);

		expect(employees.find).toHaveBeenCalledWith({
			where: { id: In(['employee-1']), tenantId: 'tenant-1', organizationId: 'organization-1' },
			select: { id: true }
		});
		expect(presets.save.mock.calls[0][0].employees).toEqual([{ id: 'employee-1' }]);
	});

	it.each([
		['is not one of the organization', { id: 'foreign-employee' }],
		['has no id', { userId: 'another-user' }]
	])('refuses an employee who %s, and saves nothing', async (_case, employee) => {
		const { handler, presets } = build(null, []);

		await expect(
			handler.execute(new CreateJobPresetCommand({ name: 'x', employees: [employee] } as any))
		).rejects.toBeInstanceOf(NotFoundException);
		expect(presets.save).not.toHaveBeenCalled();
	});

	it('leaves the employees of a preset alone when an update names none', async () => {
		const { handler, presets, employees } = build({ id: 'own-preset', tenantId: 'tenant-1' });

		await handler.execute(new CreateJobPresetCommand({ id: 'own-preset' } as any));

		expect(presets.save.mock.calls[0][0].employees).toBeUndefined();
		expect(employees.find).not.toHaveBeenCalled();
	});

	it('links the own employee of a caller who may not select another, and refuses a colleague', async () => {
		mockContext.hasPermission = false;
		const own = build(null, [{ id: 'employee-own' }]);

		await own.handler.execute(new CreateJobPresetCommand({ name: 'x' } as any));
		expect(own.presets.save.mock.calls[0][0].employees).toEqual([{ id: 'employee-own' }]);

		const colleague = build(null, [{ id: 'employee-2' }]);
		await expect(
			colleague.handler.execute(new CreateJobPresetCommand({ name: 'x', employees: [{ id: 'employee-2' }] } as any))
		).rejects.toBeInstanceOf(ForbiddenException);
		expect(colleague.presets.save).not.toHaveBeenCalled();
	});

	it('does not move employee criteria onto the preset', async () => {
		const { handler, presets } = build(null);

		await handler.execute(
			new CreateJobPresetCommand({ name: 'x', employeeCriterions: [{ id: 'foreign-criterion' }] } as any)
		);

		expect(presets.save.mock.calls[0][0]).not.toHaveProperty('employeeCriterions');
	});

	it('fails closed without a tenant', async () => {
		mockContext.tenantId = null;
		const { handler, presets } = build(null);

		await expect(
			handler.execute(new CreateJobPresetCommand({ name: 'x', tenantId: 'tenant-2', employees: [] } as any))
		).rejects.toBeInstanceOf(ForbiddenException);
		expect(presets.save).not.toHaveBeenCalled();
	});
});

describe('SavePresetCriterionHandler', () => {
	const build = (preset: unknown, criterion: unknown = null) => {
		const presets = repository(preset);
		const criteria = repository(criterion);
		const handler = new SavePresetCriterionHandler(repository() as any, criteria as any, presets as any);
		return { handler, presets, criteria };
	};

	it('refuses a preset of another tenant, and saves nothing', async () => {
		const { handler, presets, criteria } = build(null);

		await expect(
			handler.execute(new SavePresetCriterionCommand({ jobPresetId: 'foreign-preset', keyword: 'x' } as any))
		).rejects.toBeInstanceOf(NotFoundException);
		expect(presets.findOneBy).toHaveBeenCalledWith({ id: 'foreign-preset', tenantId: 'tenant-1' });
		expect(criteria.save).not.toHaveBeenCalled();
	});

	it("refuses a criterion id that is not one of the preset's own", async () => {
		const { handler, criteria } = build({ id: 'own-preset', organizationId: 'organization-1' }, null);

		await expect(
			handler.execute(
				new SavePresetCriterionCommand({ id: 'foreign-criterion', jobPresetId: 'own-preset' } as any)
			)
		).rejects.toBeInstanceOf(NotFoundException);
		expect(criteria.findOneBy).toHaveBeenCalledWith({
			id: 'foreign-criterion',
			jobPresetId: 'own-preset',
			tenantId: 'tenant-1'
		});
		expect(criteria.save).not.toHaveBeenCalled();
	});

	it("refuses a preset of an organization outside the caller's reach", async () => {
		mockContext.boundary = 'organization-1';
		const { handler, criteria } = build({ id: 'preset', organizationId: 'organization-2' });

		await expect(
			handler.execute(new SavePresetCriterionCommand({ jobPresetId: 'preset', keyword: 'x' } as any))
		).rejects.toBeInstanceOf(NotFoundException);
		expect(criteria.save).not.toHaveBeenCalled();
	});

	it("saves a criterion of the caller's own preset", async () => {
		const { handler, criteria } = build({ id: 'own-preset', organizationId: 'organization-1' });

		await handler.execute(
			new SavePresetCriterionCommand({
				jobPresetId: 'own-preset',
				organizationId: 'organization-1',
				keyword: 'x'
			} as any)
		);

		expect(criteria.save).toHaveBeenCalledWith(
			expect.objectContaining({ jobPresetId: 'own-preset', tenantId: 'tenant-1' })
		);
	});

	it('does not let a relation object of the request replace the preset or the tenant it checked', async () => {
		const { handler, criteria } = build({ id: 'own-preset', organizationId: 'organization-1' });

		await handler.execute(
			new SavePresetCriterionCommand({
				jobPresetId: 'own-preset',
				organizationId: 'organization-1',
				jobPreset: { id: 'foreign-preset' },
				tenant: { id: 'tenant-2' }
			} as any)
		);

		const [saved] = criteria.save.mock.calls[0];
		expect(saved).toMatchObject({ jobPresetId: 'own-preset', tenantId: 'tenant-1' });
		expect(saved.jobPreset).toBeUndefined();
		expect(saved.tenant).toBeUndefined();
	});
});

describe('SaveEmployeeCriterionHandler', () => {
	const employee = { id: 'employee-1', organizationId: 'organization-1' };

	beforeEach(() => {
		mockContext.organizationId = employee.organizationId;
	});

	const build = (preset: unknown, criterion: unknown = null) => {
		const criteria = repository(criterion);
		const presets = repository(preset);
		const employees = repository(employee);
		const handler = new SaveEmployeeCriterionHandler(
			employees as never,
			criteria as any,
			{ replaceEmployeeSearchCriteria: jest.fn().mockResolvedValue('disabled') } as never,
			presets as any
		);
		return { handler, criteria, presets, employees };
	};

	it('rejects missing organization context without persisting an employee criterion', async () => {
		mockContext.organizationId = null;
		const { handler, criteria } = build(null);
		await expect(
			handler.execute(new SaveEmployeeCriterionCommand({ employeeId: employee.id }))
		).rejects.toBeInstanceOf(ForbiddenException);
		expect(criteria.save).not.toHaveBeenCalled();
	});

	it('does not pass client relation objects to the employee criterion save', async () => {
		const { handler, criteria } = build(null);
		criteria.save.mockImplementationOnce((row) => Promise.resolve(row));
		const result = await handler.execute(
			new SaveEmployeeCriterionCommand({
				employeeId: employee.id,
				employee: { id: 'another' },
				organization: { id: 'foreign' },
				tenant: { id: 'foreign' },
				jobPreset: { id: 'foreign' },
				keyword: 'synthetic'
			} as never)
		);
		expect(result).toMatchObject({
			employeeId: employee.id,
			tenantId: 'tenant-1',
			organizationId: employee.organizationId,
			keyword: 'synthetic'
		});
		for (const key of ['employee', 'organization', 'tenant', 'jobPreset'] as const)
			expect(result[key]).toBeUndefined();
	});

	it('allows self-service saves with an omitted employee but refuses an explicit different target', async () => {
		mockContext.hasPermission = false;
		const { handler, criteria, employees } = build(null);
		employees.findOne.mockResolvedValueOnce({ ...employee, id: 'employee-own' });
		criteria.save.mockImplementationOnce((row) => Promise.resolve(row));
		await expect(handler.execute(new SaveEmployeeCriterionCommand({ employeeId: 'other' }))).rejects.toBeInstanceOf(
			ForbiddenException
		);
		await expect(
			handler.execute(new SaveEmployeeCriterionCommand({ keyword: 'synthetic' }))
		).resolves.toMatchObject({
			tenantId: 'tenant-1',
			employeeId: 'employee-own',
			organizationId: 'organization-1'
		});
		expect(criteria.save).toHaveBeenCalledTimes(1);
	});

	it('refuses a preset of another tenant', async () => {
		const { handler, criteria } = build(null);

		await expect(
			handler.execute(
				new SaveEmployeeCriterionCommand({ employeeId: 'employee-1', jobPresetId: 'foreign-preset' } as any)
			)
		).rejects.toBeInstanceOf(NotFoundException);
		expect(criteria.save).not.toHaveBeenCalled();
	});

	it("refuses a criterion id that is not one of the employee's own", async () => {
		const { handler, criteria } = build({ id: 'own-preset' }, null);

		await expect(
			handler.execute(
				new SaveEmployeeCriterionCommand({
					id: 'foreign-criterion',
					employeeId: 'employee-1',
					jobPresetId: 'own-preset'
				} as any)
			)
		).rejects.toBeInstanceOf(NotFoundException);
		expect(criteria.findOneBy).toHaveBeenCalledWith({
			id: 'foreign-criterion',
			employeeId: 'employee-1',
			organizationId: Or(Equal('organization-1'), IsNull()),
			tenantId: 'tenant-1'
		});
		expect(criteria.save).not.toHaveBeenCalled();
	});

	it('normalizes a tenant-wide copy only after verifying its employee and tenant', async () => {
		const legacy = { id: 'legacy', employeeId: 'employee-1', tenantId: 'tenant-1', organizationId: null };
		const { handler, criteria } = build(null, legacy);
		criteria.save.mockImplementationOnce((row) => Promise.resolve(row));
		const result = await handler.execute(
			new SaveEmployeeCriterionCommand({ id: legacy.id, employeeId: legacy.employeeId, keyword: 'x' } as never)
		);
		expect(criteria.findOneBy).toHaveBeenCalledWith({
			...legacy,
			organizationId: Or(Equal('organization-1'), IsNull())
		});
		expect(result).toMatchObject({ ...legacy, organizationId: 'organization-1' });
	});

	it('fails closed without a tenant, even when the body names one', async () => {
		mockContext.tenantId = null;
		const { handler, criteria } = build({ id: 'own-preset' });

		await expect(
			handler.execute(new SaveEmployeeCriterionCommand({ employeeId: 'employee-1', tenantId: 'tenant-2' } as any))
		).rejects.toBeInstanceOf(ForbiddenException);
		expect(criteria.save).not.toHaveBeenCalled();
	});
});

describe('JobPresetService', () => {
	const owner = { id: 'employee-1', tenantId: 'tenant-1', organizationId: 'org' };
	const scope = { employeeId: owner.id, tenantId: owner.tenantId, organizationId: Or(Equal('org'), IsNull()) };
	const build = () => {
		const presetCriteria = repository();
		const employeeCriteria = repository();
		const employees = repository(null);
		const sync = jest.fn().mockResolvedValue('disabled');
		employeeCriteria.delete.mockResolvedValue({ affected: 1 });
		const service = new JobPresetService(
			{} as any,
			{} as any,
			presetCriteria as any,
			employeeCriteria as any,
			employees as never,
			{} as never,
			{ replaceEmployeeSearchCriteria: sync } as never
		);
		return { service, presetCriteria, employeeCriteria, employees, sync };
	};

	it("deletes a preset criterion of the caller's tenant only", async () => {
		const { service, presetCriteria } = build();

		await service.deleteJobPresetCriterion('criterion-1');

		expect(presetCriteria.delete).toHaveBeenCalledWith({ id: 'criterion-1', tenantId: 'tenant-1' });
	});

	it("reads and deletes no preset criterion of an organization outside the caller's reach", async () => {
		const { service, presetCriteria } = build();
		const own = { id: 'criterion-1', organizationId: 'organization-1' };
		const sibling = { id: 'criterion-2', organizationId: 'organization-2' };
		presetCriteria.findBy.mockResolvedValue([own, sibling]);
		presetCriteria.findOneBy.mockResolvedValue(sibling);

		await expect(service.getJobPresetCriterion('preset-1')).resolves.toEqual([own, sibling]);

		mockContext.boundary = 'organization-1';
		await expect(service.getJobPresetCriterion('preset-1')).resolves.toEqual([own]);
		await expect(service.deleteJobPresetCriterion('criterion-2')).rejects.toBeInstanceOf(NotFoundException);
		expect(presetCriteria.delete).not.toHaveBeenCalled();
	});

	it("answers no preset of an organization outside the caller's reach", async () => {
		const { service } = build();
		const preset = { id: 'preset-1', organizationId: 'organization-2' };
		jest.spyOn(service as any, 'findPresetOfTenant').mockResolvedValue(preset);

		await expect(service.get('preset-1')).resolves.toBe(preset);

		mockContext.boundary = 'organization-1';
		await expect(service.get('preset-1')).resolves.toBeNull();
	});

	it('deletes only an owned criterion and skips snapshot reads while transfer is disabled', async () => {
		const { service, employees, employeeCriteria, sync } = build();
		employees.findOne.mockResolvedValueOnce(owner);
		await expect(service.deleteEmployeeCriterion('criterion-1', owner.id)).resolves.toEqual({ affected: 1 });
		expect(employees.findOne).toHaveBeenCalledWith({ where: owner });
		expect(employeeCriteria.delete).toHaveBeenCalledWith({ id: 'criterion-1', ...scope });
		expect(sync).toHaveBeenCalledWith(owner, expect.any(Function));
		expect(employeeCriteria.find).not.toHaveBeenCalled();
	});

	it('denies a different employee or absent organization before any lookup or delete', async () => {
		const { service, employees, employeeCriteria, sync } = build();
		mockContext.hasPermission = false;
		await expect(service.deleteEmployeeCriterion('criterion', owner.id)).rejects.toBeInstanceOf(ForbiddenException);
		await expect(service.getEmployeeCriterion({ employeeId: owner.id })).rejects.toBeInstanceOf(ForbiddenException);
		mockContext.organizationId = null;
		await expect(service.deleteEmployeeCriterion('criterion', 'employee-own')).rejects.toBeInstanceOf(
			ForbiddenException
		);
		expect(employees.findOne).not.toHaveBeenCalled();
		expect(employeeCriteria.delete).not.toHaveBeenCalled();
		expect(sync).not.toHaveBeenCalled();
	});

	it('does not drop an empty identifier or accept an employee outside the organization', async () => {
		const { service, employeeCriteria, sync } = build();
		await expect(service.deleteEmployeeCriterion('', owner.id)).rejects.toBeInstanceOf(BadRequestException);
		await expect(service.deleteEmployeeCriterion('criterion', '')).rejects.toBeInstanceOf(BadRequestException);
		await expect(service.deleteEmployeeCriterion('criterion', owner.id)).rejects.toBeInstanceOf(NotFoundException);
		expect(employeeCriteria.delete).not.toHaveBeenCalled();
		expect(sync).not.toHaveBeenCalled();
	});

	it('does not dispatch on missing, unconfirmed or failed local deletion', async () => {
		const { service, employees, employeeCriteria, sync } = build();
		employees.findOne.mockResolvedValue(owner);
		employeeCriteria.delete
			.mockResolvedValueOnce({ affected: 0 })
			.mockResolvedValueOnce({})
			.mockRejectedValueOnce(new Error('database'));
		const remove = () => service.deleteEmployeeCriterion('criterion', owner.id);
		await expect(remove()).rejects.toBeInstanceOf(NotFoundException);
		await expect(remove()).rejects.toBeInstanceOf(ConflictException);
		await expect(remove()).rejects.toThrow('database');
		expect(sync).not.toHaveBeenCalled();
	});

	it('allows self-removal of the last row, with a fresh empty snapshot only after the local delete', async () => {
		const { service, employees, employeeCriteria, sync } = build();
		mockContext.hasPermission = false;
		const self = { ...owner, id: 'employee-own' };
		employees.findOne.mockResolvedValueOnce(self);
		const snapshot = jest.fn();
		sync.mockImplementationOnce(async (employee, load) => {
			snapshot(employee, await load());
			return true;
		});
		await expect(service.deleteEmployeeCriterion('criterion', self.id)).resolves.toEqual({ affected: 1 });
		expect(snapshot).toHaveBeenCalledWith(self, []);
		expect(employeeCriteria.find).toHaveBeenCalledWith(
			expect.objectContaining({
				where: { ...scope, employeeId: self.id, isActive: true, isArchived: false }
			})
		);
		expect(employeeCriteria.delete.mock.invocationCallOrder[0]).toBeLessThan(sync.mock.invocationCallOrder[0]);
	});

	it('reports a committed local deletion independently from a failed remote receipt', async () => {
		const { service, employees, employeeCriteria, sync } = build();
		employees.findOne.mockResolvedValueOnce(owner);
		sync.mockResolvedValueOnce(false);
		await expect(service.deleteEmployeeCriterion('criterion', owner.id)).rejects.toMatchObject({
			status: 502,
			response: { savedLocally: true, code: 'CRITERIA_SYNC_UNCONFIRMED' }
		});
		expect(employeeCriteria.delete).toHaveBeenCalledTimes(1);
	});

	it("reads the criteria of the caller's tenant only", async () => {
		const { service, presetCriteria, employeeCriteria, employees } = build();
		employees.findOne.mockResolvedValueOnce(owner);

		await service.getJobPresetCriterion('preset-1');
		await service.getEmployeeCriterion({ employeeId: 'employee-1' });

		expect(presetCriteria.findBy).toHaveBeenCalledWith({ jobPresetId: 'preset-1', tenantId: 'tenant-1' });
		expect(employeeCriteria.findBy).toHaveBeenCalledWith(scope);
	});

	it("answers 404 for the presets of another tenant's employee", async () => {
		const { service, employees } = build();

		await expect(service.getEmployeePreset('foreign-employee')).rejects.toBeInstanceOf(NotFoundException);
		expect(employees.findOne).toHaveBeenCalledWith(
			expect.objectContaining({ where: { id: 'foreign-employee', tenantId: 'tenant-1', organizationId: 'org' } })
		);
	});

	it('protects every employee-specific preset read before loading another employee or their criteria', async () => {
		mockContext.hasPermission = false;
		const { service, employees } = build();
		await expect(service.getEmployeePreset(owner.id)).rejects.toBeInstanceOf(ForbiddenException);
		await expect(service.get('preset', { employeeId: owner.id })).rejects.toBeInstanceOf(ForbiddenException);
		expect(employees.findOne).not.toHaveBeenCalled();
	});

	it('does not expose assignments to an employee outside the active organization', async () => {
		const { service, employees } = build();
		await expect(service.getAll({ employeeId: owner.id })).rejects.toBeInstanceOf(NotFoundException);
		expect(employees.findOne).toHaveBeenCalledWith(expect.objectContaining({ where: owner }));
	});

	it('limits nested MikroORM criteria to the exact employee, tenant and organization including legacy copies', async () => {
		const { service, employees } = build();
		employees.findOne.mockResolvedValueOnce(owner);
		const valid = { employeeId: owner.id, tenantId: owner.tenantId, organizationId: owner.organizationId };
		const legacy = { ...valid, organizationId: null };
		const findOne = jest.fn().mockResolvedValue({
			employeeCriterions: [
				valid,
				legacy,
				{ ...legacy, employeeId: 'foreign' },
				{ ...legacy, tenantId: 'foreign' },
				{ ...valid, organizationId: 'foreign' }
			]
		});
		Object.defineProperties(service, {
			ormType: { value: 'mikro' },
			mikroOrmRepository: { value: { findOne } }
		});
		await expect(service.get('preset', { employeeId: owner.id })).resolves.toMatchObject({
			employeeCriterions: [valid, legacy]
		});
	});

	it('restricts the TypeORM employee join to the authenticated organization and legacy copies', async () => {
		const { service, employees } = build();
		employees.findOne.mockResolvedValueOnce(owner);
		const query = { alias: 'preset', leftJoinAndSelect: jest.fn(), andWhere: jest.fn(), getOne: jest.fn() };
		Object.defineProperties(service, {
			ormType: { value: 'type' },
			typeOrmRepository: { value: { createQueryBuilder: () => query } }
		});
		await service.get('preset', { employeeId: owner.id });
		expect(query.leftJoinAndSelect).toHaveBeenCalledWith(
			'preset.employeeCriterions',
			'employeeCriterions',
			expect.stringContaining(
				'(employeeCriterions.organizationId = :organizationId OR employeeCriterions.organizationId IS NULL)'
			),
			{ employeeId: owner.id, tenantId: owner.tenantId, organizationId: owner.organizationId }
		);
	});

	it('queries nothing without a tenant', async () => {
		mockContext.tenantId = null;
		const { service, presetCriteria } = build();

		await expect(service.deleteJobPresetCriterion('criterion-1')).rejects.toBeInstanceOf(ForbiddenException);
		await expect(service.getAll({ tenantId: 'body-tenant' })).rejects.toBeInstanceOf(ForbiddenException);
		expect(presetCriteria.delete).not.toHaveBeenCalled();
	});
});

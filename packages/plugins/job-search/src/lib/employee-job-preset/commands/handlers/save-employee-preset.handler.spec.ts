// `@gauzy/core` and the AI plugin drag in the whole entity graph: stand-ins are enough for this handler.
// Every name is usable as a decorator factory; the base entity copies its input as the real one does.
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
		RequestContext: {
			currentTenantId: () => 'tenant-1',
			currentOrganizationId: () => 'org',
			hasPermission: () => true,
			currentEmployeeId: () => null,
			currentUser: () => null
		},
		parseFindOptionsRelations: () => ({})
	};
	return new Proxy(target, {
		get: (object, name: string) => (name in object ? object[name] : name === '__esModule' ? true : stub)
	});
});
jest.mock('@gauzy/plugin-integration-ai', () => ({ GauzyAIService: jest.fn() }));

import { SaveEmployeePresetCommand } from '../save-employee-preset.command';
import { Equal, IsNull, Or } from 'typeorm';
import { SaveEmployeePresetHandler } from './save-employee-preset.handler';
import { SaveEmployeeCriterionCommand } from '../save-employee-criterion.command';
import { SaveEmployeeCriterionHandler } from './save-employee-criterion.handler';

/**
 * Saving a job preset for an employee copies the preset's criteria as that employee's own rows. The copy
 * kept the preset criterion's id, so a second employee saving the same preset took over the first one's rows.
 */
describe('SaveEmployeePresetHandler', () => {
	const presetCriterion = {
		id: 'preset-criterion-1',
		createdAt: new Date('2026-01-01'),
		updatedAt: new Date('2026-01-02'),
		jobPresetId: 'preset-1',
		keyword: 'angular',
		tenantId: 'tenant-1'
	};

	const saveFor = async (employeeId: string) => {
		const employee = {
			id: employeeId,
			tenantId: 'tenant-1',
			organizationId: 'org',
			customFields: { jobPresets: [] }
		};
		const criterionRepository = { delete: jest.fn(), save: jest.fn() };
		const manager = { save: jest.fn(), getRepository: () => criterionRepository };
		const handler = new SaveEmployeePresetHandler(
			{
				find: jest.fn().mockResolvedValue([{ id: 'preset-1', jobPresetCriterions: [presetCriterion] }])
			} as never,
			{
				findOne: jest.fn().mockResolvedValue(employee),
				manager: { transaction: jest.fn().mockImplementation((work) => work(manager)) }
			} as never,
			criterionRepository as never,
			{ replaceEmployeeSearchCriteria: jest.fn().mockResolvedValue('disabled') } as never
		);

		await handler.execute(new SaveEmployeePresetCommand({ employeeId, jobPresetIds: ['preset-1'] } as never));

		return criterionRepository;
	};

	it("saves the employee's own criteria rows: no preset criterion id, the target employee", async () => {
		const first = await saveFor('employee-a');
		const second = await saveFor('employee-b');

		for (const [repository, employeeId] of [
			[first, 'employee-a'],
			[second, 'employee-b']
		] as const) {
			const [saved] = repository.save.mock.calls[0][0];
			expect(saved).not.toHaveProperty('id');
			expect(saved).not.toHaveProperty('createdAt');
			expect(saved).toMatchObject({ jobPresetId: 'preset-1', keyword: 'angular', employeeId });
			expect(repository.delete).toHaveBeenCalledWith({
				employeeId,
				tenantId: 'tenant-1',
				organizationId: Or(Equal('org'), IsNull())
			});
		}
	});
});

describe('save handlers and optional criteria synchronization', () => {
	const employee = {
		id: 'staff',
		tenantId: 'tenant-1',
		organizationId: 'org',
		customFields: { jobPresets: [] }
	};
	function setup(kind: string, organizationId?: string) {
		const sync = jest.fn();
		const service = { replaceEmployeeSearchCriteria: sync };
		const criteria = {
			save: jest.fn().mockImplementation((row) => Promise.resolve({ ...row, id: 'saved-id' })),
			delete: jest.fn(),
			find: jest.fn().mockResolvedValue([{ keyword: 'one' }, { keyword: 'two' }])
		};
		let committed = false;
		const transaction = jest.fn(async (work) => {
			await work({ save: jest.fn(), getRepository: () => criteria });
			committed = true;
		});
		const employees = {
			findOne: jest.fn().mockResolvedValue(employee),
			manager: { transaction }
		};
		const presets = {
			find: jest
				.fn()
				.mockResolvedValue([{ id: 'preset', jobPresetCriterions: [{ tenantId: 'tenant-1', keyword: 'one' }] }]),
			findOneBy: jest.fn().mockResolvedValue({ id: 'preset' })
		};
		const save =
			kind === 'preset'
				? () =>
						new SaveEmployeePresetHandler(
							presets as never,
							employees as never,
							criteria as never,
							service as never
						).execute(
							new SaveEmployeePresetCommand({
								employeeId: 'staff',
								jobPresetIds: ['preset'],
								organizationId
							} as never)
						)
				: () =>
						new SaveEmployeeCriterionHandler(
							employees as never,
							criteria as never,
							service as never,
							presets as never
						).execute(
							new SaveEmployeeCriterionCommand({
								employeeId: 'staff',
								organizationId,
								jobPresetId: 'preset',
								keyword: 'one'
							} as never)
						);
		return { save, sync, criteria, presets, employees, committed: () => committed };
	}

	it.each(['preset', 'criterion'])(
		'rejects a conflicting organization before looking up or writing a %s',
		async (kind) => {
			const { save, sync, criteria, employees } = setup(kind, 'foreign-org');
			await expect(save()).rejects.toMatchObject({ status: 403 });
			expect(employees.findOne).not.toHaveBeenCalled();
			expect(criteria.save).not.toHaveBeenCalled();
			expect(criteria.delete).not.toHaveBeenCalled();
			expect(sync).not.toHaveBeenCalled();
		}
	);

	it.each(['preset', 'criterion'])(
		'scopes a %s to the authenticated organization even without one in the body',
		async (kind) => {
			const { save, employees, sync, criteria } = setup(kind);
			employees.findOne.mockResolvedValueOnce(null);
			await expect(save()).rejects.toMatchObject({ status: 404 });
			expect(employees.findOne).toHaveBeenCalledWith(
				expect.objectContaining({ where: { id: 'staff', tenantId: 'tenant-1', organizationId: 'org' } })
			);
			expect(criteria.delete).not.toHaveBeenCalled();
			expect(criteria.save).not.toHaveBeenCalled();
			expect(sync).not.toHaveBeenCalled();
		}
	);

	it('rejects unloaded or cross-tenant preset rows before local replacement or dispatch', async () => {
		for (const children of [undefined, [{ tenantId: 'other' }]]) {
			const { save, sync, criteria, presets } = setup('preset');
			presets.find.mockResolvedValueOnce([{ id: 'preset', jobPresetCriterions: children }]);
			await expect(save()).rejects.toMatchObject({ status: 404 });
			expect(criteria.delete).not.toHaveBeenCalled();
			expect(sync).not.toHaveBeenCalled();
		}
	});

	it.each(['preset', 'criterion'])(
		'awaits the entire active snapshot for a %s and reports partial failure',
		async (kind) => {
			const { save, sync, criteria, committed } = setup(kind);
			sync.mockImplementation(async (selected, load) => {
				if (selected.id !== employee.id) throw new Error('Unexpected employee');
				if (kind === 'preset' && !committed()) throw new Error('transaction still open');
				await load();
				return false;
			});
			await expect(save()).rejects.toMatchObject({
				status: 502,
				response: {
					savedLocally: true,
					code: 'CRITERIA_SYNC_UNCONFIRMED',
					...(kind === 'criterion' ? { savedCriterionId: 'saved-id' } : {})
				}
			});
			expect(criteria.save).toHaveBeenCalledTimes(1);
			expect(criteria.find).toHaveBeenCalledWith(
				expect.objectContaining({
					where: {
						employeeId: 'staff',
						tenantId: 'tenant-1',
						organizationId: Or(Equal('org'), IsNull()),
						isActive: true,
						isArchived: false
					}
				})
			);
			expect(criteria.save.mock.invocationCallOrder[0]).toBeLessThan(sync.mock.invocationCallOrder[0]);
		}
	);

	it.each(['preset', 'criterion'])(
		'keeps the existing %s success shape when synchronization is off',
		async (kind) => {
			const { save, sync, criteria } = setup(kind);
			sync.mockResolvedValue('disabled');
			const result = await save();
			if (kind === 'preset') expect(Array.isArray(result)).toBe(true);
			else expect(result).toMatchObject({ employeeId: 'staff', keyword: 'one' });
			expect(criteria.find).not.toHaveBeenCalled();
		}
	);

	it('preserves a local database failure without dispatching', async () => {
		const { save, sync, criteria } = setup('preset');
		criteria.save.mockRejectedValue(new Error('database refused'));
		await expect(save()).rejects.toThrow('database refused');
		expect(sync).not.toHaveBeenCalled();
	});

	it('returns the saved criterion only after a confirmed refresh of every active preset', async () => {
		const { save, sync } = setup('criterion');
		const accepted = jest.fn();
		sync.mockImplementationOnce(async (selected, load) => {
			if (selected.id !== employee.id) throw new Error('Unexpected employee');
			accepted(await load());
			return true;
		});
		await expect(save()).resolves.toMatchObject({ employeeId: 'staff', keyword: 'one' });
		expect(accepted).toHaveBeenCalledWith([{ keyword: 'one' }, { keyword: 'two' }]);
	});

	it('projects legacy copies for the sender without changing another organization or persisting a migration', async () => {
		const { save, sync, criteria } = setup('criterion');
		const legacy = { employeeId: 'staff', tenantId: 'tenant-1', organizationId: null, keyword: 'old' };
		const foreign = { ...legacy, organizationId: 'other' };
		criteria.find.mockResolvedValueOnce([legacy, foreign]);
		const snapshot = jest.fn();
		sync.mockImplementationOnce(async (selected, load) => {
			snapshot(selected.id, await load());
			return false;
		});
		await expect(save()).rejects.toMatchObject({ status: 502 });
		expect(snapshot).toHaveBeenCalledWith('staff', [{ ...legacy, organizationId: 'org' }, foreign]);
		expect(legacy.organizationId).toBeNull();
		expect(criteria.save).toHaveBeenCalledTimes(1);
	});

	it('does not accidentally clear all criteria on an empty read or expose upstream failures', async () => {
		const { save, sync, criteria } = setup('criterion');
		criteria.find.mockResolvedValue([]);
		sync.mockImplementationOnce(async (selected, load) => {
			if (selected.id !== employee.id) throw new Error('Unexpected employee');
			await load();
			return true;
		}).mockRejectedValueOnce(new Error('private-response'));
		await expect(save()).rejects.toMatchObject({ status: 502 });
		await expect(save()).rejects.toMatchObject({ status: 502 });
	});
});

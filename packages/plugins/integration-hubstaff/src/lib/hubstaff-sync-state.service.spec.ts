import { BadRequestException, NotFoundException } from '@nestjs/common';
import { HubstaffAuthorizationState, HubstaffSyncMode, IntegrationEnum } from '@gauzy/contracts';
import { RequestContext } from '@gauzy/core';
import { FindOperator } from 'typeorm';
import { checkedSyncOptions, HubstaffSyncStateService } from './hubstaff-sync-state.service';

const CONNECTION = { id: 'connection-1', tenantId: 'tenant-1', organizationId: 'org-1', name: IntegrationEnum.HUBSTAFF };

const DEFAULTS = {
	integrationId: 'connection-1',
	syncMode: HubstaffSyncMode.RANGE,
	updateMarginHours: 48,
	fullRunEveryDays: 7,
	linkClientsByName: false,
	linkClientsConfirmedAt: null,
	timeWatermark: null,
	lastFullRunAt: null,
	hubstaffOrganizationId: null,
	lastRunId: null,
	authorizationState: HubstaffAuthorizationState.OK,
	tokenExpiresAt: null
};

describe('checkedSyncOptions', () => {
	it('keeps the options given within their limits and leaves the rest out', () => {
		expect(checkedSyncOptions({})).toEqual({});
		expect(
			checkedSyncOptions({
				syncMode: HubstaffSyncMode.CHANGES,
				updateMarginHours: 1,
				fullRunEveryDays: 30,
				linkClientsByName: true
			})
		).toEqual({ syncMode: HubstaffSyncMode.CHANGES, updateMarginHours: 1, fullRunEveryDays: 30, linkClientsByName: true });
		expect(checkedSyncOptions({ updateMarginHours: 168 })).toEqual({ updateMarginHours: 168 });
	});

	it.each([
		[{ updateMarginHours: 0 }, /updateMarginHours must be a whole number from 1 to 168/],
		[{ updateMarginHours: 169 }, /updateMarginHours/],
		[{ updateMarginHours: 1.5 }, /updateMarginHours/],
		[{ fullRunEveryDays: 0 }, /fullRunEveryDays must be a whole number from 1 to 30/],
		[{ fullRunEveryDays: 31 }, /fullRunEveryDays/],
		[{ syncMode: 'ALWAYS' }, /syncMode must be one of RANGE, CHANGES/],
		[{ linkClientsByName: 'yes' }, /linkClientsByName must be true or false/]
	])('refuses %j', (input, message) => {
		expect(() => checkedSyncOptions(input as never)).toThrow(BadRequestException);
		expect(() => checkedSyncOptions(input as never)).toThrow(message);
	});
});

/** Whether a stored value meets a condition of `update`, for the operators the service uses. */
function meets(stored: unknown, condition: unknown): boolean {
	if (!(condition instanceof FindOperator)) {
		return stored === condition;
	}
	switch (condition.type) {
		case 'or':
			return (condition.value as unknown as unknown[]).some((part) => meets(stored, part));
		case 'isNull':
			return stored === null || stored === undefined;
		case 'equal':
			return stored === condition.value;
		case 'lessThan':
			return (
				stored !== null &&
				stored !== undefined &&
				new Date(stored as Date).getTime() < new Date(condition.value as Date).getTime()
			);
		default:
			throw new Error(`No fake for ${condition.type}`);
	}
}

describe('HubstaffSyncStateService', () => {
	let rows: Array<Record<string, unknown>>;
	let states: {
		findOne: jest.Mock;
		create: jest.Mock;
		save: jest.Mock;
		update: jest.Mock;
	};
	let integrationTenants: { findOneByOptions: jest.Mock };
	let service: HubstaffSyncStateService;

	beforeEach(() => {
		rows = [];
		states = {
			findOne: jest.fn(async ({ where }) => rows.find((row) => row.integrationId === where.integrationId && row.tenantId === where.tenantId) ?? null),
			create: jest.fn((values) => ({ ...values })),
			save: jest.fn(async (row) => {
				const saved = { id: `state-${rows.length + 1}`, createdAt: new Date(), ...row };
				rows.push(saved);
				return saved;
			}),
			// The row of the connection, when it meets every other condition (a stored date earlier than, or none)
			update: jest.fn(async ({ integrationId, tenantId, ...conditions }, values) => {
				const row = rows.find(
					(candidate) => candidate.integrationId === integrationId && candidate.tenantId === tenantId
				);
				if (row && Object.entries(conditions).every(([column, condition]) => meets(row[column], condition))) {
					Object.assign(row, values);
				}
			})
		};
		integrationTenants = {
			findOneByOptions: jest.fn(async ({ where }) => {
				if (where.id === CONNECTION.id && where.tenantId === CONNECTION.tenantId && where.name === IntegrationEnum.HUBSTAFF) {
					return CONNECTION;
				}
				throw new NotFoundException('The requested record was not found');
			})
		};
		service = new HubstaffSyncStateService(states as never, integrationTenants as never);
		jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue('tenant-1');
	});

	afterEach(() => jest.restoreAllMocks());

	describe('read', () => {
		it('answers the defaults for a connection that has no state yet, and writes nothing', async () => {
			await expect(service.read('connection-1')).resolves.toEqual(DEFAULTS);
			expect(states.save).not.toHaveBeenCalled();
		});

		it('answers what the stored state says, and nothing of its scope or audit columns', async () => {
			const watermark = new Date('2026-12-01T00:00:00Z');
			rows.push({
				id: 'state-1',
				tenantId: 'tenant-1',
				organizationId: 'org-1',
				integrationId: 'connection-1',
				syncMode: HubstaffSyncMode.CHANGES,
				updateMarginHours: 24,
				fullRunEveryDays: 3,
				linkClientsByName: 1,
				timeWatermark: watermark,
				authorizationState: HubstaffAuthorizationState.EXPIRED
			});

			await expect(service.read('connection-1')).resolves.toEqual({
				...DEFAULTS,
				syncMode: HubstaffSyncMode.CHANGES,
				updateMarginHours: 24,
				fullRunEveryDays: 3,
				linkClientsByName: true,
				timeWatermark: watermark,
				authorizationState: HubstaffAuthorizationState.EXPIRED
			});
		});

		it('finds no connection of another tenant, of another integration, or with no tenant to read for', async () => {
			jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue('tenant-2');
			await expect(service.read('connection-1')).rejects.toThrow(NotFoundException);

			jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue(null as never);
			await expect(service.read('connection-1')).rejects.toThrow(NotFoundException);
			expect(integrationTenants.findOneByOptions).toHaveBeenCalledTimes(1);
			expect(integrationTenants.findOneByOptions).toHaveBeenCalledWith({
				where: { id: 'connection-1', tenantId: 'tenant-2', name: IntegrationEnum.HUBSTAFF }
			});
		});

		it("finds no connection outside the caller's organization", async () => {
			jest.spyOn(RequestContext, 'currentUser').mockReturnValue({ id: 'user-1' } as never);
			jest.spyOn(RequestContext, 'hasRoles').mockReturnValue(false);
			jest.spyOn(RequestContext, 'currentOrganizationId').mockReturnValue('org-2');

			await expect(service.read('connection-1')).rejects.toThrow('Hubstaff integration not found');
		});

		it('passes on a failure that is not a missing connection', async () => {
			integrationTenants.findOneByOptions.mockRejectedValueOnce(new Error('connection refused'));
			await expect(service.read('connection-1')).rejects.toThrow('connection refused');
		});
	});

	describe('updateOptions', () => {
		it("writes the connection's state on its first change: the defaults, the options given, the connection's scope", async () => {
			const state = await service.updateOptions('connection-1', { syncMode: HubstaffSyncMode.CHANGES, fullRunEveryDays: 14 });

			expect(state).toEqual({ ...DEFAULTS, syncMode: HubstaffSyncMode.CHANGES, fullRunEveryDays: 14 });
			expect(rows).toEqual([
				expect.objectContaining({
					integrationId: 'connection-1',
					tenantId: 'tenant-1',
					organizationId: 'org-1',
					syncMode: HubstaffSyncMode.CHANGES,
					updateMarginHours: 48,
					fullRunEveryDays: 14
				})
			]);
		});

		it('writes nothing, not even the defaults, for a change of no option', async () => {
			expect(await service.updateOptions('connection-1', {})).toEqual(DEFAULTS);

			expect(states.save).not.toHaveBeenCalled();
			expect(states.update).not.toHaveBeenCalled();
		});

		it('answers 404 for a change whose connection was removed while it was written', async () => {
			await service.updateOptions('connection-1', { updateMarginHours: 12 });
			states.update.mockImplementationOnce(async () => {
				rows.length = 0;
				return { affected: 0 };
			});

			await expect(service.updateOptions('connection-1', { updateMarginHours: 24 })).rejects.toBeInstanceOf(
				NotFoundException
			);
		});

		it('answers 404 for a change whose connection was removed (soft) while it was written', async () => {
			const found = integrationTenants.findOneByOptions.getMockImplementation();
			// Found when the change starts, then removed: the sync state's row stays
			integrationTenants.findOneByOptions.mockImplementationOnce(found as never).mockImplementation(async () => {
				throw new NotFoundException('The requested record was not found');
			});

			await expect(service.updateOptions('connection-1', { updateMarginHours: 24 })).rejects.toBeInstanceOf(
				NotFoundException
			);
			expect(rows).toHaveLength(1);
		});

		it('fails a change whose connection could not be read again once it was written', async () => {
			const found = integrationTenants.findOneByOptions.getMockImplementation();
			integrationTenants.findOneByOptions.mockImplementationOnce(found as never).mockImplementation(async () => {
				throw new Error('Connection terminated');
			});

			await expect(service.updateOptions('connection-1', { updateMarginHours: 24 })).rejects.toThrow(
				'Connection terminated'
			);
		});

		it('changes only the options given on a later change', async () => {
			await service.updateOptions('connection-1', { syncMode: HubstaffSyncMode.CHANGES });
			const state = await service.updateOptions('connection-1', { linkClientsByName: true });

			expect(states.save).toHaveBeenCalledTimes(1);
			expect(states.update).toHaveBeenCalledWith(
				{ integrationId: 'connection-1', tenantId: 'tenant-1' },
				{ linkClientsByName: true, linkClientsConfirmedAt: null }
			);
			expect(state).toEqual({ ...DEFAULTS, syncMode: HubstaffSyncMode.CHANGES, linkClientsByName: true });
		});

		it.each([true, false])(
			'asks for a preview of linking clients again once it is switched %s',
			async (linkClientsByName) => {
				rows.push({
					id: 'state-1',
					...DEFAULTS,
					tenantId: 'tenant-1',
					linkClientsByName: !linkClientsByName,
					linkClientsConfirmedAt: new Date('2026-12-01T00:00:00Z')
				});

				const state = await service.updateOptions('connection-1', { linkClientsByName });

				expect(state).toEqual(expect.objectContaining({ linkClientsByName, linkClientsConfirmedAt: null }));
			}
		);

		it('keeps a confirmed preview when linking clients is sent again with another change', async () => {
			const confirmed = new Date('2026-12-01T00:00:00Z');
			rows.push({
				id: 'state-1',
				...DEFAULTS,
				tenantId: 'tenant-1',
				linkClientsByName: true,
				linkClientsConfirmedAt: confirmed
			});

			const state = await service.updateOptions('connection-1', {
				linkClientsByName: true,
				fullRunEveryDays: 14
			});

			expect(state).toEqual(
				expect.objectContaining({
					linkClientsByName: true,
					fullRunEveryDays: 14,
					linkClientsConfirmedAt: confirmed
				})
			);
		});

		it('writes its options over the row another request made first, when both found none', async () => {
			states.save.mockImplementationOnce(async () => {
				rows.push({ id: 'state-theirs', ...DEFAULTS, tenantId: 'tenant-1', syncMode: HubstaffSyncMode.CHANGES });
				throw new Error('duplicate key value violates unique constraint "UQ_hubstaff_sync_state_integration"');
			});

			const state = await service.updateOptions('connection-1', { fullRunEveryDays: 14 });

			expect(states.update).toHaveBeenCalledWith(
				{ integrationId: 'connection-1', tenantId: 'tenant-1' },
				{ fullRunEveryDays: 14 }
			);
			expect(state).toEqual({ ...DEFAULTS, syncMode: HubstaffSyncMode.CHANGES, fullRunEveryDays: 14 });
		});

		it('writes nothing for options sent again with their values, or with their defaults', async () => {
			expect(
				await service.updateOptions('connection-1', {
					syncMode: DEFAULTS.syncMode,
					updateMarginHours: DEFAULTS.updateMarginHours,
					linkClientsByName: false
				})
			).toEqual(DEFAULTS);
			expect(states.save).not.toHaveBeenCalled();

			await service.updateOptions('connection-1', { syncMode: HubstaffSyncMode.CHANGES });
			await service.updateOptions('connection-1', { syncMode: HubstaffSyncMode.CHANGES, fullRunEveryDays: 14 });

			expect(states.save).toHaveBeenCalledTimes(1);
			expect(states.update).toHaveBeenCalledTimes(1);
			// A change writes every option given: two changes at once end as one of them, whole
			expect(states.update).toHaveBeenCalledWith(
				{ integrationId: 'connection-1', tenantId: 'tenant-1' },
				{ syncMode: HubstaffSyncMode.CHANGES, fullRunEveryDays: 14 }
			);
		});

		it('ends two changes at once as one of them whole, even with an option of the same value as read', async () => {
			// Both read the defaults; the first writes RANGE every 14 days, then the second CHANGES every 7
			await service.updateOptions('connection-1', { syncMode: HubstaffSyncMode.RANGE, fullRunEveryDays: 14 });
			const stale = { ...DEFAULTS };
			jest.spyOn(service as any, 'rowOf').mockResolvedValueOnce(stale);

			await service.updateOptions('connection-1', { syncMode: HubstaffSyncMode.CHANGES, fullRunEveryDays: 7 });

			expect(await service.read('connection-1')).toEqual(
				expect.objectContaining({ syncMode: HubstaffSyncMode.CHANGES, fullRunEveryDays: 7 })
			);
		});

		it('answers 404 for a first change whose connection was removed before its row was made', async () => {
			states.save.mockImplementationOnce(async () => {
				const gone = new NotFoundException('The requested record was not found');
				integrationTenants.findOneByOptions.mockRejectedValue(gone);
				throw new Error('insert or update on table "hubstaff_sync_state" violates foreign key constraint');
			});

			await expect(service.updateOptions('connection-1', { fullRunEveryDays: 14 })).rejects.toThrow(
				'Hubstaff integration not found'
			);
			expect(states.update).not.toHaveBeenCalled();
		});

		it('passes on a failed first save that is no lost race, even when a row was made meanwhile', async () => {
			const failure = new Error('connection lost');
			states.save.mockImplementationOnce(async () => {
				rows.push({ id: 'state-theirs', ...DEFAULTS, tenantId: 'tenant-1' });
				throw failure;
			});

			await expect(service.updateOptions('connection-1', { fullRunEveryDays: 14 })).rejects.toBe(failure);
			expect(states.update).not.toHaveBeenCalled();
		});

		it("keeps a lost race's error when the row cannot be read after it", async () => {
			const lost = Object.assign(new Error('duplicate key'), { code: '23505' });
			states.save.mockRejectedValueOnce(lost);
			// No row when the change reads the state and before the save; the read after the save fails
			states.findOne
				.mockResolvedValueOnce(null)
				.mockResolvedValueOnce(null)
				.mockRejectedValueOnce(new Error('connection lost'));

			await expect(service.updateOptions('connection-1', { fullRunEveryDays: 14 })).rejects.toBe(lost);
			expect(states.update).not.toHaveBeenCalled();
		});

		it('passes on a failed first save when no row was made', async () => {
			const failure = new Error('connection lost');
			states.save.mockRejectedValueOnce(failure);

			await expect(service.updateOptions('connection-1', { fullRunEveryDays: 14 })).rejects.toBe(failure);
			expect(states.update).not.toHaveBeenCalled();
		});

		it('writes nothing when an option is out of its limits', async () => {
			await expect(service.updateOptions('connection-1', { updateMarginHours: 500 })).rejects.toThrow(BadRequestException);
			expect(integrationTenants.findOneByOptions).not.toHaveBeenCalled();
			expect(states.save).not.toHaveBeenCalled();
			expect(states.update).not.toHaveBeenCalled();
		});

		it("never writes the state of another tenant's connection", async () => {
			jest.spyOn(RequestContext, 'currentTenantId').mockReturnValue('tenant-2');
			await expect(service.updateOptions('connection-1', { linkClientsByName: true })).rejects.toThrow(NotFoundException);
			expect(states.save).not.toHaveBeenCalled();
		});
	});

	describe('recordRun', () => {
		it("records a connection's runs, each over the one its start read as the latest", async () => {
			await service.recordRun(CONNECTION as never, 'run-1', null);
			await service.recordRun(CONNECTION as never, 'run-2', 'run-1');

			expect((await service.stateFor(CONNECTION as never)).lastRunId).toBe('run-2');
		});

		it("never replaces the record of a start that made the connection's first row meanwhile", async () => {
			// Both starts found no row; the other one made it first, with its run
			states.save.mockImplementationOnce(async () => {
				rows.push({ id: 'state-theirs', ...DEFAULTS, tenantId: 'tenant-1', lastRunId: 'run-2' });
				throw new Error('duplicate key value violates unique constraint "UQ_hubstaff_sync_state_integration"');
			});

			await service.recordRun(CONNECTION as never, 'run-1', null);

			expect((await service.stateFor(CONNECTION as never)).lastRunId).toBe('run-2');
		});

		it('never replaces the record of a run started after one whose start records it late', async () => {
			await service.recordRun(CONNECTION as never, 'run-1', null);
			// Run 2's start read run 1 as the latest and stalled; run 3's start read run 1 too, and recorded run 3
			await service.recordRun(CONNECTION as never, 'run-3', 'run-1');
			await service.recordRun(CONNECTION as never, 'run-2', 'run-1');

			expect((await service.stateFor(CONNECTION as never)).lastRunId).toBe('run-3');
		});
	});

	describe('recordRunEnd', () => {
		it("keeps a newer run's progress when it made the connection's first row meanwhile", async () => {
			// A late end of run 1 found no row; run 2's start and end made it first
			states.save.mockImplementationOnce(async () => {
				rows.push({
					id: 'state-theirs',
					...DEFAULTS,
					tenantId: 'tenant-1',
					lastRunId: 'run-2',
					hubstaffOrganizationId: '7',
					timeWatermark: at('2026-12-20T00:00:00Z')
				});
				throw new Error('duplicate key value violates unique constraint "UQ_hubstaff_sync_state_integration"');
			});

			await service.recordRunEnd(CONNECTION as never, {
				watermark: at('2026-12-10T00:00:00Z'),
				hubstaffOrganizationId: '7',
				runId: 'run-1'
			});

			expect(await service.stateFor(CONNECTION as never)).toEqual(
				expect.objectContaining({ lastRunId: 'run-2', timeWatermark: at('2026-12-20T00:00:00Z') })
			);
		});

		const at = (iso: string) => new Date(iso);

		it('records where a run ended and its full run, on the first write too', async () => {
			await service.recordRunEnd(CONNECTION as never, {
				watermark: at('2026-12-20T10:00:00Z'),
				fullRunAt: at('2026-12-20T10:00:00Z'),
				hubstaffOrganizationId: '7'
			});

			expect(await service.stateFor(CONNECTION as never)).toEqual(
				expect.objectContaining({
					timeWatermark: at('2026-12-20T10:00:00Z'),
					lastFullRunAt: at('2026-12-20T10:00:00Z'),
					hubstaffOrganizationId: '7'
				})
			);
		});

		it('never moves them back, and writes nothing when neither moves', async () => {
			await service.recordRunEnd(CONNECTION as never, {
				watermark: at('2026-12-20T10:00:00Z'),
				fullRunAt: at('2026-12-18T10:00:00Z'),
				hubstaffOrganizationId: '7'
			});
			states.update.mockClear();

			await service.recordRunEnd(CONNECTION as never, {
				watermark: at('2026-12-01T00:00:00Z'),
				hubstaffOrganizationId: '7'
			});
			expect(states.update).not.toHaveBeenCalled();

			await service.recordRunEnd(CONNECTION as never, {
				watermark: at('2026-12-21T10:00:00Z'),
				hubstaffOrganizationId: '7'
			});
			expect(states.update).toHaveBeenCalledWith(
				{
					integrationId: 'connection-1',
					tenantId: 'tenant-1',
					hubstaffOrganizationId: '7',
					timeWatermark: expect.any(FindOperator)
				},
				{ timeWatermark: at('2026-12-21T10:00:00Z') }
			);
			expect((await service.stateFor(CONNECTION as never)).timeWatermark).toEqual(at('2026-12-21T10:00:00Z'));
			expect((await service.stateFor(CONNECTION as never)).lastFullRunAt).toEqual(at('2026-12-18T10:00:00Z'));
		});

		it('never moves them back from an end read before a newer run wrote its own', async () => {
			await service.recordRunEnd(CONNECTION as never, {
				watermark: at('2026-12-20T10:00:00Z'),
				fullRunAt: at('2026-12-20T10:00:00Z'),
				hubstaffOrganizationId: '7'
			});
			// A last step that outlived its lease read the state before that run wrote its end
			const read = at('2026-12-10T00:00:00Z');
			const stored = await service.stateFor(CONNECTION as never);
			const stale = { ...stored, timeWatermark: read, lastFullRunAt: read };
			jest.spyOn(service, 'stateFor').mockResolvedValueOnce(stale);

			await service.recordRunEnd(CONNECTION as never, {
				watermark: at('2026-12-15T00:00:00Z'),
				fullRunAt: at('2026-12-15T00:00:00Z'),
				hubstaffOrganizationId: '7'
			});

			expect(await service.stateFor(CONNECTION as never)).toEqual(
				expect.objectContaining({
					timeWatermark: at('2026-12-20T10:00:00Z'),
					lastFullRunAt: at('2026-12-20T10:00:00Z')
				})
			);
		});

		it("never writes a run's progress over another Hubstaff organization's that replaced it", async () => {
			await service.recordRunEnd(CONNECTION as never, {
				watermark: at('2026-12-01T00:00:00Z'),
				hubstaffOrganizationId: '7'
			});
			// A run of organization 8 replaced it after this run read the state as organization 7's
			const stale = await service.stateFor(CONNECTION as never);
			Object.assign(rows[0], { hubstaffOrganizationId: '8', timeWatermark: at('2026-12-10T00:00:00Z') });
			jest.spyOn(service, 'stateFor').mockResolvedValueOnce(stale);

			await service.recordRunEnd(CONNECTION as never, {
				watermark: at('2026-12-15T00:00:00Z'),
				fullRunAt: at('2026-12-15T00:00:00Z'),
				hubstaffOrganizationId: '7'
			});

			expect(await service.stateFor(CONNECTION as never)).toEqual(
				expect.objectContaining({
					hubstaffOrganizationId: '8',
					timeWatermark: at('2026-12-10T00:00:00Z'),
					lastFullRunAt: null
				})
			);
		});

		it('claims progress of no Hubstaff organization, writing both its end and its full run', async () => {
			await service.recordRunEnd(CONNECTION as never, {
				watermark: at('2026-12-01T00:00:00Z'),
				hubstaffOrganizationId: undefined as never
			});

			await service.recordRunEnd(CONNECTION as never, {
				watermark: at('2026-12-15T00:00:00Z'),
				fullRunAt: at('2026-12-15T00:00:00Z'),
				hubstaffOrganizationId: '7'
			});

			expect(await service.stateFor(CONNECTION as never)).toEqual(
				expect.objectContaining({
					hubstaffOrganizationId: '7',
					timeWatermark: at('2026-12-15T00:00:00Z'),
					lastFullRunAt: at('2026-12-15T00:00:00Z')
				})
			);
		});

		it("replaces another Hubstaff organization's progress, even with earlier days", async () => {
			await service.recordRunEnd(CONNECTION as never, {
				watermark: at('2026-12-20T10:00:00Z'),
				fullRunAt: at('2026-12-18T10:00:00Z'),
				hubstaffOrganizationId: '7'
			});
			await service.recordRun(CONNECTION as never, 'run-2', null);

			await service.recordRunEnd(CONNECTION as never, {
				watermark: at('2026-12-01T00:00:00Z'),
				hubstaffOrganizationId: '8',
				runId: 'run-2'
			});

			expect(await service.stateFor(CONNECTION as never)).toEqual(
				expect.objectContaining({
					timeWatermark: at('2026-12-01T00:00:00Z'),
					lastFullRunAt: null,
					hubstaffOrganizationId: '8'
				})
			);
		});

		it("keeps a newer run's progress of another Hubstaff organization at an earlier run's late end", async () => {
			await service.recordRun(CONNECTION as never, 'run-1', null);
			await service.recordRunEnd(CONNECTION as never, {
				watermark: at('2026-12-01T00:00:00Z'),
				hubstaffOrganizationId: '7',
				runId: 'run-1'
			});
			await service.recordRun(CONNECTION as never, 'run-2', 'run-1');
			await service.recordRunEnd(CONNECTION as never, {
				watermark: at('2026-12-10T00:00:00Z'),
				hubstaffOrganizationId: '8',
				runId: 'run-2'
			});

			// The last step of run 1 outlived its lease, and ends now
			await service.recordRunEnd(CONNECTION as never, {
				watermark: at('2026-12-05T00:00:00Z'),
				fullRunAt: at('2026-12-05T00:00:00Z'),
				hubstaffOrganizationId: '7',
				runId: 'run-1'
			});

			expect(await service.stateFor(CONNECTION as never)).toEqual(
				expect.objectContaining({
					hubstaffOrganizationId: '8',
					timeWatermark: at('2026-12-10T00:00:00Z'),
					lastFullRunAt: null
				})
			);
		});

		it("never moves the latest run's progress at an earlier run's late end, of the same organization", async () => {
			// Run 2 replaced organization 8's progress with organization 7's
			await service.recordRunEnd(CONNECTION as never, {
				watermark: at('2026-12-01T00:00:00Z'),
				hubstaffOrganizationId: '8'
			});
			await service.recordRun(CONNECTION as never, 'run-2', null);
			await service.recordRunEnd(CONNECTION as never, {
				watermark: at('2026-12-05T00:00:00Z'),
				hubstaffOrganizationId: '7',
				runId: 'run-2'
			});

			// Run 1 of organization 7 worked its end out against organization 8's progress, and ends now
			await service.recordRunEnd(CONNECTION as never, {
				watermark: at('2026-12-20T00:00:00Z'),
				fullRunAt: at('2026-12-20T00:00:00Z'),
				hubstaffOrganizationId: '7',
				runId: 'run-1'
			});

			expect(await service.stateFor(CONNECTION as never)).toEqual(
				expect.objectContaining({
					hubstaffOrganizationId: '7',
					timeWatermark: at('2026-12-05T00:00:00Z'),
					lastFullRunAt: null
				})
			);
		});
	});
});

import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Equal, IsNull, LessThan, Or } from 'typeorm';
import {
	HubstaffAuthorizationState,
	HubstaffSyncMode,
	HUBSTAFF_SYNC_OPTION_LIMITS,
	ID,
	IHubstaffSyncOptionsInput,
	IHubstaffSyncState,
	IIntegrationTenant,
	IntegrationEnum
} from '@gauzy/contracts';
import { IntegrationTenantService, isUniqueViolation, isWithinOrganizationBoundary, RequestContext } from '@gauzy/core';
import { HubstaffSyncState, TypeOrmHubstaffSyncStateRepository } from './entities/hubstaff-sync-state.entity';
import { absentAsNull } from './hubstaff-records';
import { IHubstaffRunEnd } from './hubstaff-run-window';

/** The state of a connection that has no row yet. */
function defaultState(integrationId: ID): IHubstaffSyncState {
	return {
		integrationId,
		syncMode: HubstaffSyncMode.RANGE,
		updateMarginHours: HUBSTAFF_SYNC_OPTION_LIMITS.updateMarginHours.default,
		fullRunEveryDays: HUBSTAFF_SYNC_OPTION_LIMITS.fullRunEveryDays.default,
		linkClientsByName: false,
		linkClientsConfirmedAt: null,
		timeWatermark: null,
		lastFullRunAt: null,
		hubstaffOrganizationId: null,
		lastRunId: null,
		authorizationState: HubstaffAuthorizationState.OK,
		tokenExpiresAt: null
	};
}

/** What a row says, and nothing else of it (no scope, no audit columns). */
function stateOf(integrationId: ID, row?: HubstaffSyncState | null): IHubstaffSyncState {
	const state = defaultState(integrationId);
	if (!row) {
		return state;
	}
	for (const key of Object.keys(state) as Array<keyof IHubstaffSyncState>) {
		if (key !== 'integrationId' && row[key] !== undefined) {
			(state as unknown as Record<string, unknown>)[key] = row[key];
		}
	}
	state.linkClientsByName = Boolean(row.linkClientsByName);
	return state;
}

/**
 * The options a person asked for, checked: every given option within its limits, nothing else. What is left out keeps
 * its value.
 *
 * @throws BadRequestException naming the first option out of its limits.
 */
export function checkedSyncOptions(input: IHubstaffSyncOptionsInput): IHubstaffSyncOptionsInput {
	const options: IHubstaffSyncOptionsInput = {};
	if (input.syncMode !== undefined) {
		if (!Object.values(HubstaffSyncMode).includes(input.syncMode)) {
			throw new BadRequestException(`syncMode must be one of ${Object.values(HubstaffSyncMode).join(', ')}`);
		}
		options.syncMode = input.syncMode;
	}
	for (const name of ['updateMarginHours', 'fullRunEveryDays'] as const) {
		const value = input[name];
		if (value === undefined) {
			continue;
		}
		const { min, max } = HUBSTAFF_SYNC_OPTION_LIMITS[name];
		if (!Number.isInteger(value) || value < min || value > max) {
			throw new BadRequestException(`${name} must be a whole number from ${min} to ${max}`);
		}
		options[name] = value;
	}
	if (input.linkClientsByName !== undefined) {
		if (typeof input.linkClientsByName !== 'boolean') {
			throw new BadRequestException('linkClientsByName must be true or false');
		}
		options.linkClientsByName = input.linkClientsByName;
	}
	return options;
}

/**
 * The sync state of Hubstaff connections: read with the defaults where none was written, and the options a person
 * may change. It never holds or answers a credential.
 */
@Injectable()
export class HubstaffSyncStateService {
	constructor(
		private readonly _states: TypeOrmHubstaffSyncStateRepository,
		private readonly _integrationTenants: IntegrationTenantService
	) {}

	/**
	 * The state of a connection of the caller's tenant, within the caller's organization boundary.
	 *
	 * @throws NotFoundException when the tenant has no such Hubstaff connection, or it lies outside that boundary.
	 */
	async read(integrationId: ID): Promise<IHubstaffSyncState> {
		const connection = await this.connectionOf(integrationId);
		return stateOf(connection.id, await this.rowOf(connection));
	}

	/**
	 * Changes the options of a connection's sync; what the input leaves out keeps its value. The row is written on the
	 * first change; an input that changes nothing writes nothing.
	 *
	 * @throws BadRequestException when an option is out of its limits; nothing is written.
	 * @throws NotFoundException as `read` does.
	 */
	async updateOptions(integrationId: ID, input: IHubstaffSyncOptionsInput): Promise<IHubstaffSyncState> {
		const options = checkedSyncOptions(input ?? {});
		const connection = await this.connectionOf(integrationId);
		const current = stateOf(connection.id, await this.rowOf(connection));
		// Options sent again with their values, or with their defaults, write nothing. A change writes every option
		// given, not only those that differ from the state read: two changes at once end as one of them, whole.
		const changes = Object.entries(options).some(
			([name, value]) => current[name as keyof IHubstaffSyncState] !== value
		);
		if (!changes) {
			return current;
		}
		// Linking clients by name switched on or off: its first run waits for a preview to be confirmed again
		const relink =
			options.linkClientsByName !== undefined && options.linkClientsByName !== current.linkClientsByName;
		await this.write(connection, relink ? { ...options, linkClientsConfirmedAt: null } : options);
		const row = await this.rowOf(connection);
		// The connection was removed while its options were written: removed for good, its row went with it; removed
		// (soft), the row stays, and the connection is no longer found. A lookup that fails confirms nothing: it fails
		// the change.
		if (!row || !(await this.stillStored(connection, { failedLookup: 'throws' }))) {
			throw new NotFoundException('Hubstaff integration not found');
		}
		return stateOf(connection.id, row);
	}

	/**
	 * Records the latest run of a connection, over the run its start read as the latest: a start that records its run
	 * late (a request that stalled) never replaces the record of a run started after it. Its run then moves no
	 * progress (see `recordRunEnd`), and the next run reads its days again.
	 *
	 * @param previous The connection's latest run as the start read it; `null` for none.
	 */
	async recordRun(connection: IIntegrationTenant, runId: ID, previous: ID | null): Promise<void> {
		// A first row another start made meanwhile is written only as the condition below allows
		if (await this.insertFirstRow(connection, { lastRunId: runId })) {
			return;
		}
		await this._states.update(
			{
				integrationId: connection.id,
				tenantId: connection.tenantId,
				lastRunId: previous ? Equal(previous) : IsNull()
			},
			{ lastRunId: runId }
		);
	}

	/**
	 * Records whether Hubstaff still accepts a connection's authorization: `EXPIRED` once it refused to renew it, `OK`
	 * once it is authorized again.
	 */
	async recordAuthorization(connection: IIntegrationTenant, authorizationState: HubstaffAuthorizationState): Promise<void> {
		await this.write(connection, { authorizationState });
	}

	/**
	 * The Hubstaff connection of the caller's tenant, within the caller's organization boundary.
	 *
	 * @throws NotFoundException when the tenant has no such Hubstaff connection, or it lies outside that boundary.
	 */
	async connection(integrationId: ID): Promise<IIntegrationTenant> {
		return this.connectionOf(integrationId);
	}

	/** The state of a connection already read (see `connection`). */
	async stateFor(connection: IIntegrationTenant): Promise<IHubstaffSyncState> {
		return stateOf(connection.id, await this.rowOf(connection));
	}

	/**
	 * Records where a run that succeeded ended: the end of the time it read and, for a full run, its start. Neither
	 * goes back: a run of past days ending before the last run leaves them as they are. The connection's latest run, of
	 * another Hubstaff organization than the one the progress belongs to, replaces it.
	 */
	async recordRunEnd(connection: IIntegrationTenant, end: IHubstaffRunEnd): Promise<void> {
		const state = await this.stateFor(connection);
		if (state.hubstaffOrganizationId && state.hubstaffOrganizationId !== end.hubstaffOrganizationId) {
			// Only while the run is the connection's latest, and the progress still the organization's it was read
			// as: a late end of an earlier run (a last step that outlived its lease) leaves what a newer run wrote
			if (!end.runId || state.lastRunId !== end.runId) {
				return;
			}
			await this._states.update(
				{
					integrationId: connection.id,
					tenantId: connection.tenantId,
					hubstaffOrganizationId: state.hubstaffOrganizationId,
					lastRunId: end.runId
				},
				{
					timeWatermark: end.watermark,
					lastFullRunAt: end.fullRunAt ?? null,
					hubstaffOrganizationId: end.hubstaffOrganizationId
				}
			);
			return;
		}
		const later = (stored: Date | null | undefined, at?: Date) =>
			at && (!stored || new Date(stored).getTime() < at.getTime()) ? at : undefined;
		const timeWatermark = later(state.timeWatermark, end.watermark);
		const lastFullRunAt = later(state.lastFullRunAt, end.fullRunAt);
		if (!timeWatermark && !lastFullRunAt) {
			return;
		}
		const organization = state.hubstaffOrganizationId ? {} : { hubstaffOrganizationId: end.hubstaffOrganizationId };
		// A first row another request made meanwhile is written only as the conditions below allow
		const inserted = await this.insertFirstRow(connection, {
			...(timeWatermark ? { timeWatermark } : {}),
			...(lastFullRunAt ? { lastFullRunAt } : {}),
			...organization
		});
		if (inserted) {
			return;
		}
		// Each is written only over an earlier value, as stored when it is written: the end of a run read before a
		// newer run wrote its own (a last step that outlived its lease) never moves that one back. And only while the
		// progress is still the Hubstaff organization's it was read as: a run of another one that replaced it meanwhile
		// keeps its own. Progress of none read is claimed by this one, which the second write then finds. And only by
		// the connection's latest run: an earlier one's end, worked out against progress a newer run replaced since,
		// could carry it over days nobody read. A run whose start could not record it moves nothing: the next run
		// reads its days again.
		const where = {
			integrationId: connection.id,
			tenantId: connection.tenantId,
			hubstaffOrganizationId:
				state.hubstaffOrganizationId ??
				(end.hubstaffOrganizationId ? Or(IsNull(), Equal(end.hubstaffOrganizationId)) : IsNull()),
			...(end.runId ? { lastRunId: end.runId } : {})
		};
		if (timeWatermark) {
			await this._states.update(
				{ ...where, timeWatermark: Or(IsNull(), LessThan(timeWatermark)) },
				{ timeWatermark, ...organization }
			);
		}
		if (lastFullRunAt) {
			await this._states.update(
				{ ...where, lastFullRunAt: Or(IsNull(), LessThan(lastFullRunAt)) },
				{ lastFullRunAt, ...organization }
			);
		}
	}

	/**
	 * Writes some of a connection's state. Its row is created, with the defaults, on its first write; when another
	 * request created it meanwhile (the connection has one row), these values are written over that row instead.
	 */
	private async write(connection: IIntegrationTenant, values: Partial<IHubstaffSyncState>): Promise<void> {
		if (await this.insertFirstRow(connection, values)) {
			return;
		}
		await this._states.update({ integrationId: connection.id, tenantId: connection.tenantId }, values);
	}

	/**
	 * Creates a connection's row, with the defaults and these values, when it has none: `true` once created. `false`
	 * when it has one, or another request created it meanwhile, which is left as it is.
	 */
	private async insertFirstRow(
		connection: IIntegrationTenant,
		values: Partial<IHubstaffSyncState>
	): Promise<boolean> {
		if (await this.rowOf(connection)) {
			return false;
		}
		try {
			await this._states.save(
				this._states.create({
					...defaultState(connection.id),
					...values,
					integrationId: connection.id,
					tenantId: connection.tenantId,
					organizationId: connection.organizationId
				})
			);
			return true;
		} catch (error) {
			// Only a first row another request made meanwhile is left to the caller: any other failure is this save's
			// own, and so is one whose row cannot be read after it
			const lostRace = isUniqueViolation(error) && !!(await this.rowOf(connection).catch(() => null));
			if (!lostRace) {
				// The connection was removed while its first row was written: its key refused the row
				if (!(await this.stillStored(connection))) {
					throw new NotFoundException('Hubstaff integration not found');
				}
				throw error;
			}
			return false;
		}
	}

	/** The Hubstaff connection of the caller's tenant, within the caller's organization boundary. */
	private async connectionOf(integrationId: ID): Promise<IIntegrationTenant> {
		const tenantId = RequestContext.currentTenantId();
		const connection = tenantId
			? await this._integrationTenants
					.findOneByOptions({ where: { id: integrationId, tenantId, name: IntegrationEnum.HUBSTAFF } })
					.catch(absentAsNull)
			: null;
		if (!connection || !isWithinOrganizationBoundary(connection.organizationId)) {
			throw new NotFoundException('Hubstaff integration not found');
		}
		return connection;
	}

	/**
	 * Whether a connection read before is still stored. When that cannot be read, it is taken as stored, so the failure
	 * it would explain keeps its own error; with `failedLookup: 'throws'`, the lookup's failure is thrown.
	 */
	private async stillStored(
		connection: IIntegrationTenant,
		{ failedLookup }: { failedLookup?: 'throws' } = {}
	): Promise<boolean> {
		try {
			return Boolean(
				await this._integrationTenants
					.findOneByOptions({
						where: { id: connection.id, tenantId: connection.tenantId, name: IntegrationEnum.HUBSTAFF }
					})
					.catch(absentAsNull)
			);
		} catch (error) {
			if (failedLookup === 'throws') {
				throw error;
			}
			return true;
		}
	}

	private rowOf(connection: IIntegrationTenant): Promise<HubstaffSyncState | null> {
		return this._states.findOne({ where: { integrationId: connection.id, tenantId: connection.tenantId } });
	}
}

import {
	Body,
	Controller,
	Get,
	Header,
	Headers,
	HttpCode,
	HttpStatus,
	Param,
	Post,
	Put,
	Query,
	UseGuards
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiResponse, ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsEnum, IsInt, IsNotEmpty, IsOptional, IsString, Matches, Max, Min } from 'class-validator';
import {
	HubstaffSyncMode,
	HUBSTAFF_SYNC_OPTION_LIMITS,
	ID,
	IHubstaffRun,
	IHubstaffRunPage,
	IHubstaffRunStartInput,
	IHubstaffSyncOptionsInput,
	IHubstaffSyncState,
	PermissionsEnum
} from '@gauzy/contracts';
import { FeatureFlag } from '@gauzy/common';
import {
	FeatureFlagGuard,
	Idempotent,
	PermissionGuard,
	Permissions,
	TenantPermissionGuard,
	UseValidationPipe,
	UUIDValidationPipe
} from '@gauzy/core';
import { HubstaffFeatures } from './hubstaff.features';
import { HubstaffSyncStateService } from './hubstaff-sync-state.service';
import { HubstaffSyncRunService } from './hubstaff-sync-run.service';

const { updateMarginHours, fullRunEveryDays } = HUBSTAFF_SYNC_OPTION_LIMITS;

/** The options of a connection's sync a person may change; what is left out keeps its value. */
export class HubstaffSyncOptionsDTO implements IHubstaffSyncOptionsInput {
	@ApiPropertyOptional({ enum: HubstaffSyncMode })
	@IsOptional()
	@IsEnum(HubstaffSyncMode)
	syncMode?: HubstaffSyncMode;

	@ApiPropertyOptional({ minimum: updateMarginHours.min, maximum: updateMarginHours.max })
	@IsOptional()
	@IsInt()
	@Min(updateMarginHours.min)
	@Max(updateMarginHours.max)
	updateMarginHours?: number;

	@ApiPropertyOptional({ minimum: fullRunEveryDays.min, maximum: fullRunEveryDays.max })
	@IsOptional()
	@IsInt()
	@Min(fullRunEveryDays.min)
	@Max(fullRunEveryDays.max)
	fullRunEveryDays?: number;

	@ApiPropertyOptional({
		description:
			"Links each new Hubstaff client to the organization's one client contact of the same name, ignoring " +
			'case and spaces; with several such contacts it links none and lists an issue. Runs leave new clients ' +
			'until the preview of linking is confirmed, and switching it on or off asks for that preview again.'
	})
	@IsOptional()
	@IsBoolean()
	linkClientsByName?: boolean;
}

/** A connection's sync state, as the routes answer it: no credential, no scope columns. */
export class HubstaffSyncStateDTO implements IHubstaffSyncState {
	@ApiProperty() integrationId!: ID;
	@ApiProperty({ enum: HubstaffSyncMode }) syncMode!: HubstaffSyncMode;
	@ApiProperty() updateMarginHours!: number;
	@ApiProperty() fullRunEveryDays!: number;
	@ApiProperty() linkClientsByName!: boolean;
	@ApiPropertyOptional({ nullable: true }) linkClientsConfirmedAt?: Date | null;
	@ApiPropertyOptional({ nullable: true }) timeWatermark?: Date | null;
	@ApiPropertyOptional({ nullable: true }) lastFullRunAt?: Date | null;
	@ApiPropertyOptional({ nullable: true, description: 'The Hubstaff organization the watermark belongs to.' })
	hubstaffOrganizationId?: string | null;
	@ApiPropertyOptional({ nullable: true }) lastRunId?: ID | null;
	@ApiProperty() authorizationState!: IHubstaffSyncState['authorizationState'];
	@ApiPropertyOptional({ nullable: true }) tokenExpiresAt?: Date | null;
}

/** What a run is asked to import: a Hubstaff organization's records, and its time over a range of days. */
export class HubstaffRunStartDTO implements IHubstaffRunStartInput {
	@ApiProperty({ description: 'The id of the Hubstaff organization.' })
	@IsString()
	@Matches(/^\d{1,20}$/)
	hubstaffOrganizationId!: string;

	@ApiPropertyOptional({
		example: '2026-12-01',
		description:
			'The first day of the time imported, given with `end`. Needed when the connection imports everything in ' +
			'the range, and for the first run of one that imports the changes since the last run.'
	})
	@IsOptional()
	@IsString()
	@IsNotEmpty()
	start?: string;

	@ApiPropertyOptional({
		example: '2026-12-07',
		description: 'The last day of the time imported, given with `start`.'
	})
	@IsOptional()
	@IsString()
	@IsNotEmpty()
	end?: string;

	@ApiPropertyOptional({ description: 'Read the tasks of every project, whatever the mode.' })
	@IsOptional()
	@IsBoolean()
	full?: boolean;
}

/**
 * The sync state and the sync runs of a Hubstaff connection. Behind `FEATURE_HUBSTAFF_SYNC_RUNS`: while it is off for the caller's
 * tenant every route answers `404`, as does a connection of another tenant or outside the caller's organizations.
 */
@ApiTags('Hubstaff Integrations')
@ApiBearerAuth()
@UseGuards(TenantPermissionGuard, PermissionGuard, FeatureFlagGuard)
@FeatureFlag(HubstaffFeatures.SYNC_RUNS)
@Controller('/integration/hubstaff')
export class HubstaffSyncController {
	constructor(
		private readonly _states: HubstaffSyncStateService,
		private readonly _runs: HubstaffSyncRunService
	) {}

	@ApiOperation({ summary: "A connection's sync options, authorization state and how far its last run read." })
	@ApiResponse({ status: 200, type: HubstaffSyncStateDTO })
	@ApiResponse({ status: 404, description: 'No such connection here, or the feature is off.' })
	@Permissions(PermissionsEnum.INTEGRATION_VIEW)
	@Header('Cache-Control', 'no-store')
	@Get('/:integrationId/sync-state')
	read(@Param('integrationId', UUIDValidationPipe) integrationId: ID): Promise<IHubstaffSyncState> {
		return this._states.read(integrationId);
	}

	@ApiOperation({ summary: "Changes a connection's sync options; what the body leaves out keeps its value." })
	@ApiResponse({ status: 200, type: HubstaffSyncStateDTO })
	@ApiResponse({ status: 400, description: 'An option is out of its limits.' })
	@ApiResponse({ status: 404, description: 'No such connection here, or the feature is off.' })
	@Permissions(PermissionsEnum.INTEGRATION_EDIT)
	@UseValidationPipe({ transform: true, whitelist: true })
	@Put('/:integrationId/sync-state')
	update(
		@Param('integrationId', UUIDValidationPipe) integrationId: ID,
		@Body() input: HubstaffSyncOptionsDTO
	): Promise<IHubstaffSyncState> {
		return this._states.updateOptions(integrationId, input);
	}

	@ApiOperation({ summary: "Starts a run of a connection's sync; it goes on after the answer." })
	@ApiResponse({ status: 202, description: 'The run, started.' })
	@ApiResponse({ status: 400, description: 'The range or the Hubstaff organization is missing or out of bounds.' })
	@ApiResponse({ status: 404, description: 'No such connection here, or the feature is off.' })
	@ApiResponse({ status: 409, description: '`HUBSTAFF_SYNC_IN_PROGRESS`: the connection has a live run, named.' })
	@Permissions(PermissionsEnum.INTEGRATION_EDIT)
	@UseValidationPipe({ transform: true, whitelist: true })
	// A start sent again with the same `Idempotency-Key` answers the first run instead of starting another: from the
	// answer the route keeps for a day, then from the run, which keeps the key. A start without a key is as before
	@Idempotent({ scope: 'hubstaff.sync_run.start', resourceType: 'hubstaff_sync_run' })
	@HttpCode(HttpStatus.ACCEPTED)
	@Post('/:integrationId/runs')
	startRun(
		@Param('integrationId', UUIDValidationPipe) integrationId: ID,
		@Body() input: HubstaffRunStartDTO,
		@Headers('idempotency-key') idempotencyKey?: string
	): Promise<IHubstaffRun> {
		return this._runs.start(integrationId, input, { idempotencyKey });
	}

	@ApiOperation({ summary: "A connection's sync runs, newest first, fifty a page." })
	@ApiResponse({ status: 200, description: 'A page of runs, and the cursor of the next.' })
	@ApiResponse({ status: 404, description: 'No such connection here, or the feature is off.' })
	@Permissions(PermissionsEnum.INTEGRATION_VIEW)
	@Header('Cache-Control', 'no-store')
	@Get('/:integrationId/runs')
	listRuns(
		@Param('integrationId', UUIDValidationPipe) integrationId: ID,
		@Query('cursor') cursor?: string
	): Promise<IHubstaffRunPage> {
		return this._runs.list(integrationId, typeof cursor === 'string' ? cursor : undefined);
	}

	@ApiOperation({ summary: 'A sync run: where it is, what it imported, what it left and why.' })
	@ApiResponse({ status: 200, description: 'The run.' })
	@ApiResponse({ status: 404, description: 'No such run of this connection, or the feature is off.' })
	@Permissions(PermissionsEnum.INTEGRATION_VIEW)
	@Header('Cache-Control', 'no-store')
	@Get('/:integrationId/runs/:runId')
	getRun(
		@Param('integrationId', UUIDValidationPipe) integrationId: ID,
		@Param('runId', UUIDValidationPipe) runId: ID
	): Promise<IHubstaffRun> {
		return this._runs.get(integrationId, runId);
	}

	@ApiOperation({
		summary: 'Asks a live sync run to stop; what it imported is kept.',
		description: 'A run that is already stamping its sync as complete cannot be stopped, and succeeds.'
	})
	@ApiResponse({ status: 200, description: 'The run, asked to stop.' })
	@ApiResponse({ status: 404, description: 'No such run of this connection, or the feature is off.' })
	@ApiResponse({ status: 409, description: 'The run has already ended.' })
	@Permissions(PermissionsEnum.INTEGRATION_EDIT)
	@HttpCode(HttpStatus.OK)
	@Post('/:integrationId/runs/:runId/cancel')
	cancelRun(
		@Param('integrationId', UUIDValidationPipe) integrationId: ID,
		@Param('runId', UUIDValidationPipe) runId: ID
	): Promise<IHubstaffRun> {
		return this._runs.cancel(integrationId, runId);
	}
}

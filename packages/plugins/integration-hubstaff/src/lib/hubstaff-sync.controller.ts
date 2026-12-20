import { Body, Controller, Get, Header, Param, Put, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiResponse, ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsEnum, IsInt, IsOptional, Max, Min } from 'class-validator';
import {
	HubstaffSyncMode,
	HUBSTAFF_SYNC_OPTION_LIMITS,
	ID,
	IHubstaffSyncOptionsInput,
	IHubstaffSyncState,
	PermissionsEnum
} from '@gauzy/contracts';
import { FeatureFlag } from '@gauzy/common';
import {
	FeatureFlagGuard,
	PermissionGuard,
	Permissions,
	TenantPermissionGuard,
	UseValidationPipe,
	UUIDValidationPipe
} from '@gauzy/core';
import { HubstaffFeatures } from './hubstaff.features';
import { HubstaffSyncStateService } from './hubstaff-sync-state.service';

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

	@ApiPropertyOptional()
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

/**
 * The sync state of a Hubstaff connection. Behind `FEATURE_HUBSTAFF_SYNC_RUNS`: while it is off for the caller's
 * tenant every route answers `404`, as does a connection of another tenant or outside the caller's organizations.
 */
@ApiTags('Hubstaff Integrations')
@ApiBearerAuth()
@UseGuards(TenantPermissionGuard, PermissionGuard, FeatureFlagGuard)
@FeatureFlag(HubstaffFeatures.SYNC_RUNS)
@Controller('/integration/hubstaff')
export class HubstaffSyncController {
	constructor(private readonly _states: HubstaffSyncStateService) {}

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
}

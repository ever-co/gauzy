import { Controller, Get, Header, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { FeatureFlag } from '@gauzy/common';
import { FeatureFlagGuard, PermissionGuard, TenantPermissionGuard, UseValidationPipe } from '@gauzy/core';
import { AdminConsoleFeatures } from '../admin-console.features';
import { SettingsHubQueryDTO } from './dto/settings-hub-query.dto';
import { SettingsHubService } from './settings-hub.service';
import { ISettingsHubView } from './settings-hub.types';

/**
 * The settings hub: every settings page the signed-in user may open, by area, searchable by name and by the settings
 * a page holds.
 *
 * Open to every user of a tenant with the console on (404 while it is off); each page is filtered by its own
 * permissions, feature and audience, so the route names no permission of its own.
 */
@ApiTags('Administration console')
@ApiBearerAuth()
@UseGuards(TenantPermissionGuard, PermissionGuard, FeatureFlagGuard)
@FeatureFlag(AdminConsoleFeatures.ADMIN_CONSOLE)
@Controller('/admin/settings-hub')
export class SettingsHubController {
	constructor(private readonly hub: SettingsHubService) {}

	@ApiOperation({ summary: 'The settings pages the signed-in user may open, by area; names only, never a value.' })
	@Header('Cache-Control', 'no-store')
	@UseValidationPipe({ transform: true, whitelist: true })
	@Get()
	find(@Query() query: SettingsHubQueryDTO): Promise<ISettingsHubView> {
		return this.hub.find(query.q);
	}
}

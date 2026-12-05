import { Module } from '@nestjs/common';
import { RolePermissionModule } from '@gauzy/core';
import { EverInstanceModule } from '@gauzy/plugin-ever-instance';
import { EverConnectLicenceMembers } from './licence-members';
import { EverConnectLicenceController } from './licence-summary.controller';
import { EverConnectLicenceSummaryService } from './licence-summary.service';

/**
 * The licence summary of a self-hosted installation: one read-only route, a count and nothing else. No
 * entity, no migration, no timer, no subscriber and no outbound request.
 *
 * It is a module of its own because it has to answer where the Ever Platform connection is not loaded
 * (`EVER_CONNECT_ENABLED` unset, the default): there it answers `not_connected`. Where the connection
 * is loaded, its global module provides `EVER_CONNECT_LICENCE_SOURCE`, which this one asks for optionally.
 */
@Module({
	// The tenant guard of the route needs the role permissions; the operator check is the installation's.
	imports: [EverInstanceModule, RolePermissionModule],
	controllers: [EverConnectLicenceController],
	providers: [EverConnectLicenceMembers, EverConnectLicenceSummaryService]
})
export class EverConnectLicenceModule {}

import { Module } from '@nestjs/common';
import { FeatureModule, RolePermissionModule, UserModule, UserOrganizationModule } from '@gauzy/core';
import { AdminMembersController } from './admin-members.controller';
import { AdminMembersService } from './admin-members.service';

/**
 * The members route of the console: `UserModule` reads the users with their roles, `UserOrganizationModule` adds the
 * membership, and `FeatureModule` and `RolePermissionModule` serve the feature and permission guards.
 */
@Module({
	imports: [UserModule, UserOrganizationModule, FeatureModule, RolePermissionModule],
	controllers: [AdminMembersController],
	providers: [AdminMembersService]
})
export class AdminMembersModule {}

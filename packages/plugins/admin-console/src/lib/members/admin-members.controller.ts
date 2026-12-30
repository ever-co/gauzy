import { Body, Controller, HttpCode, HttpStatus, Param, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { ID, IUserOrganization, PermissionsEnum } from '@gauzy/contracts';
import { FeatureFlag } from '@gauzy/common';
import {
	FeatureFlagGuard,
	PermissionGuard,
	Permissions,
	TenantPermissionGuard,
	UseValidationPipe,
	UUIDValidationPipe
} from '@gauzy/core';
import { AdminConsoleFeatures } from '../admin-console.features';
import { AdminMembersService } from './admin-members.service';
import { AddOrganizationMemberDTO } from './dto/add-organization-member.dto';

/**
 * The members of an organization: an existing user of the tenant added without an invitation, by a caller who may
 * send invitations (`ORG_INVITE_EDIT`).
 */
@ApiTags('Administration console')
@ApiBearerAuth()
@UseGuards(TenantPermissionGuard, PermissionGuard, FeatureFlagGuard)
@FeatureFlag(AdminConsoleFeatures.ADMIN_CONSOLE)
@Permissions(PermissionsEnum.ORG_INVITE_EDIT)
@Controller('/admin/organizations')
export class AdminMembersController {
	constructor(private readonly members: AdminMembersService) {}

	@ApiOperation({ summary: 'Add an existing user of the tenant to the organization, without an invitation.' })
	@ApiResponse({ status: HttpStatus.CREATED, description: 'The membership, added or already there.' })
	@HttpCode(HttpStatus.CREATED)
	@UseValidationPipe({ whitelist: true })
	@Post('/:id/members')
	add(
		@Param('id', UUIDValidationPipe) organizationId: ID,
		@Body() body: AddOrganizationMemberDTO
	): Promise<IUserOrganization> {
		return this.members.addExistingUser(organizationId, body.userId);
	}
}

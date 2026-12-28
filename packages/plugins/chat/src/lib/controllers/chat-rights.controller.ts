import { Controller, Get, Header, Param, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { FeatureFlag } from '@gauzy/common';
import { FeatureEnum, IChatRights, ID, PermissionsEnum } from '@gauzy/contracts';
import { FeatureFlagGuard, PermissionGuard, Permissions, TenantPermissionGuard, UUIDValidationPipe } from '@gauzy/core';
import { CHAT_ROUTE_PREFIX } from '../chat.constants';
import { ChatAccessService } from '../services/chat-access.service';

/**
 * `/api/chat/conversations/:id/rights`: what the caller may do in a conversation, so a client shows only the actions
 * the server accepts. A controller of its own because chat administration is a feature of its own: it answers only
 * where the tenant switched both `FEATURE_CHAT` and `FEATURE_CHAT_ADMINISTRATION` on, and 404 otherwise. The caller
 * and the 404 of a conversation they may not read are those of every chat route.
 */
@ApiTags('Chat administration')
@ApiBearerAuth()
@UseGuards(TenantPermissionGuard, PermissionGuard, FeatureFlagGuard)
@FeatureFlag(FeatureEnum.FEATURE_CHAT)
@FeatureFlag(FeatureEnum.FEATURE_CHAT_ADMINISTRATION)
@Permissions(PermissionsEnum.CHAT_VIEW)
@Controller(CHAT_ROUTE_PREFIX)
export class ChatRightsController {
	constructor(private readonly access: ChatAccessService) {}

	@Get('/conversations/:id/rights')
	@Header('Cache-Control', 'no-store')
	@ApiOperation({ summary: 'What I may do in a conversation: the actions the server accepts from me as it is now.' })
	async rights(@Param('id', UUIDValidationPipe) id: ID): Promise<IChatRights> {
		return this.access.rights(id, this.access.caller());
	}
}

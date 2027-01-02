import { RequestContext } from '@gauzy/core';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { CommandHandler, ICommandHandler } from '@nestjs/cqrs';
import { PluginSubscriptionService, PluginTenantService } from '../../../../domain';
import { DeletePluginSubscriptionCommand } from '../delete-plugin-subscription.command';

@CommandHandler(DeletePluginSubscriptionCommand)
export class DeletePluginSubscriptionCommandHandler implements ICommandHandler<DeletePluginSubscriptionCommand> {
	constructor(
		private readonly pluginSubscriptionService: PluginSubscriptionService,
		private readonly pluginTenantService: PluginTenantService
	) {}

	async execute(command: DeletePluginSubscriptionCommand): Promise<void> {
		const { subscriptionId, pluginId } = command;

		const { success, record: subscription } = await this.pluginSubscriptionService.findOneOrFailByIdString(
			subscriptionId
		);
		if (!success || (pluginId && subscription.pluginId !== pluginId)) {
			throw new NotFoundException(`Plugin subscription with ID ${subscriptionId} not found`);
		}

		const pluginTenantId = command.pluginTenantId ?? subscription.pluginTenantId;
		// The user who loses the access is the subscriber, who is not always the one deleting
		const userToRemoveId = subscription.subscriberId ?? RequestContext.currentUserId();

		try {
			// The list is a relation: without it there is nothing to remove the user from
			const tenant = await this.pluginTenantService.findOneByIdString(pluginTenantId, {
				relations: ['allowedUsers']
			});

			if (userToRemoveId) {
				// Remove the user from the allowed users of the tenant.
				tenant.removeAllowedUser(userToRemoveId);
				// Save the updated tenant.
				await this.pluginTenantService.save(tenant);
			}

			// Ensure the subscription record is removed so duplicate subscriptions
			// (same pluginId, subscriberId, tenantId) can be created later.
			await this.pluginSubscriptionService.delete(subscription.id);

			// The plugin tenant goes with the user who approved it, unless other users still subscribe through it:
			// deleting it deletes their subscriptions too.
			if (userToRemoveId && tenant.approvedById === userToRemoveId) {
				const others = await this.pluginSubscriptionService.find({ where: { pluginTenantId } });
				if (others.length === 0) {
					await this.pluginTenantService.deletePluginTenant(pluginTenantId);
				}
			}
		} catch (error) {
			throw new BadRequestException(`Failed to delete plugin subscription: ${error.message}`);
		}
	}
}

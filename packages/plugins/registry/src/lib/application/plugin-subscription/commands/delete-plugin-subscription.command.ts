import { ID } from '@gauzy/contracts';
import { ICommand } from '@nestjs/cqrs';

export class DeletePluginSubscriptionCommand implements ICommand {
	public static readonly type = '[Plugin Subscription] Delete';

	/**
	 * @param subscriptionId - The subscription to delete
	 * @param pluginTenantId - Its plugin tenant; read from the subscription when it is not given
	 * @param pluginId - The plugin the caller named; a subscription of another plugin is not found
	 */
	constructor(
		public readonly subscriptionId: ID,
		public readonly pluginTenantId?: ID,
		public readonly pluginId?: ID
	) {}
}

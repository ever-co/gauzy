import { ID, PluginScope } from '@gauzy/contracts';
import { RequestContext } from '@gauzy/core';
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { CommandHandler, ICommandHandler } from '@nestjs/cqrs';
import {
	PluginInstallation,
	PluginInstallationService,
	PluginSubscriptionAccessService,
	PluginVersionService
} from '../../../../domain';
import { IPluginInstallation } from '../../../../shared';
import { InstallPluginCommand } from '../../commands/install-plugin.command';

/**
 * Command handler responsible for handling the installation of plugins.
 */
@CommandHandler(InstallPluginCommand)
export class InstallPluginCommandHandler implements ICommandHandler<InstallPluginCommand> {
	private readonly accessDeniedMessages: Record<PluginScope, string> = {
		[PluginScope.USER]:
			'You do not have an active subscription for this plugin. Please subscribe to install and use it.',
		[PluginScope.ORGANIZATION]:
			'Your organization does not have an active subscription for this plugin. Please contact your administrator.',
		[PluginScope.TENANT]:
			'Your tenant does not have an active subscription for this plugin. Please contact your administrator.'
	};

	constructor(
		/**
		 * Service responsible for handling plugin installation logic.
		 */
		private readonly installationService: PluginInstallationService,
		/**
		 * Service responsible for validating plugin subscription access.
		 */
		private readonly subscriptionAccessService: PluginSubscriptionAccessService,
		/**
		 * Service responsible for reading the versions of a plugin.
		 */
		private readonly versionService: PluginVersionService
	) {}

	/**
	 * Executes the command to install a plugin.
	 *
	 * @param command - The install plugin command containing the plugin ID and version information.
	 * @returns A promise that resolves when the plugin installation is completed.
	 * @throws {NotFoundException} If the plugin installation entry is not found.
	 * @throws {ForbiddenException} If user doesn't have proper subscription for plugin installation.
	 */
	public async execute(command: InstallPluginCommand): Promise<IPluginInstallation> {
		const {
			pluginId,
			input: { versionId }
		} = command;
		const userId = RequestContext.currentUserId();
		const tenantId = RequestContext.currentTenantId();
		const organizationId = RequestContext.currentOrganizationId();

		// Get employeeId - may be null for users without employee records or with CHANGE_SELECTED_EMPLOYEE permission
		const currentUser = RequestContext.currentUser();
		const installedById = currentUser?.employeeId || null;

		// Ensure user has an associated employee record
		if (!installedById) {
			throw new ForbiddenException(
				'Plugin installation requires an associated employee record. Please contact your administrator.'
			);
		}

		// Check if user has valid subscription for this plugin (any scope: user, organization, or tenant)
		const state = await this.subscriptionAccessService.getSubscriptionDetails(
			pluginId,
			tenantId,
			organizationId,
			userId
		);

		// Ensure user has access to install the plugin
		this.ensurePluginAccess(state);
		await this.ensureVersionOfPlugin(versionId, pluginId);

		// Build where clause for finding existing installation (status excluded to avoid UNIQUE constraint violations
		// when re-installing after a previous uninstall)
		const whereClause = {
			pluginId,
			versionId,
			installedById
		};

		// Find existing plugin installation
		const { success, record: found } = await this.installationService.findOneOrFailByOptions({ where: whereClause });

		if (success && found.isInstalled()) {
			// Plugin is already installed, return the existing record
			return found;
		}

		// The installation quota limits new installations only, never the use of an existing one
		if (state.pluginTenant && !state.pluginTenant.canInstallMore()) {
			throw new ForbiddenException('The installation quota of this plugin has been reached.');
		}

		// Create the PluginInstallation entity
		const installationData: Partial<IPluginInstallation> = success
			? found
			: {
					tenantId,
					pluginId,
					versionId,
					installedById,
					...(organizationId && { organizationId })
				};

		const installation = Object.assign(new PluginInstallation(), installationData);

		// Mark the plugin installation as installed
		installation.markAsInstalled();

		// Persist the plugin installation record
		return this.installationService.save(installation);
	}

	/**
	 * Access was checked for the plugin of the path alone, so the version has to be one of it. A retired version still
	 * is: what was installed can be installed again.
	 */
	private async ensureVersionOfPlugin(versionId: ID, pluginId: ID): Promise<void> {
		const isVersionOfPlugin = await this.versionService.typeOrmPluginVersionRepository.exists({
			where: { id: versionId, pluginId },
			withDeleted: true
		});
		if (!isVersionOfPlugin) {
			throw new NotFoundException(`Version with ID ${versionId} not found for plugin ${pluginId}`);
		}
	}

	private ensurePluginAccess(state: { hasAccess: boolean; accessLevel: PluginScope }): void {
		if (state.hasAccess) return;
		const message = this.accessDeniedMessages[state.accessLevel] ?? 'Access denied. Missing valid subscription.';
		throw new ForbiddenException(message);
	}
}

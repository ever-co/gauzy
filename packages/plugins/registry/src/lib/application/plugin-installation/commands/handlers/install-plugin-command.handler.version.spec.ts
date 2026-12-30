/**
 * `POST /plugins/:pluginId/installations` checked the caller's access to the plugin of the path, and then installed
 * whatever version the body named, one of another plugin included.
 */
jest.mock('@gauzy/core', () => ({
	RequestContext: {
		currentUserId: () => 'user-a',
		currentTenantId: () => 'tenant-a',
		currentOrganizationId: () => 'organization-a',
		currentUser: () => ({ id: 'user-a', employeeId: 'employee-a' })
	}
}));
jest.mock('../../../../domain', () => ({
	PluginInstallation: class PluginInstallation {
		status?: string;
		markAsInstalled() {
			this.status = 'installed';
		}
	},
	PluginInstallationService: class {},
	PluginSubscriptionAccessService: class {},
	PluginVersionService: class {}
}));

import { NotFoundException } from '@nestjs/common';
import { InstallPluginCommand } from '../install-plugin.command';
import { InstallPluginCommandHandler } from './install-plugin-command.handler';

const VERSIONS = [
	{ id: 'version-1', pluginId: 'plugin-a', deletedAt: null },
	{ id: 'version-0', pluginId: 'plugin-a', deletedAt: new Date('2026-01-01') },
	{ id: 'version-of-b', pluginId: 'plugin-b', deletedAt: null }
];

function handlerWith(stored: object | null) {
	const installations = {
		findOneOrFailByOptions: jest.fn(async () => ({ success: stored !== null, record: stored })),
		save: jest.fn(async (installation: object) => installation)
	};
	const versions = {
		typeOrmPluginVersionRepository: {
			exists: async ({ where, withDeleted }: any) =>
				VERSIONS.some(
					(version) =>
						version.id === where.id && version.pluginId === where.pluginId && (withDeleted || !version.deletedAt)
				)
		}
	};
	const handler = new InstallPluginCommandHandler(
		installations as never,
		{ getSubscriptionDetails: async () => ({ hasAccess: true }) } as never,
		versions as never
	);
	return { handler, installations };
}

describe('installing a version of a plugin', () => {
	it('refuses a version of another plugin, and stores nothing', async () => {
		const { handler, installations } = handlerWith(null);

		await expect(
			handler.execute(new InstallPluginCommand('plugin-a', { versionId: 'version-of-b' }))
		).rejects.toBeInstanceOf(NotFoundException);
		expect(installations.save).not.toHaveBeenCalled();
	});

	it('installs a version of the plugin', async () => {
		const { handler } = handlerWith(null);

		await expect(
			handler.execute(new InstallPluginCommand('plugin-a', { versionId: 'version-1' }))
		).resolves.toMatchObject({ pluginId: 'plugin-a', versionId: 'version-1', status: 'installed' });
	});

	it('installs again what was uninstalled, a retired version included', async () => {
		const uninstalled = { id: 'installation-1', versionId: 'version-0', isInstalled: () => false };
		const { handler } = handlerWith(uninstalled);

		await expect(
			handler.execute(new InstallPluginCommand('plugin-a', { versionId: 'version-0' }))
		).resolves.toMatchObject({ id: 'installation-1', status: 'installed' });
	});
});

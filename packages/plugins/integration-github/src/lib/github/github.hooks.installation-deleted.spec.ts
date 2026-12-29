import { IntegrationSettingGetManyCommand } from '@gauzy/core';
import { GithubHooksService } from './github.hooks.service';
import { GithubSyncService } from './github-sync.service';

/**
 * GitHub reports that a customer uninstalled the app. The webhook has no user, so the delete made for a signed-in one
 * failed, was logged, and the connection stayed.
 */
describe('GithubHooksService.installationDeleted', () => {
	const connections = [
		{ id: 'integration-1', tenantId: 'tenant-1' },
		{ id: 'integration-2', tenantId: 'tenant-2' }
	];

	const deliver = async () => {
		const execute = jest.fn(async (_command: IntegrationSettingGetManyCommand) =>
			connections.map((integration) => ({ integration }))
		);
		const integrationTenantService = {
			delete: jest.fn(async () => {
				throw new Error('The record was not found');
			}),
			deleteEndedByProvider: jest.fn(async () => ({ affected: 1 }))
		};
		const sync = new GithubSyncService(
			{ execute } as never,
			{} as never,
			integrationTenantService as never,
			{} as never,
			{} as never,
			{} as never
		);
		const hooks = new GithubHooksService({ execute } as never, sync);

		await hooks.installationDeleted({
			payload: { action: 'deleted', installation: { id: 42000001 }, repositories: [] }
		} as never);
		return { execute, integrationTenantService };
	};

	it('deletes every connection to that installation, each within its own tenant', async () => {
		const { integrationTenantService } = await deliver();

		expect(integrationTenantService.deleteEndedByProvider.mock.calls).toEqual([
			['integration-1', 'tenant-1'],
			['integration-2', 'tenant-2']
		]);
	});

	it('looks the installation up by the text its id is stored as', async () => {
		const { execute } = await deliver();

		const { input } = execute.mock.calls[0][0];
		expect(input.where).toMatchObject({ settingsName: 'installation_id', settingsValue: '42000001' });
	});
});

import { BadRequestException, NotFoundException } from '@nestjs/common';

// The controller's guards and pipes only decorate it here: core itself is not needed, and loading it took minutes.
jest.mock('@gauzy/core', () => ({
	PermissionGuard: class PermissionGuard {},
	TenantPermissionGuard: class TenantPermissionGuard {},
	UUIDValidationPipe: class UUIDValidationPipe {},
	Permissions: () => () => undefined,
	IntegrationSettingService: class IntegrationSettingService {},
	RequestContext: { currentTenantId: () => undefined }
}));
jest.mock('./hubstaff.service', () => ({ HubstaffService: class HubstaffService {} }));
import { HubstaffController } from './hubstaff.controller';
import { HubstaffBearerAccess, HubstaffConnectionAccess } from './hubstaff-credential.service';
import { HUBSTAFF_PAGE_WAIT_BUDGET_MS, HUBSTAFF_SYNC_WAIT_BUDGET_MS, HubstaffWaitBudget } from './hubstaff-request-pacer';

const CONNECTION = '11111111-1111-4111-8111-111111111111';
const CLIENT_TOKEN = 'tok-FROM-THE-CLIENT';

/**
 * A request that names a connection is made with that connection's stored token, read on the server: a token the
 * client sends beside it is ignored. An API client that names no connection keeps sending its own.
 */
describe('HubstaffController — which token a request uses', () => {
	const connection = new HubstaffConnectionAccess(CONNECTION, 'tenant-1');

	function controller() {
		const service = {
			accessFor: jest.fn(async (integrationId: string | undefined, token: string | undefined, budget: HubstaffWaitBudget) => {
				if (integrationId === undefined) {
					return new HubstaffBearerAccess(token, budget);
				}
				if (integrationId !== CONNECTION) {
					throw new NotFoundException('Hubstaff integration not found');
				}
				return connection;
			}),
			fetchOrganizations: jest.fn(async () => []),
			fetchOrganizationProjects: jest.fn(async () => []),
			syncProjects: jest.fn(async () => []),
			syncOrganizations: jest.fn(async () => []),
			autoSync: jest.fn(async () => []),
			getHubstaffToken: jest.fn(async () => ({ settingsName: 'access_token' })),
			refreshToken: jest.fn(async () => ({ access_token: 'renewed' }))
		};
		return { service, controller: new HubstaffController(service as never) };
	}

	it('lists organizations with the connection’s token, ignoring the token sent beside it', async () => {
		const { service, controller: hubstaff } = controller();

		await hubstaff.getOrganizations(CONNECTION, CLIENT_TOKEN);

		expect(service.accessFor).toHaveBeenCalledWith(CONNECTION, undefined, expect.any(HubstaffWaitBudget));
		expect(service.fetchOrganizations).toHaveBeenCalledWith(connection);
	});

	it('lists organizations with the client’s token when no connection is named', async () => {
		const { service, controller: hubstaff } = controller();

		await hubstaff.getOrganizations(undefined, CLIENT_TOKEN);

		const [access] = service.fetchOrganizations.mock.calls[0] as unknown as [HubstaffBearerAccess];
		expect(access).toBeInstanceOf(HubstaffBearerAccess);
		expect(access.token).toBe(CLIENT_TOKEN);
	});

	it('lists projects with the connection’s token', async () => {
		const { service, controller: hubstaff } = controller();

		await hubstaff.getProjects('42', CONNECTION, CLIENT_TOKEN);

		expect(service.fetchOrganizationProjects).toHaveBeenCalledWith({ organizationId: '42', token: connection });
	});

	it.each([
		['syncProjects', { integrationId: CONNECTION, token: CLIENT_TOKEN, organizationId: 'org-1', projects: [] }],
		['syncOrganizations', { integrationId: CONNECTION, token: CLIENT_TOKEN, organizationId: 'org-1', organizations: [] }]
	] as const)('%s uses the connection’s token, not the one in the body', async (route, body) => {
		const { service, controller: hubstaff } = controller();

		await hubstaff[route](body);

		expect(service[route]).toHaveBeenCalledWith({ ...body, token: connection });
	});

	it('runs an automatic sync with the token of the connection in its path, whatever the body says', async () => {
		const { service, controller: hubstaff } = controller();

		await hubstaff.autoSync(CONNECTION, { token: CLIENT_TOKEN, sourceId: 7 });

		expect(service.autoSync).toHaveBeenCalledWith({ sourceId: 7, integrationId: CONNECTION, token: connection });
	});

	it('answers an automatic sync as the sync did, entry by entry: clients of the route read that shape', async () => {
		const { service, controller: hubstaff } = controller();
		const imported = [
			{
				projectsMap: [{ id: 'project-map' }],
				tasks: [[{ id: 'task-map' }]],
				activities: undefined,
				screenshots: undefined
			},
			{ clients: [{ id: 'client-map' }] }
		];
		service.autoSync.mockResolvedValueOnce(imported as never);

		await expect(hubstaff.autoSync(CONNECTION, { sourceId: 7 })).resolves.toBe(imported);
	});

	it('lets the pickers a person waits on wait twenty seconds for Hubstaff, and the syncs two hours', async () => {
		const { service, controller: hubstaff } = controller();

		await hubstaff.getOrganizations(CONNECTION, undefined);
		await hubstaff.getProjects('42', CONNECTION, undefined);
		await hubstaff.syncProjects({ integrationId: CONNECTION, projects: [] });
		await hubstaff.autoSync(CONNECTION, {});

		const budgets = service.accessFor.mock.calls.map(([, , budget]) => (budget as HubstaffWaitBudget).limitMs);
		expect(budgets).toEqual([
			HUBSTAFF_PAGE_WAIT_BUDGET_MS,
			HUBSTAFF_PAGE_WAIT_BUDGET_MS,
			HUBSTAFF_SYNC_WAIT_BUDGET_MS,
			HUBSTAFF_SYNC_WAIT_BUDGET_MS
		]);
	});

	it('answers 404 for a connection of another tenant', async () => {
		const { controller: hubstaff } = controller();

		await expect(hubstaff.getOrganizations('22222222-2222-4222-8222-222222222222', CLIENT_TOKEN)).rejects.toBeInstanceOf(
			NotFoundException
		);
	});

	it('answers 400 for a connection id that is not a UUID', async () => {
		const { service, controller: hubstaff } = controller();

		await expect(hubstaff.getOrganizations('not-a-uuid' as never, CLIENT_TOKEN)).rejects.toBeInstanceOf(BadRequestException);
		expect(service.fetchOrganizations).not.toHaveBeenCalled();
	});

	it('answers 400 for a request that names no connection and sends no token, before any Hubstaff call', async () => {
		const { service, controller: hubstaff } = controller();

		for (const token of [undefined, '', '   ', ['a', 'b']]) {
			await expect(hubstaff.getOrganizations(undefined, token as never)).rejects.toBeInstanceOf(
				BadRequestException
			);
			await expect(hubstaff.getProjects('42', undefined, token as never)).rejects.toBeInstanceOf(
				BadRequestException
			);
		}
		expect(service.accessFor).not.toHaveBeenCalled();
		expect(service.fetchOrganizations).not.toHaveBeenCalled();
		expect(service.fetchOrganizationProjects).not.toHaveBeenCalled();
	});

	it('keeps the token and refresh routes for existing API clients', async () => {
		const { service, controller: hubstaff } = controller();

		await expect(hubstaff.getHubstaffTokenByIntegration(CONNECTION)).resolves.toEqual({ settingsName: 'access_token' });
		await expect(hubstaff.refreshHubstaffTokenByIntegration(CONNECTION)).resolves.toEqual({ access_token: 'renewed' });
		expect(service.refreshToken).toHaveBeenCalledWith(CONNECTION);
	});
});

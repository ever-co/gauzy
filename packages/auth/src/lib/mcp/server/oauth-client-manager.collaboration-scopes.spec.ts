import { OAuth2ClientManager } from './oauth-client-manager';

/**
 * The MCP server's collaboration tool groups are read and written under their own scopes (`chat:read`, `docs:write`,
 * …). A client registers them like the `mcp.*` scopes, and only those: any other scope it names is dropped.
 */
describe('OAuth2ClientManager — collaboration scopes', () => {
	const request = (scope?: string) =>
		({
			client_name: 'MCP client',
			client_type: 'public',
			redirect_uris: ['https://client.example.com/callback'],
			...(scope !== undefined && { scope })
		}) as any;

	it('registers the group scopes it names, and drops unknown ones', async () => {
		const manager = new OAuth2ClientManager();
		const response = await manager.registerClient(
			request('mcp.read chat:write docs:read chat:admin inbox:delete openid')
		);
		expect(manager.getClient(response.client_id)?.scopes).toEqual(['mcp.read', 'chat:write', 'docs:read']);
	});

	it('registers the timesheets scope, a read scope only', async () => {
		const manager = new OAuth2ClientManager();
		const response = await manager.registerClient(request('mcp.read timesheets:read timesheets:write'));
		expect(manager.getClient(response.client_id)?.scopes).toEqual(['mcp.read', 'timesheets:read']);
	});

	it('registers the payroll scope, a read scope only', async () => {
		const manager = new OAuth2ClientManager();
		const response = await manager.registerClient(request('mcp.read payroll:read payroll:write'));
		expect(manager.getClient(response.client_id)?.scopes).toEqual(['mcp.read', 'payroll:read']);
	});

	it('registers the tax, purchasing, pricing and promotions scopes, and drops the writes they lack', async () => {
		const manager = new OAuth2ClientManager();
		const response = await manager.registerClient(
			request(
				'mcp.read tax:read tax:write purchasing:read purchasing:write pricing:read pricing:write promotions:read promotions:write'
			)
		);
		expect(manager.getClient(response.client_id)?.scopes).toEqual([
			'mcp.read',
			'tax:read',
			'purchasing:read',
			'purchasing:write',
			'pricing:read',
			'promotions:read'
		]);
	});

	it('registers the stock scope, a read scope only', async () => {
		const manager = new OAuth2ClientManager();
		const response = await manager.registerClient(request('mcp.read stock:read stock:write'));
		expect(manager.getClient(response.client_id)?.scopes).toEqual(['mcp.read', 'stock:read']);
	});

	it('registers the subscriptions scopes, the write that charges customers among them', async () => {
		const manager = new OAuth2ClientManager();
		const response = await manager.registerClient(request('mcp.read subscriptions:read subscriptions:write'));
		expect(manager.getClient(response.client_id)?.scopes).toEqual([
			'mcp.read',
			'subscriptions:read',
			'subscriptions:write'
		]);
	});

	it('registers the admin console scopes, read and write, and drops admin-console:admin, which does not exist', async () => {
		const manager = new OAuth2ClientManager();
		const response = await manager.registerClient(
			request('mcp.read admin-console:read admin-console:write admin-console:admin')
		);
		expect(manager.getClient(response.client_id)?.scopes).toEqual([
			'mcp.read',
			'admin-console:read',
			'admin-console:write'
		]);
	});

	it('registers the Hubstaff sync scopes, the write that imports time among them', async () => {
		const manager = new OAuth2ClientManager();
		const response = await manager.registerClient(request('mcp.read hubstaff-sync:read hubstaff-sync:write'));
		expect(manager.getClient(response.client_id)?.scopes).toEqual([
			'mcp.read',
			'hubstaff-sync:read',
			'hubstaff-sync:write'
		]);
	});

	it('still registers mcp.read alone by default', async () => {
		const manager = new OAuth2ClientManager();
		const response = await manager.registerClient(request());
		expect(manager.getClient(response.client_id)?.scopes).toEqual(['mcp.read']);
	});

	it('refuses a registration that names no known scope', async () => {
		const manager = new OAuth2ClientManager();
		await expect(manager.registerClient(request('chat:admin'))).rejects.toThrow(/No valid scopes/);
	});
});

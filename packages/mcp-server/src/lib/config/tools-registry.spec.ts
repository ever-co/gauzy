/**
 * The availability the route check writes: an existing tool whose routes it did not find stays listed to MCP clients,
 * and is withheld from agents only where the tenant turned `ai.mcp.hideFailingTools` on.
 *
 * Env for mcp-server module load is set in `src/test-setup.ts`.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createMcpServer } from '../mcp-server';
import { isToolOfferedToAgents, isToolRouteAvailable, toolRouteFailures } from './tools-registry';

jest.mock('./tool-route-availability', () => ({
	TOOL_ROUTE_FAILURES: { get_tasks: ['GET /api/tasks: no route'] }
}));

describe('the availability of a tool whose routes the check did not find', () => {
	it('names why, and leaves every other tool available', () => {
		expect(toolRouteFailures('get_tasks')).toEqual(['GET /api/tasks: no route']);
		expect(isToolRouteAvailable('get_tasks')).toBe(false);
		expect(isToolRouteAvailable('get_projects')).toBe(true);
		expect(toolRouteFailures('constructor')).toEqual([]);
	});

	it('still offers it to agents while the setting is off, and withholds it once it is on', () => {
		expect(isToolOfferedToAgents('get_tasks', { hideFailingTools: false })).toBe(true);
		expect(isToolOfferedToAgents('get_tasks', { hideFailingTools: true })).toBe(false);
		expect(isToolOfferedToAgents('get_projects', { hideFailingTools: true })).toBe(true);
	});

	it('still lists it to an MCP client', async () => {
		const { server } = createMcpServer();
		const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
		const client = new Client({ name: 'availability-spec', version: '0.0.0' });
		await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

		const names = (await client.listTools()).tools.map((tool) => tool.name);
		await client.close();
		await server.close();

		expect(names).toContain('get_tasks');
	});
});

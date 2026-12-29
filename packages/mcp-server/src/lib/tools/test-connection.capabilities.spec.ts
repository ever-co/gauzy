/**
 * `test_mcp_capabilities` tells an assistant which tools it can call. It named every tool of the registry, those of the
 * groups that are switched off too, and a call of one of them answers "not found". It now names the tools the caller can
 * call; what it tells a request over HTTP or WebSocket is in the `tool-group-grants` specs of those transports.
 *
 * Env for mcp-server module load is set in `src/test-setup.ts`.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createMcpServer } from '../mcp-server';

const PAYROLL_TOOLS = ['payroll_register_runs_list', 'payroll_register_run_get', 'payroll_register_summary'];

interface Capabilities {
	tools: Record<string, string[]>;
	toolCounts: Record<string, number>;
	totalTools: number;
}

/** What the tool answers a client of a server started under these switches, and the tools that client can call. */
async function capabilitiesUnder(switches: Record<string, string>) {
	Object.assign(process.env, switches);
	const { server } = createMcpServer();
	const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
	const client = new Client({ name: 'capabilities-spec', version: '0.0.0' });
	await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
	try {
		const answer = await client.callTool({ name: 'test_mcp_capabilities', arguments: {} });
		const [{ text }] = answer.content as Array<{ text: string }>;
		const { tools } = await client.listTools();
		return { capabilities: JSON.parse(text) as Capabilities, callable: tools.map(({ name }) => name) };
	} finally {
		await client.close();
		await server.close();
	}
}

describe('test_mcp_capabilities', () => {
	const saved = { ...process.env };

	beforeEach(() => {
		const inherited = Object.keys(process.env).filter((name) => name.startsWith('GAUZY_MCP_TOOLS_'));
		for (const name of inherited) {
			delete process.env[name];
		}
	});

	afterEach(() => {
		process.env = { ...saved };
	});

	it('names no tool of a group that is switched off, only tools the client can call', async () => {
		const { capabilities, callable } = await capabilitiesUnder({});
		const named = Object.values(capabilities.tools).flat();

		expect(named.filter((name) => !callable.includes(name))).toEqual([]);
		expect(named).toEqual(expect.arrayContaining(['get_tasks', 'get_employees', 'test_mcp_capabilities']));
		expect(Object.keys(capabilities.tools)).not.toContain('payroll');
		expect(Object.keys(capabilities.toolCounts)).toEqual(Object.keys(capabilities.tools));
		expect(capabilities.totalTools).toBe(named.length);
	});

	it('names the payroll tools, and counts them, once their group is switched on', async () => {
		const { capabilities: off } = await capabilitiesUnder({});
		const { capabilities: on } = await capabilitiesUnder({ GAUZY_MCP_TOOLS_PAYROLL: 'true' });

		expect(on.tools).toEqual({ ...off.tools, payroll: PAYROLL_TOOLS });
		expect(on.toolCounts.payroll).toBe(3);
		expect(on.totalTools).toBe(off.totalTools + 3);
	});

	it('names no payroll tool to a client whose scopes do not grant the group', async () => {
		const { capabilities } = await capabilitiesUnder({
			GAUZY_MCP_TOOLS_PAYROLL: 'true',
			GAUZY_MCP_TOOLS_SCOPES: 'timesheets:read'
		});

		expect(Object.keys(capabilities.tools)).not.toContain('payroll');
	});
});

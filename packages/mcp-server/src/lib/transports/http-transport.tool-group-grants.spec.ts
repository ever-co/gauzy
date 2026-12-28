import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { HttpTransport } from './http-transport';
import { createMcpServer } from '../mcp-server';
import { registerPurchasingTools } from '../tools/purchasing';
import { registerTaxTools } from '../tools/tax';

function transportOver(mcpServer: unknown) {
	const transport = Object.create(HttpTransport.prototype) as any;
	Object.assign(transport, { mcpServer });
	transport.callTool = jest.fn(async () => ({ content: [] }));
	return transport;
}

async function routed(transport: any, method: string, params: Record<string, unknown>, tokenScopes?: string[]) {
	const sent: any[] = [];
	const answerTo = {
		start: async () => undefined,
		close: async () => undefined,
		send: (r: unknown) => sent.push(r)
	};
	let tokenInfo;
	if (tokenScopes) {
		tokenInfo = { valid: true, subject: 'user-1', clientId: 'client-1', scopes: tokenScopes };
	}
	await transport.routeMcpRequest(method, params, 1, answerTo, undefined, tokenInfo);
	return sent[0];
}

const listed = async (transport: any, tokenScopes?: string[]): Promise<string[]> =>
	(await routed(transport, 'tools/list', {}, tokenScopes)).result.tools.map((tool: { name: string }) => tool.name);

const callOf = (name: string) => ({ name, arguments: {} });

/**
 * The HTTP transport filtered only the collaboration tools by the request's scopes, so a request whose token held
 * `purchasing:read` (or only `mcp.read`) listed and ran `purchasing_send_order`. It now lists and runs the tools of
 * the groups added since as the request's grant allows; every tool of today is listed and run as before.
 *
 * The transport is built without its constructor: only the request router, the server and the tool call are needed.
 */
describe('HttpTransport — the purchasing grant of a request', () => {
	const TOOLS = [{ name: 'purchasing_order_status' }, { name: 'purchasing_send_order' }, { name: 'create_task' }];
	const saved = { ...process.env };

	beforeAll(() => {
		// Declares the metadata of the purchasing tools, which says their group and whether each writes.
		registerPurchasingTools(
			new McpServer({ name: 'grant-spec', version: '0.0.0' }, { capabilities: { tools: {} } })
		);
	});

	beforeEach(() => {
		process.env['GAUZY_MCP_TOOLS_PURCHASING'] = 'true';
		delete process.env['GAUZY_MCP_TOOLS_SCOPES'];
	});

	afterEach(() => {
		process.env = { ...saved };
	});

	const build = () => transportOver({ listTools: async () => TOOLS });

	it('lists and runs the purchasing reads only for an mcp.read token, and every tool of today as before', async () => {
		const transport = build();

		const send = await routed(transport, 'tools/call', callOf('purchasing_send_order'), ['mcp.read']);

		expect(await listed(transport, ['mcp.read'])).toEqual(['purchasing_order_status', 'create_task']);
		expect(send.error.data).toContain("Tool 'purchasing_send_order' not found");
		expect(transport.callTool).not.toHaveBeenCalled();
		await routed(transport, 'tools/call', callOf('create_task'), ['mcp.read']);
		expect(transport.callTool).toHaveBeenCalledTimes(1);
	});

	it('refuses the purchasing writes to a token that names purchasing:read, though it also holds mcp.write', async () => {
		const transport = build();

		const send = await routed(transport, 'tools/call', callOf('purchasing_send_order'), [
			'mcp.write',
			'purchasing:read'
		]);

		expect(await listed(transport, ['mcp.write', 'purchasing:read'])).toEqual([
			'purchasing_order_status',
			'create_task'
		]);
		expect(send.error.data).toContain("Tool 'purchasing_send_order' not found");
		expect(transport.callTool).not.toHaveBeenCalled();
	});

	it('lists and runs a purchasing write for a token that holds purchasing:write', async () => {
		const transport = build();

		await routed(transport, 'tools/call', callOf('purchasing_send_order'), ['purchasing:write']);

		expect(await listed(transport, ['purchasing:write'])).toEqual(TOOLS.map((tool) => tool.name));
		expect(transport.callTool).toHaveBeenCalledTimes(1);
	});

	it("grants a request without a token by the deployment's scopes", async () => {
		process.env['GAUZY_MCP_TOOLS_SCOPES'] = 'purchasing:read';
		const transport = build();

		const send = await routed(transport, 'tools/call', callOf('purchasing_record_receipt'));

		expect(await listed(transport)).toEqual(['purchasing_order_status', 'create_task']);
		expect(send.error.data).toContain("Tool 'purchasing_record_receipt' not found");
	});

	it('grants a request without a token no purchasing tool under a list that names no purchasing scope', async () => {
		process.env['GAUZY_MCP_TOOLS_SCOPES'] = 'chat:read';
		const transport = build();

		const status = await routed(transport, 'tools/call', callOf('purchasing_order_status'));
		await routed(transport, 'tools/call', callOf('create_task'));

		expect(await listed(transport)).toEqual(['create_task']);
		expect(status.error.data).toContain("Tool 'purchasing_order_status' not found");
		expect(transport.callTool).toHaveBeenCalledTimes(1);
	});

	it('grants a request without a token every purchasing tool when no list is configured', async () => {
		const transport = build();

		expect(await listed(transport)).toEqual(TOOLS.map((tool) => tool.name));
	});
});

/**
 * The tax group was registered whole on the server every transport shares and never checked per request, so a request
 * whose token named only `tasks:read`, or without a token under a list naming no tax scope, still listed and ran
 * `tax_determine`. It is now checked as the purchasing group is; a token that names no group scope keeps it under
 * `mcp.read`.
 */
describe('HttpTransport — the tax grant of a request', () => {
	const TOOLS = [{ name: 'tax_determine' }, { name: 'create_task' }];
	const saved = { ...process.env };

	beforeAll(() => {
		// Declares the metadata of tax_determine, which says its group and that it only reads.
		registerTaxTools(new McpServer({ name: 'grant-spec', version: '0.0.0' }, { capabilities: { tools: {} } }));
	});

	beforeEach(() => {
		process.env['GAUZY_MCP_TOOLS_TAX'] = 'true';
		delete process.env['GAUZY_MCP_TOOLS_SCOPES'];
	});

	afterEach(() => {
		process.env = { ...saved };
	});

	const build = () => transportOver({ listTools: async () => TOOLS });
	const determine = callOf('tax_determine');

	it('lists and runs tax_determine for an mcp.read token, as before', async () => {
		const transport = build();

		await routed(transport, 'tools/call', determine, ['mcp.read']);

		expect(await listed(transport, ['mcp.read'])).toEqual(['tax_determine', 'create_task']);
		expect(transport.callTool).toHaveBeenCalledTimes(1);
	});

	it('lists and runs tax_determine for a token that holds tax:read', async () => {
		const transport = build();

		await routed(transport, 'tools/call', determine, ['tax:read']);

		expect(await listed(transport, ['tax:read'])).toEqual(['tax_determine', 'create_task']);
		expect(transport.callTool).toHaveBeenCalledTimes(1);
	});

	it('refuses tax_determine to a token whose scopes name only other groups', async () => {
		const transport = build();
		const scopes = ['mcp.read', 'tasks:read'];

		const answer = await routed(transport, 'tools/call', determine, scopes);

		expect(await listed(transport, scopes)).toEqual(['create_task']);
		expect(answer.error.data).toContain("Tool 'tax_determine' not found");
		expect(transport.callTool).not.toHaveBeenCalled();
	});

	it('refuses tax_determine to a request without a token under a list that names no tax scope', async () => {
		process.env['GAUZY_MCP_TOOLS_SCOPES'] = 'chat:read';
		const transport = build();

		const answer = await routed(transport, 'tools/call', determine);
		await routed(transport, 'tools/call', callOf('create_task'));

		expect(await listed(transport)).toEqual(['create_task']);
		expect(answer.error.data).toContain("Tool 'tax_determine' not found");
		expect(transport.callTool).toHaveBeenCalledTimes(1);
	});

	it('lists tax_determine for a request without a token, with no list or one naming tax:read', async () => {
		const transport = build();

		const unlisted = await listed(transport);
		process.env['GAUZY_MCP_TOOLS_SCOPES'] = 'tax:read';

		expect(unlisted).toEqual(['tax_determine', 'create_task']);
		expect(await listed(transport)).toEqual(['tax_determine', 'create_task']);
	});

	it('lists no tax tool while the group is switched off, whatever the token holds', async () => {
		delete process.env['GAUZY_MCP_TOOLS_TAX'];
		const transport = transportOver(createMcpServer().server);

		const names = await listed(transport, ['mcp.write', 'tax:write']);

		expect(names).toContain('create_task');
		expect(names).not.toContain('tax_determine');
	});
});

/**
 * Every caller of the shared server is answered by the same `test_mcp_capabilities`, which named the tools of a group
 * that is switched on to a caller whose token does not grant that group. It now names what the caller can call.
 */
describe('HttpTransport — the capabilities a request is told', () => {
	const PAYROLL_TOOLS = ['payroll_register_runs_list', 'payroll_register_run_get', 'payroll_register_summary'];
	const saved = { ...process.env };

	beforeEach(() => {
		process.env['GAUZY_MCP_TOOLS_PAYROLL'] = 'true';
		process.env['GAUZY_MCP_TOOLS_CHAT'] = 'true';
		delete process.env['GAUZY_MCP_TOOLS_SCOPES'];
	});

	afterEach(() => {
		process.env = { ...saved };
	});

	/** What the tool tells a caller holding these scopes, and what the transport lists for the same caller. */
	async function toldTo(tokenScopes: string[]) {
		const { server } = createMcpServer();
		const transport = transportOver(server);
		transport.callTool = ({ name }: { name: string }) => server.invokeTool(name, {});
		const answer = await routed(transport, 'tools/call', callOf('test_mcp_capabilities'), tokenScopes);
		const told = JSON.parse(answer.result.content[0].text) as {
			tools: Record<string, string[]>;
			totalTools: number;
		};
		return { ...told, listed: await listed(transport, tokenScopes) };
	}

	it('names no payroll or chat tool to a token that does not grant them, and only tools the caller is listed', async () => {
		const told = await toldTo(['mcp.read', 'timesheets:read', 'docs:read']);
		const named = Object.values(told.tools).flat();

		expect(Object.keys(told.tools).filter((name) => ['payroll', 'chat'].includes(name))).toEqual([]);
		expect(named.filter((name) => !told.listed.includes(name))).toEqual([]);
		expect(told.totalTools).toBe(named.length);
	});

	it('names the payroll tools to a token that holds payroll:read', async () => {
		const told = await toldTo(['mcp.read', 'payroll:read']);

		expect(told.tools.payroll).toEqual(PAYROLL_TOOLS);
	});
});

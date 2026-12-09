/**
 * A tool whose arguments hold a secret, such as a gift card's code and PIN, declares `privateArguments`: the server
 * and the HTTP and WebSocket transports log the names of its arguments only, and the server keeps its answer out of
 * the log too. When it fails, they log the tool and the kind of error only, since the message can repeat what the call
 * was given. Every other tool is logged as before.
 *
 * Env for mcp-server module load is set in `src/test-setup.ts`.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Logger } from '@nestjs/common';
import { z } from 'zod';
import { createMcpServer } from './mcp-server';
import { registerReadTool } from './tools/tool-conventions';
import { hasPrivateArguments } from './tools/tool-metadata';
import { HttpTransport } from './transports/http-transport';
import { WebSocketTransport } from './transports/websocket-transport';

const CODE = 'ACME-GIFT-0042';
const PIN = '4821';
const NAMES_ONLY = { keys: ['code', 'pin'] };

/** Two tools of a group of cards: the balance takes the card's code and PIN, the count takes a status only. */
function registerCardTools(server: McpServer): void {
	const metadata = { group: 'acme-cards', permissions: ['ACME_CARDS_VIEW'] };
	registerReadTool(server, {
		name: 'acme_card_balance',
		description: 'The balance of an Acme card',
		schema: { code: z.string(), pin: z.string().optional() },
		metadata: { ...metadata, privateArguments: true },
		read: async () => ({ balance: '25.000000', currency: 'EUR' })
	});
	registerReadTool(server, {
		name: 'acme_card_redeem_check',
		description: 'Whether an Acme card can be redeemed',
		schema: { code: z.string(), pin: z.string().optional() },
		metadata: { ...metadata, privateArguments: true },
		read: async ({ code, pin }) => {
			throw new Error(`Card ${code} refused PIN ${pin}`);
		}
	});
	registerReadTool(server, {
		name: 'acme_card_count',
		description: 'How many Acme cards have a status',
		schema: { status: z.string() },
		metadata,
		read: async () => ({ count: 3 })
	});
}

const newServer = () =>
	new McpServer({ name: 'private-arguments-spec', version: '0.0.0' }, { capabilities: { tools: {} } });

type ToolCall = (params: Record<string, unknown>, authKey: string | undefined, shares: boolean) => Promise<unknown>;

/** A transport built without its constructor: only its tool call and the server behind it are needed. */
function transportOf(prototype: object): { callTool: ToolCall } {
	const transport = Object.create(prototype);
	Object.assign(transport, { mcpServer: { invokeTool: jest.fn(async () => ({ content: [] })) } });
	return transport;
}

const balanceCall = { name: 'acme_card_balance', arguments: { code: CODE, pin: PIN } };
const countCall = { name: 'acme_card_count', arguments: { status: 'ACTIVE' } };
const redeemCall = { name: 'acme_card_redeem_check', arguments: { code: CODE, pin: PIN } };

describe('the log of a tool with private arguments', () => {
	let debug: jest.SpyInstance;
	let error: jest.SpyInstance;

	/** What was logged next to the first debug line that starts with this text. */
	const loggedWith = (start: string): unknown => {
		const line = debug.mock.calls.find(([message]) => String(message).startsWith(start));
		return line?.[1];
	};

	beforeAll(() => {
		registerCardTools(newServer());
	});

	beforeEach(() => {
		debug = jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
		error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
	});

	afterEach(() => {
		jest.restoreAllMocks();
	});

	it('is declared by the tool, and by no other', () => {
		expect(hasPrivateArguments('acme_card_balance')).toBe(true);
		expect(hasPrivateArguments('acme_card_count')).toBe(false);
		expect(hasPrivateArguments('create_task')).toBe(false);
		expect(hasPrivateArguments(undefined)).toBe(false);
	});

	it('holds the argument names only and no answer on the server, other tools logged as before', async () => {
		const { server } = createMcpServer();
		registerCardTools(server);

		await server.invokeTool(balanceCall.name, balanceCall.arguments);
		await server.invokeTool(countCall.name, countCall.arguments);

		expect(loggedWith('Invoking tool: acme_card_balance')).toEqual(NAMES_ONLY);
		expect(loggedWith('Tool acme_card_balance executed successfully')).toBe('(not logged: private content)');
		expect(JSON.stringify(debug.mock.calls)).not.toContain(PIN);
		expect(loggedWith('Invoking tool: acme_card_count')).toEqual({ status: 'ACTIVE' });
		expect(loggedWith('Tool acme_card_count executed successfully')).toEqual({ content: expect.any(Array) });
	});

	it.each([
		['HTTP', HttpTransport.prototype],
		['WebSocket', WebSocketTransport.prototype]
	])('holds the argument names only on the %s transport, other tools logged as before', async (_, prototype) => {
		const transport = transportOf(prototype);

		await transport.callTool(balanceCall, undefined, false);
		await transport.callTool(countCall, undefined, false);

		expect(loggedWith('Calling tool: acme_card_balance')).toEqual(NAMES_ONLY);
		expect(JSON.stringify(debug.mock.calls)).not.toContain(PIN);
		expect(JSON.stringify(debug.mock.calls)).not.toContain(CODE);
		expect(loggedWith('Calling tool: acme_card_count')).toEqual({ status: 'ACTIVE' });
	});

	it('logs only the tool and the kind of error when a tool with private arguments fails, on the server', async () => {
		const { server } = createMcpServer();
		registerCardTools(server);

		const failed = await server.invokeTool(redeemCall.name, redeemCall.arguments).catch((thrown) => thrown);

		expect(String(failed)).toContain(PIN);
		expect(error).toHaveBeenCalledWith('Error invoking tool:', {
			tool: 'acme_card_redeem_check',
			error: 'Error',
			message: '(not logged: private content)'
		});
		expect(JSON.stringify(error.mock.calls)).not.toContain(PIN);
		expect(JSON.stringify(error.mock.calls)).not.toContain(CODE);
	});

	it.each([
		['HTTP', HttpTransport.prototype],
		['WebSocket', WebSocketTransport.prototype]
	])(
		'logs only the tool and the kind of error when a tool with private arguments fails, on the %s transport',
		async (_, prototype) => {
			const transport = transportOf(prototype);
			const refusal = new Error(`Card ${CODE} refused PIN ${PIN}`);
			(
				transport as unknown as { mcpServer: { invokeTool: jest.Mock } }
			).mcpServer.invokeTool.mockRejectedValueOnce(refusal);

			await expect(transport.callTool(redeemCall, undefined, false)).rejects.toBe(refusal);

			expect(JSON.stringify(error.mock.calls)).not.toContain(PIN);
			expect(JSON.stringify(error.mock.calls)).not.toContain(CODE);
			expect(error).toHaveBeenCalledWith(
				'Error calling tool:',
				expect.objectContaining({ tool: 'acme_card_redeem_check' })
			);
		}
	);
});

import type { AddressInfo } from 'node:net';
import WebSocket from 'ws';
import { WebSocketTransport } from './websocket-transport';

/**
 * The WebSocket transport gave a tool call no cancel signal: `invokeTool` made one that nothing aborted, so a call held
 * for the sign-in in flight, or in progress, whose client cancelled it or went away still ran to its end, and a
 * `notifications/cancelled` was answered "Invalid Request". The call's signal is now the transport's: aborted when the
 * client cancels the call (`notifications/cancelled` naming its id) or the connection closes. A cancelled call gets no
 * answer, as over stdio.
 */

// What the transport writes to the log is not what these tests read
jest.mock('@nestjs/common', () => {
	class SilentLogger {
		log = () => undefined;
		warn = () => undefined;
		error = () => undefined;
		debug = () => undefined;
	}
	return { ...jest.requireActual('@nestjs/common'), Logger: SilentLogger };
});

const OPEN = 1;

/** A tool call the stand-in server holds until the test answers it */
interface IHeldCall {
	name: string;
	signal?: AbortSignal;
	answer: (result: unknown) => void;
}

/** Takes the place of the MCP server: it keeps each tool call, and the signal the transport gave it */
function standInServer() {
	const calls: IHeldCall[] = [];
	const invokeTool = jest.fn(
		(name: string, _args: Record<string, unknown>, options?: { signal?: AbortSignal }) =>
			new Promise((answer) => calls.push({ name, signal: options?.signal, answer }))
	);
	return { server: { invokeTool }, calls };
}

/** What a token check answers, and one the test answers when it chooses */
const VALID_TOKEN = { valid: true, scopes: ['mcp.read'], subject: 'person-1', clientId: 'client-1' };
function heldCheck() {
	let pass!: (validation: unknown) => void;
	const answer = new Promise((resolve) => (pass = resolve));
	return { answer, pass: () => pass(VALID_TOKEN) };
}

/** Lets everything that can run now run */
async function turns(): Promise<void> {
	for (let turn = 0; turn < 20; turn++) {
		await new Promise((resolve) => setImmediate(resolve));
	}
}

const toolCall = (id: number | string) => ({
	jsonrpc: '2.0',
	id,
	method: 'tools/call',
	params: { name: 'timer_status', arguments: {} }
});

const cancellation = (requestId: number | string) => ({
	jsonrpc: '2.0',
	method: 'notifications/cancelled',
	params: { requestId, reason: 'The person stopped waiting' }
});

describe('WebSocketTransport — a tool call its client cancels or leaves', () => {
	/** A socket whose listeners can be called, as `ws` calls them on a frame or a close, and which keeps what it sent */
	const listeningSocket = () => {
		const listeners = new Map<string, (...args: any[]) => void>();
		const sent: any[] = [];
		return {
			sent,
			readyState: OPEN,
			bufferedAmount: 0,
			close: jest.fn(),
			send: jest.fn((payload: string) => sent.push(JSON.parse(payload))),
			on: jest.fn((event: string, listener: (...args: any[]) => void) => listeners.set(event, listener)),
			emit: (event: string, ...args: any[]) => listeners.get(event)?.(...args)
		};
	};

	/**
	 * A transport built without its constructor, over the stand-in server, and a connection from this machine: with a
	 * bearer token when a token check is given (checked as the connection opens, then again with each message)
	 */
	async function connected(validateToken?: jest.Mock) {
		const { server, calls } = standInServer();
		const transport = Object.create(WebSocketTransport.prototype) as any;
		Object.assign(transport, {
			mcpServer: server,
			transportConfig: { trustedProxies: [] },
			connections: new Map(),
			authorizationConfig: { enabled: !!validateToken, requiredScopes: ['mcp.read'] },
			tokenValidator: validateToken ? { validateToken } : null
		});
		const ws = listeningSocket();
		await transport.handleConnection(ws, {
			socket: { remoteAddress: '127.0.0.1' },
			headers: { host: 'localhost:3002', ...(validateToken && { authorization: 'Bearer spec-token' }) },
			url: '/sse'
		});
		const send = async (message: unknown) => {
			ws.emit('message', Buffer.from(JSON.stringify(message)));
			await turns();
		};
		/** The answers the connection was sent to the request with this id (none for a notification) */
		const answersTo = (id: number | string | undefined) =>
			ws.sent.filter((message) => ('result' in message || 'error' in message) && message.id === id);
		return { ws, calls, send, answersTo };
	}

	it('aborts the signal of a call its client cancels, and sends that call no answer', async () => {
		const { calls, send, answersTo } = await connected();

		await send(toolCall(7));
		expect(calls.map((call) => [call.name, call.signal?.aborted])).toEqual([['timer_status', false]]);

		await send(cancellation(7));
		expect(calls[0].signal?.aborted).toBe(true);

		calls[0].answer({ content: [{ type: 'text', text: 'ran anyway' }] });
		await turns();
		expect(answersTo(7)).toEqual([]);
		// A notification is never answered
		expect(answersTo(undefined)).toEqual([]);
	});

	it('aborts the signals of the calls in progress when the connection closes', async () => {
		const { ws, calls, send } = await connected();

		await send(toolCall(1));
		await send(toolCall('two'));
		ws.emit('close', 1006, Buffer.from(''));

		expect(calls.map((call) => call.signal?.aborted)).toEqual([true, true]);
	});

	it('CONTROL: answers the call its client did not cancel', async () => {
		const { calls, send, answersTo } = await connected();

		await send(toolCall(1));
		await send(toolCall(2));
		await send(cancellation(2));
		calls[0].answer({ content: [{ type: 'text', text: 'running' }] });
		await turns();

		expect(answersTo(1)).toEqual([
			{ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: 'running' }] } }
		]);
		expect(calls[0].signal?.aborted).not.toBe(true);
	});

	it('does not run a call whose client left while its token was checked again', async () => {
		const check = heldCheck();
		const validateToken = jest
			.fn()
			.mockResolvedValueOnce(VALID_TOKEN)
			.mockImplementationOnce(() => check.answer);
		const { ws, calls, send, answersTo } = await connected(validateToken);

		await send(toolCall(3));
		ws.emit('close', 1006, Buffer.from(''));
		check.pass();
		await turns();

		expect(validateToken).toHaveBeenCalledTimes(2);
		expect(calls).toEqual([]);
		expect(answersTo(3)).toEqual([]);
	});

	it('CONTROL: runs the call once its token was checked again, when its client stayed', async () => {
		const check = heldCheck();
		const validateToken = jest
			.fn()
			.mockResolvedValueOnce(VALID_TOKEN)
			.mockImplementationOnce(() => check.answer);
		const { calls, send } = await connected(validateToken);

		await send(toolCall(3));
		check.pass();
		await turns();

		expect(calls.map((call) => [call.name, call.signal?.aborted])).toEqual([['timer_status', false]]);
	});

	it('does not abort a call of another connection that has the same id', async () => {
		const first = await connected();
		const second = await connected();

		await first.send(toolCall(5));
		await second.send(toolCall(5));
		await first.send(cancellation(5));

		expect(first.calls[0].signal?.aborted).toBe(true);
		expect(second.calls[0].signal?.aborted).not.toBe(true);
	});

	describe('started on a local port', () => {
		const savedAuthEnabled = process.env['MCP_AUTH_ENABLED'];
		let transport: WebSocketTransport;
		let calls: IHeldCall[];
		let port: number;

		beforeEach(async () => {
			// A client on this machine without a token, as the loopback desktop mode allows
			process.env['MCP_AUTH_ENABLED'] = 'false';
			const standIn = standInServer();
			calls = standIn.calls;
			transport = new WebSocketTransport({
				server: standIn.server as never,
				transportConfig: { port: 0, host: '127.0.0.1' }
			});
			await transport.start();
			port = ((transport as unknown as { wss: { address(): AddressInfo } }).wss.address() as AddressInfo).port;
		});

		afterEach(async () => {
			await transport.stop();
			if (savedAuthEnabled === undefined) {
				delete process.env['MCP_AUTH_ENABLED'];
			} else {
				process.env['MCP_AUTH_ENABLED'] = savedAuthEnabled;
			}
		});

		/** Waits until `holds` does, for two seconds at most */
		async function until(holds: () => boolean, ms = 2000): Promise<void> {
			const deadline = Date.now() + ms;
			while (!holds() && Date.now() < deadline) {
				await new Promise((resolve) => setTimeout(resolve, 5));
			}
		}

		/** A client on this machine, once the transport has welcomed it */
		async function client(): Promise<WebSocket> {
			const socket = new WebSocket(`ws://127.0.0.1:${port}`);
			await new Promise<void>((resolve, reject) => {
				socket.once('message', () => resolve());
				socket.once('error', reject);
			});
			return socket;
		}

		it('aborts the signal of a call its client cancels, then of a call in progress when the client leaves', async () => {
			const socket = await client();

			socket.send(JSON.stringify(toolCall(1)));
			await until(() => calls.length === 1);
			socket.send(JSON.stringify(cancellation(1)));
			await until(() => !!calls[0].signal?.aborted);

			socket.send(JSON.stringify(toolCall(2)));
			await until(() => calls.length === 2);
			const abortedBeforeLeaving = calls[1].signal?.aborted;
			socket.terminate();
			await until(() => !!calls[1].signal?.aborted);

			expect(calls.map((call) => call.signal?.aborted)).toEqual([true, true]);
			expect(abortedBeforeLeaving).toBe(false);
		});

		it('does not run a call whose client left while its token was checked again', async () => {
			// The token is checked as the connection opens, then again with each message: the second check waits
			const check = heldCheck();
			const validateToken = jest
				.fn()
				.mockResolvedValueOnce(VALID_TOKEN)
				.mockImplementationOnce(() => check.answer);
			(transport as unknown as { tokenValidator: unknown }).tokenValidator = { validateToken };
			const socket = new WebSocket(`ws://127.0.0.1:${port}`, { headers: { Authorization: 'Bearer spec-token' } });
			await new Promise<void>((resolve, reject) => {
				socket.once('message', () => resolve());
				socket.once('error', reject);
			});

			socket.send(JSON.stringify(toolCall(4)));
			await until(() => validateToken.mock.calls.length === 2);
			socket.terminate();
			await until(() => transport.getStats().connections === 0);
			check.pass();
			// Time enough for the tool call to start, had it been going to
			await until(() => calls.length > 0, 300);

			expect(transport.getStats().connections).toBe(0);
			expect(calls).toEqual([]);
		});
	});
});

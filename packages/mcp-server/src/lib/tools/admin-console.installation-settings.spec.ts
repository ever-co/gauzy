/**
 * `admin_installation_settings_update` changes only the installation values the console may change, never a secret:
 * its input offers no secret key, a key it does not offer never reaches the route, and its arguments are kept out of
 * the logs. It answers a preview read from the settings page and writes nothing until called with `preview: false`
 * and an idempotency key.
 *
 * Env for mcp-server module load is set in `src/test-setup.ts`.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { apiClient } from '../common/api-client';
import { registerAdminConsoleTools } from './admin-console';
import { TOOL_HINTS } from './tool-hints';
import { declaredToolMetadata, hasPrivateArguments } from './tool-metadata';

const TOOL = 'admin_installation_settings_update';
const SETTINGS_PATH = '/api/admin/installation/settings';

type CallAnswer = { isError?: boolean; content: Array<{ type: string; text: string }> };

const parsed = (answer: CallAnswer) => JSON.parse(answer.content[0].text);

/** One value of the Acme installation, as the settings route answers it. */
function settingOf(
	key: string,
	environmentVariable: string | null,
	source: string,
	value: unknown,
	writable: boolean
): Record<string, unknown> {
	return { key, environmentVariable, source, value, writable, masked: false, isSet: value !== null };
}

/** The Acme installation: analytics off by default, its address from the environment, error tracking on. */
function acmeSettings(): Record<string, unknown>[] {
	return [
		settingOf('API_BASE_URL', 'API_BASE_URL', 'ENVIRONMENT', 'https://api.acme.example', false),
		settingOf('posthogEnabled', 'POSTHOG_ENABLED', 'DEFAULT', false, true),
		settingOf('posthogHost', 'POSTHOG_HOST', 'ENVIRONMENT', 'https://analytics.acme.example', true),
		settingOf('posthogFlushInterval', 'POSTHOG_FLUSH_INTERVAL', 'GLOBAL', 10000, true),
		{ ...settingOf('posthogKey', 'POSTHOG_KEY', 'ENVIRONMENT', null, false), masked: true, isSet: true },
		settingOf('sentryEnabled', null, 'DEFAULT', true, true),
		settingOf('jitsuEnabled', null, 'DEFAULT', false, true),
		settingOf('jitsuHost', 'JITSU_SERVER_URL', 'DEFAULT', null, true)
	];
}

/** A refusal as the HTTP client throws it: the request it sent, with the caller's token, and the API's answer. */
function refusalOf(status: number, message: string): Error {
	return Object.assign(new Error(`Request failed with status code ${status}`), {
		config: { headers: { Authorization: 'Bearer marie-secret-token' } },
		response: { status, data: { message } }
	});
}

/** A write no spec expects: refused, so it never reaches the HTTP client while the spec reports the call. */
const unexpectedWrite = () => Promise.reject(new Error('An unexpected write reached the API client'));

/** What a spec opened before its setup ended: nothing, the server, or the server and its client. */
interface Opened {
	server?: McpServer;
	client?: Client;
}

/** Closes whatever a spec opened, then restores the mocks, whatever the closing does. */
async function closeOpened({ server, client }: Opened): Promise<void> {
	try {
		await Promise.allSettled([client?.close(), server?.close()]);
	} finally {
		jest.restoreAllMocks();
	}
}

async function connectedClient(server: McpServer): Promise<Client> {
	const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
	const client = new Client({ name: 'Acme assistant', version: '0.0.0' });
	await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
	return client;
}

describe('the administration console tool that changes installation settings', () => {
	let client: Client;
	let opened: Opened;
	let settings: Record<string, unknown>[];
	let get: jest.SpyInstance;
	let put: jest.SpyInstance;
	let otherWrites: jest.SpyInstance[];

	const call = async (args: Record<string, unknown>) =>
		(await client.callTool({ name: TOOL, arguments: args })) as CallAnswer;

	beforeEach(async () => {
		settings = acmeSettings();
		get = jest.spyOn(apiClient, 'get').mockImplementation(async (path: string) => {
			if (path === SETTINGS_PATH) {
				return settings as never;
			}
			throw new Error(`No answer for ${path}`);
		});
		put = jest.spyOn(apiClient, 'put').mockResolvedValue([{ key: 'posthogEnabled', value: true }] as never);
		otherWrites = [
			jest.spyOn(apiClient, 'post').mockImplementation(unexpectedWrite),
			jest.spyOn(apiClient, 'patch').mockImplementation(unexpectedWrite),
			jest.spyOn(apiClient, 'delete').mockImplementation(unexpectedWrite)
		];
		opened = {};
		const server = new McpServer(
			{ name: 'admin-console-installation-spec', version: '0.0.0' },
			{ capabilities: { tools: {} } }
		);
		opened.server = server;
		registerAdminConsoleTools(server);
		client = await connectedClient(server);
		opened.client = client;
	});

	afterEach(async () => {
		try {
			for (const write of otherWrites) {
				expect(write).not.toHaveBeenCalled();
			}
		} finally {
			await closeOpened(opened);
		}
	});

	it('offers only the values the console may change, never a secret, and keeps its arguments out of the logs', async () => {
		const tool = (await client.listTools()).tools.find((listed) => listed.name === TOOL);
		const properties = tool.inputSchema.properties as Record<string, { default?: unknown }>;
		const settingKeys = Object.keys(properties).filter(
			(name) => !['preview', 'idempotencyKey', 'previewToken'].includes(name)
		);

		expect(settingKeys.sort()).toEqual([
			'jitsuEnabled',
			'jitsuHost',
			'posthogEnabled',
			'posthogFlushInterval',
			'posthogHost',
			'sentryEnabled'
		]);
		expect(settingKeys).not.toContain('posthogKey');
		expect(settingKeys).not.toContain('jitsuWriteKey');
		expect(properties['preview'].default).toBe(true);
		expect(tool.inputSchema.required ?? []).toEqual([]);
		expect(tool.annotations).toEqual(TOOL_HINTS.destructive);
		expect(hasPrivateArguments(TOOL)).toBe(true);
		expect(declaredToolMetadata(TOOL)).toEqual({
			group: 'admin-console',
			feature: 'FEATURE_ADMIN_CONSOLE',
			permissions: ['GLOBAL_SETTING'],
			route: { method: 'PUT', path: SETTINGS_PATH },
			reads: [{ method: 'GET', path: SETTINGS_PATH }],
			writes: true,
			preview: 'domain',
			derivedEffects: false,
			legacy: false,
			privateArguments: true
		});
	});

	it('previews each change from the settings page, and writes nothing', async () => {
		const answer = await call({ posthogEnabled: true, posthogFlushInterval: 30000 });

		expect(parsed(answer)).toEqual({
			preview: true,
			effects: {
				changes: [
					{ key: 'posthogEnabled', before: false, source: 'DEFAULT', after: true },
					{ key: 'posthogFlushInterval', before: 10000, source: 'GLOBAL', after: 30000 }
				]
			},
			warnings: [],
			previewToken: expect.any(String)
		});
		expect(get).toHaveBeenCalledWith(SETTINGS_PATH);
		expect(put).not.toHaveBeenCalled();
	});

	it('warns of a value read from the environment today, an unchanged value, and an address the route refuses', async () => {
		const answer = await call({
			posthogHost: 'https://eu.analytics.acme.example',
			sentryEnabled: true,
			jitsuHost: 'https://collector:write-key@events.acme.example'
		});

		expect(parsed(answer).warnings).toEqual([
			'posthogHost is read from POSTHOG_HOST today: the setting takes its place for every tenant without a ' +
				'value of its own.',
			'sentryEnabled is already true.',
			'jitsuHost must be an http or https address without credentials, query or fragment: the route will ' +
				'refuse the change.'
		]);
		expect(put).not.toHaveBeenCalled();
	});

	it('warns that a call stating no value writes nothing', async () => {
		const answer = await call({});

		expect(parsed(answer).effects).toEqual({ changes: [] });
		expect(parsed(answer).warnings).toEqual(['The call states no setting: nothing is written.']);
	});

	it('warns when the settings page says the console may not change a value', async () => {
		settings = acmeSettings().map((setting) => ({ ...setting, writable: setting.key !== 'jitsuEnabled' }));

		const answer = await call({ jitsuEnabled: true });

		expect(parsed(answer).warnings).toEqual([
			'jitsuEnabled is not a value the console may change here: the route will refuse the change.'
		]);
	});

	it('changes the stated values on preview: false, under the values the route takes', async () => {
		const change = { posthogEnabled: true, posthogHost: 'https://eu.analytics.acme.example' };
		const { previewToken } = parsed(await call(change));

		const answer = await call({ ...change, preview: false, idempotencyKey: 'analytics-on-1', previewToken });

		expect(parsed(answer)).toEqual({
			preview: false,
			committed: true,
			result: [{ key: 'posthogEnabled', value: true }]
		});
		expect(put).toHaveBeenCalledTimes(1);
		expect(put).toHaveBeenCalledWith(SETTINGS_PATH, {
			values: { posthogEnabled: true, posthogHost: 'https://eu.analytics.acme.example' }
		});
	});

	it('never sends a secret key it is given: only the values it offers reach the route', async () => {
		await call({
			posthogEnabled: true,
			posthogKey: 'acme-analytics-live-key',
			jitsuWriteKey: 'acme-write-key',
			preview: false,
			idempotencyKey: 'analytics-on-2'
		});

		expect(put).toHaveBeenCalledTimes(1);
		const [, body] = put.mock.calls[0];
		expect(body).toEqual({ values: { posthogEnabled: true } });
		expect(JSON.stringify(put.mock.calls)).not.toContain('acme-analytics-live-key');
		expect(JSON.stringify(put.mock.calls)).not.toContain('acme-write-key');
	});

	it('refuses a commit once a value changed since the preview, and writes nothing', async () => {
		const { previewToken } = parsed(await call({ posthogEnabled: true }));
		settings = acmeSettings().map((setting) => {
			if (setting.key !== 'posthogEnabled') {
				return setting;
			}
			return { ...setting, value: true, source: 'GLOBAL' };
		});

		const answer = await call({
			posthogEnabled: true,
			preview: false,
			idempotencyKey: 'analytics-on-3',
			previewToken
		});

		expect(answer.isError).toBe(true);
		expect(answer.content[0].text).toContain('the effects changed since the preview');
		expect(put).not.toHaveBeenCalled();
	});

	it('refuses values not of their kind before any call', async () => {
		const notSwitch = await call({ posthogEnabled: 'yes' });
		const notWhole = await call({ posthogFlushInterval: 1.5 });
		const notPositive = await call({ posthogFlushInterval: 0 });
		const notAddress = await call({ posthogHost: 'analytics' });

		for (const answer of [notSwitch, notWhole, notPositive, notAddress]) {
			expect(answer.isError).toBe(true);
		}
		expect(get).not.toHaveBeenCalled();
		expect(put).not.toHaveBeenCalled();
	});

	it("answers the route's refusal with its reason only, never the request or its token", async () => {
		put.mockRejectedValueOnce(refusalOf(403, 'Only the operator of this installation may use this page.'));

		const answer = await call({ posthogEnabled: true, preview: false, idempotencyKey: 'analytics-on-4' });

		expect(answer.isError).toBe(true);
		expect(answer.content[0].text).toContain('Could not change the installation settings');
		expect(answer.content[0].text).toContain('Only the operator of this installation may use this page.');
		expect(answer.content[0].text).not.toContain('marie-secret-token');
	});
});

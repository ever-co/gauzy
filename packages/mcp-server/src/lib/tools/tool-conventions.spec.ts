/**
 * The conventions of the tools that write: a new writing tool previews unless told to commit, commits once per key and
 * never on a stale preview; a writing tool that predates them commits as today unless the tenant turned previews on.
 *
 * Env for mcp-server module load is set in `src/test-setup.ts`.
 */
import { createHash, createHmac } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { z } from 'zod';
import { apiClient } from '../common/api-client';
import { authManager } from '../common/auth-manager';
import { createMcpServer } from '../mcp-server';
import { registerTimerTools } from './timer';
import {
	acceptLegacyPreviews,
	currentAssistedMark,
	currentToolSettings,
	DEFAULT_PREVIEW_TOKEN_TTL_MS,
	previewTokenOf,
	previewTokenRefusal,
	previewTokenTtlMs,
	registerReadTool,
	registerWriteTool,
	setToolSettingsResolver,
	stableJson,
	withLegacyWriteConventions,
	WriteCommitContext
} from './tool-conventions';
import { registeredToolsOf } from './tool-groups';
import { registerNoArgsTool, registerTool, ToolResult } from './tool-helper';
import { TOOL_HINTS } from './tool-hints';
import {
	declaredToolMetadata,
	declaredToolNames,
	declareToolMetadata,
	legacyToolMetadata,
	toolMetadataOf
} from './tool-metadata';

const TENANT = '00000000-0000-4000-8000-000000000001';
const ORGANIZATION = '00000000-0000-4000-8000-000000000002';
const OTHER_TENANT = '00000000-0000-4000-8000-000000000003';
const PROJECT = '00000000-0000-4000-8000-000000000010';

/** `<expiresAt>.<HMAC-SHA256 in hex>` */
const PREVIEW_TOKEN_FORMAT = /^\d+\.[0-9a-f]{64}$/;

type CallAnswer = { isError?: boolean; content: Array<{ type: string; text: string }> };

const parsed = (answer: CallAnswer | ToolResult) => JSON.parse(answer.content[0].text);

/** A SHA-256 with no key: what anyone can compute without the server's secret. */
const plainSha = (text: string) => createHash('sha256').update(text).digest();

let toolCounter = 0;
/** A tool name of its own per test: declared metadata lives for the process. */
const uniqueName = (base: string) => `${base}_${++toolCounter}`;

interface Ledger {
	balance: number;
	commits: Array<{ amount: number; context: WriteCommitContext; mark: string | undefined }>;
}

/** What a deposit warns of: a large amount. */
function warningsOf(amount: number): string[] {
	if (amount > 100) {
		return ['A large deposit'];
	}
	return [];
}

/** A new writing tool over an in-memory account: its preview reads the balance, its commit adds to it. */
function registerDepositTool(
	server: McpServer,
	name: string,
	ledger: Ledger,
	failures = { left: 0 },
	staleTokenAdvice?: string
) {
	registerWriteTool<{ amount: number }>(server, {
		...(staleTokenAdvice === undefined ? {} : { staleTokenAdvice }),
		name,
		description: 'Adds an amount to the Acme account.',
		schema: { amount: z.number().int().positive().describe('The amount, for example 25') },
		metadata: {
			group: 'acme-accounts',
			permissions: ['ACME_ACCOUNT_EDIT'],
			route: { method: 'POST', path: '/api/acme-accounts/deposits' },
			derivedEffects: false
		},
		annotations: TOOL_HINTS.write,
		preview: async ({ amount }) => ({
			effects: { balanceBefore: ledger.balance, balanceAfter: ledger.balance + amount },
			warnings: warningsOf(amount)
		}),
		commit: async ({ amount }, context) => {
			if (failures.left > 0) {
				failures.left -= 1;
				throw new Error('The platform API did not answer');
			}
			ledger.balance += amount;
			ledger.commits.push({ amount, context, mark: currentAssistedMark() });
			return { balance: ledger.balance };
		}
	});
}

async function connectedClient(server: McpServer, clientName = 'Acme assistant'): Promise<Client> {
	const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
	const client = new Client({ name: clientName, version: '0.0.0' });
	await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
	return client;
}

const call = async (client: Client, name: string, args: Record<string, unknown>) =>
	(await client.callTool({ name, arguments: args })) as CallAnswer;

describe('a new writing tool', () => {
	let server: McpServer;
	let client: Client;
	let ledger: Ledger;
	let name: string;

	beforeEach(async () => {
		jest.spyOn(authManager, 'getDefaultParams').mockReturnValue({ tenantId: TENANT, organizationId: ORGANIZATION });
		jest.spyOn(authManager, 'getUserId').mockReturnValue('marie');
		server = new McpServer({ name: 'conventions-spec', version: '0.0.0' }, { capabilities: { tools: {} } });
		ledger = { balance: 50, commits: [] };
		name = uniqueName('create_acme_deposit');
		registerDepositTool(server, name, ledger);
		client = await connectedClient(server);
	});

	afterEach(async () => {
		await client.close();
		await server.close();
		jest.restoreAllMocks();
	});

	it('answers a preview by default and writes nothing', async () => {
		const answer = await call(client, name, { amount: 25 });

		expect(answer.isError).toBeFalsy();
		expect(parsed(answer)).toEqual({
			preview: true,
			effects: { balanceBefore: 50, balanceAfter: 75 },
			warnings: [],
			previewToken: expect.any(String)
		});
		expect(ledger.commits).toEqual([]);
	});

	it('lists preview (true by default), the idempotency key and the preview token among its inputs', async () => {
		const [tool] = (await client.listTools()).tools;
		const properties = tool.inputSchema.properties as Record<string, { default?: unknown }>;

		expect(Object.keys(properties).sort()).toEqual(['amount', 'idempotencyKey', 'preview', 'previewToken']);
		expect(properties['preview'].default).toBe(true);
		expect(tool.inputSchema.required).toEqual(['amount']);
		expect(tool.description).toContain('writes nothing unless called with preview: false');
	});

	it('commits on preview: false with an idempotency key, marked with the client', async () => {
		const answer = await call(client, name, { amount: 25, preview: false, idempotencyKey: 'deposit-1' });

		expect(parsed(answer)).toEqual({ preview: false, committed: true, result: { balance: 75 } });
		expect(ledger.commits).toEqual([
			{
				amount: 25,
				context: { assistedBy: 'Acme assistant', idempotencyKey: 'deposit-1' },
				mark: 'Acme assistant'
			}
		]);
	});

	it('refuses a commit without an idempotency key', async () => {
		const answer = await call(client, name, { amount: 25, preview: false });

		expect(answer.isError).toBe(true);
		expect(answer.content[0].text).toContain('needs an idempotencyKey');
		expect(ledger.commits).toEqual([]);
	});

	it('commits a preview whose token still matches the effects', async () => {
		const { previewToken } = parsed(await call(client, name, { amount: 25 }));

		const answer = await call(client, name, {
			amount: 25,
			preview: false,
			idempotencyKey: 'deposit-2',
			previewToken
		});

		expect(answer.isError).toBeFalsy();
		expect(ledger.balance).toBe(75);
	});

	it('refuses a commit whose token no longer matches the effects', async () => {
		const { previewToken } = parsed(await call(client, name, { amount: 25 }));
		ledger.balance = 60;

		const answer = await call(client, name, {
			amount: 25,
			preview: false,
			idempotencyKey: 'deposit-3',
			previewToken
		});

		expect(answer.isError).toBe(true);
		expect(answer.content[0].text).toContain('the effects changed since the preview');
		expect(answer.content[0].text).toContain('nothing was written. Preview again.');
		expect(ledger.commits).toEqual([]);
	});

	it("refuses a stale token with the tool's own advice when it states one", async () => {
		const advising = new McpServer({ name: 'conventions-spec', version: '0.0.0' }, { capabilities: { tools: {} } });
		const advisingName = uniqueName('create_acme_deposit');
		const advice =
			'If an earlier call with this idempotencyKey may have reached the API, repeat it without the token.';
		registerDepositTool(advising, advisingName, ledger, { left: 0 }, advice);
		const advisingClient = await connectedClient(advising);
		const { previewToken } = parsed(await call(advisingClient, advisingName, { amount: 25 }));
		ledger.balance = 60;

		const answer = await call(advisingClient, advisingName, {
			amount: 25,
			preview: false,
			idempotencyKey: 'deposit-advice-1',
			previewToken
		});
		await advisingClient.close();
		await advising.close();

		expect(answer.isError).toBe(true);
		expect(answer.content[0].text).toContain(
			`${advisingName}: the effects changed since the preview, or its previewToken was made for another caller ` +
				`or request, nothing was written. ${advice}`
		);
		expect(answer.content[0].text).not.toContain('Preview again.');
		expect(ledger.commits).toEqual([]);
	});

	it('answers a token <expiresAt>.<signature> that expires 15 minutes after the preview', async () => {
		const before = Date.now();
		const { previewToken } = parsed(await call(client, name, { amount: 25 }));
		const after = Date.now();
		const expiresAt = Number(previewToken.split('.')[0]);

		expect(previewToken).toMatch(PREVIEW_TOKEN_FORMAT);
		expect(expiresAt).toBeGreaterThanOrEqual(before + DEFAULT_PREVIEW_TOKEN_TTL_MS);
		expect(expiresAt).toBeLessThanOrEqual(after + DEFAULT_PREVIEW_TOKEN_TTL_MS);
	});

	it("refuses the token of one caller's preview for another user and for another tenant", async () => {
		const { previewToken } = parsed(await call(client, name, { amount: 25 }));
		const commit = (idempotencyKey: string) =>
			call(client, name, { amount: 25, preview: false, idempotencyKey, previewToken });

		jest.spyOn(authManager, 'getUserId').mockReturnValue('omar');
		const otherUser = await commit('deposit-8');
		jest.spyOn(authManager, 'getUserId').mockReturnValue('marie');
		jest.spyOn(authManager, 'getDefaultParams').mockReturnValue({
			tenantId: OTHER_TENANT,
			organizationId: ORGANIZATION
		});
		const otherTenant = await commit('deposit-9');

		for (const answer of [otherUser, otherTenant]) {
			expect(answer.isError).toBe(true);
			expect(answer.content[0].text).toContain('made for another caller or request');
		}
		expect(ledger.commits).toEqual([]);
	});

	it('refuses a token once it expired, though the effects are unchanged', async () => {
		const { previewToken } = parsed(await call(client, name, { amount: 25 }));
		jest.spyOn(Date, 'now').mockReturnValue(Number(previewToken.split('.')[0]));

		const answer = await call(client, name, {
			amount: 25,
			preview: false,
			idempotencyKey: 'deposit-10',
			previewToken
		});

		expect(answer.isError).toBe(true);
		expect(answer.content[0].text).toContain('the preview expired');
		expect(ledger.commits).toEqual([]);
	});

	it('refuses a token made without the server secret: a plain SHA-256 of the preview', async () => {
		const effects = { balanceBefore: 50, balanceAfter: 75 };
		const request = { amount: 25 };
		const expiresAt = Date.now() + 60_000;
		const unkeyed = stableJson({ tool: name, tenantId: TENANT, userId: 'marie', request, effects, expiresAt });
		const forged = [
			plainSha(stableJson({ tool: name, request, effects })).toString('base64url'),
			`${expiresAt}.${plainSha(unkeyed).toString('hex')}`
		];

		const answers = [];
		for (const [index, previewToken] of forged.entries()) {
			const idempotencyKey = `deposit-forged-${index}`;
			answers.push(await call(client, name, { ...request, preview: false, idempotencyKey, previewToken }));
		}

		expect(answers.map((answer) => answer.isError)).toEqual([true, true]);
		expect(answers[0].content[0].text).toContain('not one this server answered');
		expect(answers[1].content[0].text).toContain('made for another caller or request');
		expect(ledger.commits).toEqual([]);
	});

	it('signs with GAUZY_MCP_PREVIEW_SECRET when set: an HMAC-SHA256 of the caller, request and effects', async () => {
		const configured = process.env.GAUZY_MCP_PREVIEW_SECRET;
		const commit = (idempotencyKey: string, previewToken: string) =>
			call(client, name, { amount: 25, preview: false, idempotencyKey, previewToken });
		try {
			process.env.GAUZY_MCP_PREVIEW_SECRET = 'replica-secret-1';
			const { previewToken } = parsed(await call(client, name, { amount: 25 }));
			const [expiresAt, signature] = previewToken.split('.');
			const claims = stableJson({
				tool: name,
				tenantId: TENANT,
				userId: 'marie',
				request: { amount: 25 },
				effects: { balanceBefore: 50, balanceAfter: 75 },
				expiresAt: Number(expiresAt)
			});
			process.env.GAUZY_MCP_PREVIEW_SECRET = 'replica-secret-2';
			const otherSecret = await commit('deposit-11', previewToken);
			process.env.GAUZY_MCP_PREVIEW_SECRET = 'replica-secret-1';
			const sameSecret = await commit('deposit-12', previewToken);

			expect(signature).toBe(createHmac('sha256', 'replica-secret-1').update(claims).digest('hex'));
			expect(otherSecret.isError).toBe(true);
			expect(sameSecret.isError).toBeFalsy();
			expect(ledger.commits).toHaveLength(1);
		} finally {
			if (configured === undefined) {
				delete process.env.GAUZY_MCP_PREVIEW_SECRET;
			} else {
				process.env.GAUZY_MCP_PREVIEW_SECRET = configured;
			}
		}
	});

	it('answers the first result for a repeated key and commits once', async () => {
		const args = { amount: 25, preview: false, idempotencyKey: 'deposit-4' };

		const first = await call(client, name, args);
		const repeated = await call(client, name, args);
		const concurrent = await Promise.all([call(client, name, args), call(client, name, args)]);

		expect(parsed(repeated)).toEqual(parsed(first));
		expect(concurrent.map(parsed)).toEqual([parsed(first), parsed(first)]);
		expect(ledger.commits).toHaveLength(1);
		expect(ledger.balance).toBe(75);
	});

	it('refuses a repeated key that names another request', async () => {
		await call(client, name, { amount: 25, preview: false, idempotencyKey: 'deposit-5' });

		const answer = await call(client, name, { amount: 30, preview: false, idempotencyKey: 'deposit-5' });

		expect(answer.isError).toBe(true);
		expect(answer.content[0].text).toContain('was used for another request');
		expect(ledger.balance).toBe(75);
	});

	it("keeps a key to its caller: another user's same key is another commit", async () => {
		const args = { amount: 25, preview: false, idempotencyKey: 'deposit-6' };
		await call(client, name, args);
		jest.spyOn(authManager, 'getUserId').mockReturnValue('omar');

		await call(client, name, args);

		expect(ledger.commits).toHaveLength(2);
	});

	it('lets the same key try again after a failed commit', async () => {
		const failing = new McpServer({ name: 'conventions-spec', version: '0.0.0' }, { capabilities: { tools: {} } });
		const failingName = uniqueName('create_acme_deposit');
		registerDepositTool(failing, failingName, ledger, { left: 1 });
		const failingClient = await connectedClient(failing);
		const args = { amount: 25, preview: false, idempotencyKey: 'deposit-7' };

		const failed = await call(failingClient, failingName, args);
		const retried = await call(failingClient, failingName, args);
		await failingClient.close();
		await failing.close();

		expect(failed.isError).toBe(true);
		expect(parsed(retried)).toEqual({ preview: false, committed: true, result: { balance: 75 } });
	});

	it('declares its metadata: a domain preview, its route and permissions', () => {
		expect(declaredToolMetadata(name)).toEqual({
			group: 'acme-accounts',
			writes: true,
			permissions: ['ACME_ACCOUNT_EDIT'],
			route: { method: 'POST', path: '/api/acme-accounts/deposits' },
			preview: 'domain',
			derivedEffects: false,
			legacy: false
		});
	});
});

describe('the registration of a new tool', () => {
	const server = () => new McpServer({ name: 'conventions-spec', version: '0.0.0' }, { capabilities: { tools: {} } });
	const metadata = { group: 'acme-accounts', permissions: ['ACME_ACCOUNT_VIEW'], derivedEffects: false };

	it('refuses inputs named like the conventions, and hints that say a writing tool only reads', () => {
		const definition = {
			name: uniqueName('update_acme_account'),
			description: 'Updates an Acme account.',
			metadata,
			preview: async () => ({ effects: {} }),
			commit: async () => ({})
		};

		expect(() =>
			registerWriteTool(server(), {
				...definition,
				schema: { preview: z.boolean() },
				annotations: TOOL_HINTS.write
			})
		).toThrow('preview belong to the write conventions');
		expect(() =>
			registerWriteTool(server(), { ...definition, schema: {}, annotations: TOOL_HINTS.readOnly })
		).toThrow('its hints cannot say it only reads');
	});

	it('refuses a name that is not lower snake case, and a name another group declared', () => {
		const declared = { ...metadata, writes: false, preview: 'none' as const, legacy: false };
		const name = uniqueName('list_acme_accounts');
		declareToolMetadata(name, declared);

		expect(() => declareToolMetadata('listAcmeAccounts', declared)).toThrow('lower snake case');
		expect(() => declareToolMetadata(name, { ...declared, group: 'acme-ledgers' })).toThrow(
			"declared by the group 'acme-accounts' already"
		);
		expect(() => declareToolMetadata(name, declared)).not.toThrow();
	});

	it('registers a new read tool with its metadata and read-only hints', async () => {
		const reads = server();
		const name = uniqueName('get_acme_account');
		registerReadTool<{ id: string }>(reads, {
			name,
			description: 'Gets an Acme account.',
			schema: { id: z.string().describe('The account, for example acme-1') },
			metadata: { ...metadata, route: { method: 'GET', path: '/api/acme-accounts/:id' } },
			read: async ({ id }) => ({ id, balance: 50 })
		});
		const client = await connectedClient(reads);

		const answer = await call(client, name, { id: 'acme-1' });
		const [tool] = (await client.listTools()).tools;
		await client.close();
		await reads.close();

		expect(parsed(answer)).toEqual({ id: 'acme-1', balance: 50 });
		expect(tool.annotations).toEqual(TOOL_HINTS.readOnly);
		expect(declaredToolMetadata(name)).toEqual(
			expect.objectContaining({ writes: false, preview: 'none', legacy: false })
		);
	});
});

type TimerCallback = (args: Record<string, unknown>) => Promise<ToolResult>;

/** The callback `start_timer` is registered with today. */
function startTimerCallback(): TimerCallback {
	const callbacks = new Map<string, TimerCallback>();
	const collecting = {
		registerTool: (name: string, _config: unknown, callback: TimerCallback) => callbacks.set(name, callback)
	};
	registerTimerTools(collecting as never);
	return callbacks.get('start_timer') as TimerCallback;
}

describe('an existing writing tool under the conventions', () => {
	const server = {} as McpServer;
	const metadata = legacyToolMetadata('start_timer', TOOL_HINTS.destructive, 'timer');
	const startBody = {
		tenantId: TENANT,
		organizationId: ORGANIZATION,
		projectId: PROJECT,
		logType: 'TRACKED',
		source: 'BROWSER'
	};
	let post: jest.SpyInstance;

	beforeEach(() => {
		jest.spyOn(authManager, 'getDefaultParams').mockReturnValue({ tenantId: TENANT, organizationId: ORGANIZATION });
		post = jest.spyOn(apiClient, 'post').mockResolvedValue({ id: 'time-log-1', isRunning: true } as never);
	});

	afterEach(() => {
		setToolSettingsResolver();
		jest.restoreAllMocks();
	});

	const startTimer = () => withLegacyWriteConventions(server, 'start_timer', metadata, startTimerCallback());

	it('commits as today when called without preview, with the setting off and with the feature off', async () => {
		const today = await startTimerCallback()({ projectId: PROJECT });
		const settings = [
			{ aiAgentsFeature: false, previewByDefault: false },
			{ aiAgentsFeature: false, previewByDefault: true },
			{ aiAgentsFeature: true, previewByDefault: false }
		];

		for (const setting of settings) {
			setToolSettingsResolver(() => setting);
			post.mockClear();

			const answer = await startTimer()({ projectId: PROJECT });

			expect(answer).toEqual(today);
			expect(post).toHaveBeenCalledTimes(1);
			expect(post).toHaveBeenCalledWith('/api/timesheet/timer/start', startBody);
		}
	});

	it('previews instead of writing once the tenant has the feature on and previews by default', async () => {
		setToolSettingsResolver(() => ({ aiAgentsFeature: true, previewByDefault: true }));

		const answer = parsed(await startTimer()({ projectId: PROJECT }));

		expect(post).not.toHaveBeenCalled();
		expect(answer).toEqual({
			preview: true,
			generic: true,
			route: null,
			request: { projectId: PROJECT },
			warnings: [expect.stringContaining('generic preview'), expect.stringContaining('derives further records')],
			previewToken: expect.stringMatching(PREVIEW_TOKEN_FORMAT)
		});
	});

	it('signs its generic preview with the server secret, so the request alone does not give the token', async () => {
		const request = { projectId: PROJECT };
		const { previewToken } = parsed(await startTimer()({ ...request, preview: true }));
		const expiresAt = Number(previewToken.split('.')[0]);
		const unkeyedSignature = plainSha(stableJson({ tool: 'start_timer', request, effects: request }));
		const unkeyed = `${expiresAt}.${unkeyedSignature.toString('hex')}`;

		expect(previewToken).toBe(previewTokenOf('start_timer', request, request, expiresAt));
		expect(previewTokenRefusal(previewToken, 'start_timer', request, request)).toBeUndefined();
		expect(previewTokenRefusal(unkeyed, 'start_timer', request, request)).toBe('mismatch');
	});

	it('hides what is named as a secret at any depth, and nothing that only resembles one', async () => {
		const secrets = ['Authorization', 'auth', 'accessToken', 'client_secret', 'apiKey', 'private_key', 'hash'];
		const kept = { author: 'Marie', authorId: 'marie', hashtag: 'invoices', key: 'ACME-1', description: 'Call' };
		const values = Object.fromEntries(secrets.map((name) => [name, 'swordfish']));

		const { request } = parsed(await startTimer()({ data: [{ ...kept, headers: values }], preview: true }));

		const hidden = Object.fromEntries(secrets.map((name) => [name, '[REDACTED]']));
		expect(request).toEqual({ data: [{ ...kept, headers: hidden }] });
	});

	it('previews when the caller asks, and commits when the caller says preview: false', async () => {
		const asked = parsed(await startTimer()({ projectId: PROJECT, preview: true }));
		setToolSettingsResolver(() => ({ aiAgentsFeature: true, previewByDefault: true }));
		await startTimer()({ projectId: PROJECT, preview: false });

		expect(asked.preview).toBe(true);
		expect(post).toHaveBeenCalledTimes(1);
		expect(post).toHaveBeenCalledWith('/api/timesheet/timer/start', startBody);
	});

	it('marks the write as assisted only for a tenant with the feature on', async () => {
		const marks: Array<string | undefined> = [];
		const recording = async () => {
			marks.push(currentAssistedMark());
			return { content: [{ type: 'text' as const, text: '{}' }] };
		};
		const tool = withLegacyWriteConventions(server, 'start_timer', metadata, recording);

		await tool({});
		setToolSettingsResolver(() => ({ aiAgentsFeature: true, previewByDefault: false }));
		await tool({});

		expect(marks).toEqual([undefined, 'MCP client']);
	});

	it("keeps today's behavior when the tenant's settings cannot be read", async () => {
		setToolSettingsResolver(() => {
			throw new Error('settings route answered 500');
		});

		await startTimer()({ projectId: PROJECT });

		expect(await currentToolSettings()).toEqual({ aiAgentsFeature: false, previewByDefault: false });
		expect(post).toHaveBeenCalledWith('/api/timesheet/timer/start', startBody);
	});
});

describe('the tools of a group that predate the conventions', () => {
	const GROUP = 'acme-notes';
	const written = async () => ({ content: [{ type: 'text' as const, text: 'written' }] });
	let server: McpServer;
	let client: Client | undefined;

	beforeEach(() => {
		jest.spyOn(authManager, 'getDefaultParams').mockReturnValue({ tenantId: TENANT, organizationId: ORGANIZATION });
		server = new McpServer({ name: 'conventions-spec', version: '0.0.0' }, { capabilities: { tools: {} } });
	});

	afterEach(async () => {
		await client?.close();
		client = undefined;
		await server.close();
		setToolSettingsResolver();
		jest.restoreAllMocks();
	});

	const acceptAll = () => acceptLegacyPreviews(server, GROUP, Object.keys(registeredToolsOf(server)));
	const inputsOf = async (name: string) => {
		const { tools } = await client.listTools();
		return Object.keys(tools.find((tool) => tool.name === name).inputSchema.properties ?? {});
	};

	it('accept preview when they write, with what the client says of the call handed on to a commit', async () => {
		const callback = jest.fn(written);
		registerTool(server, 'create_acme_note', 'Creates a note', { text: z.string() }, callback, TOOL_HINTS.write);
		acceptAll();
		client = await connectedClient(server);

		const previewed = parsed(await call(client, 'create_acme_note', { text: 'Call Marie', preview: true }));
		const callsPreviewing = callback.mock.calls.length;
		await call(client, 'create_acme_note', { text: 'Call Marie' });

		expect(await inputsOf('create_acme_note')).toEqual(['text', 'preview']);
		expect(previewed).toEqual(expect.objectContaining({ generic: true, request: { text: 'Call Marie' } }));
		expect(callsPreviewing).toBe(0);
		expect(callback.mock.calls).toEqual([
			[{ text: 'Call Marie' }, expect.objectContaining({ signal: expect.any(AbortSignal) })]
		]);
	});

	it('accept it when they have no inputs, or a schema the SDK built', async () => {
		const withoutInputs = jest.fn(written);
		const withSdkSchema = jest.fn(written);
		registerNoArgsTool(server, 'sweep_acme_notes', 'Sweeps', withoutInputs, TOOL_HINTS.idempotentDestructive);
		server.tool('pin_acme_note', 'Pins a note', { id: z.string() }, TOOL_HINTS.write, withSdkSchema);
		acceptAll();
		client = await connectedClient(server);

		const swept = parsed(await call(client, 'sweep_acme_notes', { preview: true }));
		const pinned = parsed(await call(client, 'pin_acme_note', { id: 'note-1', preview: true }));
		await call(client, 'sweep_acme_notes', {});
		await call(client, 'pin_acme_note', { id: 'note-1' });

		expect(swept.request).toEqual({});
		expect(pinned.request).toEqual({ id: 'note-1' });
		expect(await inputsOf('pin_acme_note')).toEqual(['id', 'preview']);
		// The SDK hands a tool without inputs what it knows of the call as its only argument
		expect(withoutInputs.mock.calls).toEqual([[expect.objectContaining({ signal: expect.any(AbortSignal) })]]);
		expect(withSdkSchema.mock.calls).toEqual([[{ id: 'note-1' }, expect.anything()]]);
	});

	it('leave a tool that reads and a tool that declared its metadata as they are registered', async () => {
		const ledger: Ledger = { balance: 50, commits: [] };
		const deposit = uniqueName('create_acme_deposit');
		registerTool(server, 'list_acme_notes', 'Lists notes', { page: z.number() }, written, TOOL_HINTS.readOnly);
		registerDepositTool(server, deposit, ledger);
		acceptAll();
		client = await connectedClient(server);

		const answer = parsed(await call(client, deposit, { amount: 25 }));

		expect(await inputsOf('list_acme_notes')).toEqual(['page']);
		expect(answer.effects).toEqual({ balanceBefore: 50, balanceAfter: 75 });
		expect(answer).not.toHaveProperty('generic');
	});

	it('are refused with an input of their own under a name of the conventions, which would never be sent', () => {
		const schema = { text: z.string(), idempotencyKey: z.string() };
		registerTool(server, 'create_acme_note', 'Creates a note', schema, written, TOOL_HINTS.write);

		expect(acceptAll).toThrow("MCP tool 'create_acme_note': idempotencyKey belong to the write conventions");
	});
});

describe('the lifetime of a preview token', () => {
	it('is 15 minutes, or GAUZY_MCP_PREVIEW_TOKEN_TTL_SECONDS when that is a positive whole number', () => {
		expect(DEFAULT_PREVIEW_TOKEN_TTL_MS).toBe(15 * 60 * 1000);
		expect(previewTokenTtlMs('60')).toBe(60_000);
		for (const unusable of ['', '0', '-5', '1.5', 'ten']) {
			expect(previewTokenTtlMs(unusable)).toBe(DEFAULT_PREVIEW_TOKEN_TTL_MS);
		}
	});
});

describe('the metadata of the existing tools', () => {
	it('is derived from their hints: a write previews generically, a route that derives records says so', () => {
		expect(legacyToolMetadata('get_tasks', TOOL_HINTS.readOnly, 'tasks')).toEqual({
			group: 'tasks',
			writes: false,
			permissions: [],
			preview: 'none',
			derivedEffects: false,
			legacy: true
		});
		expect(legacyToolMetadata('send_invoice_email', TOOL_HINTS.openWorldDestructive, 'invoices')).toEqual(
			expect.objectContaining({ writes: true, preview: 'generic', derivedEffects: true })
		);
		expect(legacyToolMetadata('create_task', undefined, 'tasks').writes).toBe(true);
		expect(toolMetadataOf('get_tasks', TOOL_HINTS.readOnly, 'tasks').legacy).toBe(true);
	});

	it('is declared by none of the tools the server registers today', () => {
		const before = declaredToolNames();

		createMcpServer();

		expect(declaredToolNames()).toEqual(before);
	});
});

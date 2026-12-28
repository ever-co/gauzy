/**
 * Every writing tool that predates the write conventions accepts `preview`: with it a call answers the request and
 * reaches no route, without it the call sends what it always sent and answers what it always answered. Every group is
 * switched on, so the tools that keep their inputs (those that read, the groups added since, collaboration) are walked
 * too.
 *
 * Env for mcp-server module load is set in `src/test-setup.ts`.
 */
import { isDeepStrictEqual } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Tool, ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { apiClient } from '../common/api-client';
import { authManager } from '../common/auth-manager';
import { createMcpServer, ExtendedMcpServer } from '../mcp-server';
import { sessionManager } from '../session/session-manager';
import { COLLABORATION_GROUP_SWITCHES } from './collaboration/scopes';
import { registerAllMcpTools } from './register-all-tools';
import { previewTokenRefusal, setToolSettingsResolver } from './tool-conventions';
import { OPT_IN_TOOL_GROUPS, registeredToolsOf, toolGroupOf, toolGroupSwitch } from './tool-groups';
import { ToolArgs, ToolResult } from './tool-helper';
import { LEGACY_DERIVED_EFFECT_TOOLS, toolMetadataOf } from './tool-metadata';

const TENANT = '00000000-0000-4000-8000-000000000001';
const ORGANIZATION = '00000000-0000-4000-8000-000000000002';
const RECORD = '00000000-0000-4000-8000-000000000003';
const NOW = new Date('2026-03-02T09:00:00.000Z');

/** The clock stands still, so two calls stamp the same time; every timer runs as usual. */
const EVERY_TIMER = [
	'hrtime',
	'nextTick',
	'performance',
	'queueMicrotask',
	'setImmediate',
	'clearImmediate',
	'setInterval',
	'clearInterval',
	'setTimeout',
	'clearTimeout'
] as const;

/** A tool as its own file registers it, before the conventions touch it. */
interface OwnTool {
	description: string;
	inputSchema?: z.core.$ZodObject;
	annotations?: ToolAnnotations;
	callback: (args: ToolArgs) => Promise<ToolResult>;
}

/** What each file registers: the server keeps nothing the conventions could wrap. */
function ownTools(): Map<string, OwnTool> {
	const tools = new Map<string, OwnTool>();
	const collecting = {
		registerTool: (name: string, config: Omit<OwnTool, 'callback'>, callback: OwnTool['callback']) =>
			tools.set(name, { ...config, callback }),
		tool: (
			name: string,
			description: string,
			shape: z.core.$ZodShape,
			annotations: ToolAnnotations,
			callback: OwnTool['callback']
		) => tools.set(name, { description, inputSchema: z.object(shape), annotations, callback })
	};
	registerAllMcpTools(collecting as unknown as McpServer);
	return tools;
}

interface JsonSchema {
	type?: string | string[];
	format?: string;
	enum?: unknown[];
	const?: unknown;
	minimum?: number;
	minLength?: number;
	items?: JsonSchema;
	properties?: Record<string, JsonSchema>;
	required?: string[];
	anyOf?: JsonSchema[];
	oneOf?: JsonSchema[];
}

const SAMPLE_DATE = '2026-01-01T00:00:00.000Z';
const SAMPLE_STRINGS: Record<string, string> = {
	uuid: RECORD,
	'date-time': SAMPLE_DATE,
	date: '2026-01-01',
	email: 'someone@example.com',
	uri: 'https://example.com'
};

/** The value of an input its schema does not describe closely enough: the caller's own scope, a date typed as text. */
function namedSampleOf(name: string): string | undefined {
	if (name === 'organizationId') {
		return ORGANIZATION;
	}
	if (name === 'tenantId') {
		return TENANT;
	}
	return /Date$/.test(name) ? SAMPLE_DATE : undefined;
}

/** A value a schema accepts, with every property it names filled in or only the ones it requires. */
function sampleOf(schema: JsonSchema, requiredOnly: boolean): unknown {
	if (schema.const !== undefined) {
		return schema.const;
	}
	if (schema.enum?.length) {
		return schema.enum[schema.enum.length - 1];
	}
	const branch = schema.anyOf?.[0] ?? schema.oneOf?.[0];
	if (branch) {
		return sampleOf(branch, requiredOnly);
	}
	const type = Array.isArray(schema.type) ? schema.type[0] : schema.type;
	switch (type) {
		case 'string':
			return SAMPLE_STRINGS[schema.format ?? ''] ?? 'sample'.padEnd(schema.minLength ?? 0, 'x');
		case 'number':
		case 'integer':
			return Math.max(1, schema.minimum ?? 1);
		case 'boolean':
			return true;
		case 'array':
			return [sampleOf(schema.items ?? {}, requiredOnly)];
		case 'object':
			return sampleArgumentsOf(schema, requiredOnly);
		default:
			return 'sample';
	}
}

function sampleArgumentsOf(schema: JsonSchema, requiredOnly = false): ToolArgs {
	const wanted = ([name]: [string, JsonSchema]) => !requiredOnly || (schema.required ?? []).includes(name);
	const inputs = Object.entries(schema.properties ?? {}).filter(wanted);
	return Object.fromEntries(
		inputs.map(([name, value]) => {
			const isText = value.type === 'string';
			return [name, (isText && namedSampleOf(name)) || sampleOf(value, requiredOnly)];
		})
	);
}

const jsonSchemaOf = (schema: z.core.$ZodObject | undefined) =>
	z.toJSONSchema(schema ?? z.object({}), { io: 'input' }) as JsonSchema;

/** What a read answers: a record that holds what the tools reading before they write look for. */
const recordOnServer = () => ({
	id: RECORD,
	name: 'Acme',
	tenantId: TENANT,
	organizationId: ORGANIZATION,
	employee: { id: RECORD },
	items: [{ id: RECORD, organizationId: ORGANIZATION }],
	members: [{ id: RECORD }],
	employees: [{ id: RECORD }],
	skills: [{ id: RECORD }],
	stages: [{ id: RECORD, name: 'New', index: 0 }],
	total: 1
});

const API_WRITES = ['post', 'put', 'patch', 'delete', 'login', 'logout'] as const;

const asJson = (value: unknown) => JSON.parse(JSON.stringify(value ?? null));

/** Equal as JSON, members in any order. */
const isSame = (left: unknown, right: unknown) => isDeepStrictEqual(asJson(left), asJson(right));

/** The calls that leave the process or change a session, in the order they were made. */
let effects: Array<{ call: string; args: unknown[] }> = [];

function recordEffects(): void {
	const recording =
		(call: string, answer: () => unknown) =>
		(...args: unknown[]) => {
			// A copy: a tool may change what it passed once the call is made
			effects.push({ call, args: asJson(args) });
			return answer() as never;
		};
	jest.spyOn(apiClient, 'get').mockImplementation(recording('get', async () => recordOnServer()));
	for (const method of API_WRITES) {
		const answer = async () => ({ ...recordOnServer(), success: true });
		jest.spyOn(apiClient, method).mockImplementation(recording(method, answer));
	}
	jest.spyOn(authManager, 'refreshToken').mockImplementation(recording('refreshToken', async () => true));
	jest.spyOn(sessionManager, 'invalidateUserSessions').mockImplementation(
		recording('invalidateUserSessions', () => 1)
	);
	jest.spyOn(sessionManager, 'createSessionFromAuth').mockImplementation(
		recording('createSessionFromAuth', async () => ({ id: 'session-1', expiresAt: NOW }))
	);
	jest.spyOn(sessionManager, 'cleanup').mockImplementation(
		recording('cleanup', () => ({ sessionsRemoved: 1, connectionsRemoved: 0 }))
	);
}

/** What a call answered or refused, and what it did on the way. */
async function outcomeOf(call: () => Promise<unknown>) {
	effects = [];
	const answer = await call().catch((error: Error) => ({ refused: error.message }));
	return { answer, effects };
}

const writesOf = (outcome: { effects: typeof effects }) => outcome.effects.filter(({ call }) => call !== 'get');

describe('the preview of every writing tool that predates the write conventions', () => {
	const saved = { ...process.env };
	let own: Map<string, OwnTool>;
	let server: ExtendedMcpServer;
	let client: Client;
	let listed: Map<string, Tool>;
	/** The names of the writing tools that predate the conventions. */
	let legacyWrites: string[];
	/** Every other tool: those that read, the groups added since, the collaboration groups. */
	let others: string[];

	beforeAll(async () => {
		const optIn = OPT_IN_TOOL_GROUPS.map((group) => toolGroupSwitch(group.key));
		for (const name of [...optIn, ...Object.values(COLLABORATION_GROUP_SWITCHES)]) {
			process.env[name] = 'true';
		}
		delete process.env['GAUZY_MCP_TOOLS_SCOPES'];
		own = ownTools();
		server = createMcpServer().server;
		const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
		client = new Client({ name: 'legacy-write-preview-spec', version: '0.0.0' });
		await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
		listed = new Map((await client.listTools()).tools.map((tool) => [tool.name, tool]));

		const isLegacyWrite = (name: string) => {
			const group = toolGroupOf(name);
			const { writes, legacy } = toolMetadataOf(name, registeredToolsOf(server)[name].annotations, group ?? '');
			return group !== undefined && writes && legacy;
		};
		legacyWrites = [...listed.keys()].filter(isLegacyWrite);
		others = [...listed.keys()].filter((name) => !isLegacyWrite(name));
	});

	beforeEach(() => {
		jest.useFakeTimers({ now: NOW, doNotFake: [...EVERY_TIMER] });
		jest.spyOn(authManager, 'getDefaultParams').mockReturnValue({ tenantId: TENANT, organizationId: ORGANIZATION });
		jest.spyOn(authManager, 'getUserId').mockReturnValue('marie');
		recordEffects();
	});

	afterEach(() => {
		setToolSettingsResolver();
		jest.restoreAllMocks();
		jest.useRealTimers();
	});

	afterAll(async () => {
		await client.close();
		await server.close();
		process.env = { ...saved };
	});

	const samplesOf = (name: string) => sampleArgumentsOf(jsonSchemaOf(own.get(name).inputSchema));
	/** Some tools refuse one of their optional inputs, so the ones required alone are sent too. */
	const argumentSetsOf = (name: string) => {
		const required = sampleArgumentsOf(jsonSchemaOf(own.get(name).inputSchema), true);
		return [samplesOf(name), required];
	};
	/** Calls a tool over the SDK transport, and answers the text it gives. */
	const answerTo = async (name: string, args: ToolArgs) => {
		const answer = (await client.callTool({ name, arguments: args })) as ToolResult & { isError?: boolean };
		return answer.isError ? { refused: answer.content[0].text } : JSON.parse(answer.content[0].text);
	};

	it('is offered as an optional input, the rest of the tool as its file registers it', () => {
		expect(legacyWrites.length).toBeGreaterThanOrEqual(150);
		const changed = legacyWrites.filter((name) => {
			const tool = listed.get(name);
			const registered = own.get(name);
			const { preview, ...inputs } = (tool.inputSchema.properties ?? {}) as Record<string, JsonSchema>;
			const ownSchema = jsonSchemaOf(registered.inputSchema);
			const offered = preview?.type === 'boolean' && !(tool.inputSchema.required ?? []).includes('preview');
			const kept =
				isSame(inputs, ownSchema.properties ?? {}) &&
				isSame(tool.inputSchema.required ?? [], ownSchema.required ?? []) &&
				isSame(tool.annotations, registered.annotations) &&
				tool.description === registered.description;
			return !offered || !kept;
		});

		expect(changed).toEqual([]);
	});

	it('is not added to a tool that reads, that previews on its own or that belongs to collaboration', () => {
		const inputsOf = (schema: unknown) => (schema as JsonSchema).properties ?? {};
		const changed = others.filter(
			(name) => !isSame(inputsOf(listed.get(name).inputSchema), inputsOf(jsonSchemaOf(own.get(name).inputSchema)))
		);

		expect(others.length).toBeGreaterThan(200);
		expect(changed).toEqual([]);
	});

	it('answers the request with a token and warnings, and reaches no route', async () => {
		const unlike: unknown[] = [];
		for (const name of legacyWrites) {
			const args = samplesOf(name);
			const { answer, effects: made } = await outcomeOf(() => answerTo(name, { ...args, preview: true }));
			const { previewToken, request, warnings, ...rest } = answer as Record<string, unknown>;
			const expectedWarnings = LEGACY_DERIVED_EFFECT_TOOLS.has(name) ? 2 : 1;
			const parsedArgs = z.parse(own.get(name).inputSchema ?? z.object({}), args) as ToolArgs;
			const asExpected =
				made.length === 0 &&
				isSame(rest, { preview: true, generic: true, route: null }) &&
				(warnings as string[])?.length === expectedWarnings &&
				isSame(Object.keys(request ?? {}), Object.keys(parsedArgs)) &&
				previewTokenRefusal(String(previewToken), name, parsedArgs, parsedArgs) === undefined;
			if (!asExpected) {
				unlike.push({ name, answer, made });
			}
		}

		expect(unlike).toEqual([]);
	});

	it('warns of what the route does besides the request, for each tool known to do more', async () => {
		const warned: string[] = [];
		for (const name of legacyWrites) {
			const { warnings } = await answerTo(name, { ...samplesOf(name), preview: true });
			if (warnings.some((warning: string) => warning.includes('derives further records'))) {
				warned.push(name);
			}
		}

		// Every name of the set is a tool of today: one that is not would warn nobody
		expect(warned.sort()).toEqual([...LEGACY_DERIVED_EFFECT_TOOLS].sort());
		expect(warned).toEqual(
			expect.arrayContaining([
				'approve_time_off_request',
				'bulk_create_employees',
				'create_candidate',
				'create_employee',
				'create_project',
				'create_time_off_request',
				'request_equipment_sharing',
				'send_invoice_email',
				'start_timer'
			])
		);
	});

	it('hides the password a sign-in is called with', async () => {
		const args = { email: 'marie@example.com', password: 'correct horse battery staple' };

		const answer = await answerTo('login', { ...args, preview: true });

		expect(answer.request).toEqual({ email: args.email, password: '[REDACTED]' });
		expect(JSON.stringify(answer)).not.toContain(args.password);
		expect(previewTokenRefusal(answer.previewToken, 'login', args, args)).toBeUndefined();
	});

	it('hides the secrets inside the records a call carries, and still sends them on a write', async () => {
		const password = 'correct horse battery staple';
		const person = { userId: RECORD, password, user: { firstName: 'Marie', hash: password } };
		const shown = { userId: RECORD, password: '[REDACTED]', user: { firstName: 'Marie', hash: '[REDACTED]' } };
		const calls: Array<[string, ToolArgs, ToolArgs]> = [
			['create_employee', { employee_data: person }, { employee_data: shown }],
			['bulk_create_employees', { employees: [person, person] }, { employees: [shown, shown] }],
			['create_candidate', { candidate_data: person }, { candidate_data: shown }]
		];

		for (const [name, args, request] of calls) {
			const answer = await answerTo(name, { ...args, preview: true });
			const written = await outcomeOf(() => answerTo(name, args));

			expect(answer.request).toEqual(request);
			expect(JSON.stringify(answer)).not.toContain(password);
			expect(previewTokenRefusal(answer.previewToken, name, args, args)).toBeUndefined();
			expect(JSON.stringify(writesOf(written))).toContain(password);
		}
	});

	it('changes nothing of a call without it, or with preview: false', async () => {
		const unlike: unknown[] = [];
		/** Why a tool wrote with neither of its argument sets. */
		const refusals = new Map<string, string>();
		for (const name of legacyWrites) {
			const { callback, inputSchema } = own.get(name);
			const outcomes = [];
			for (const args of argumentSetsOf(name)) {
				const parsed = z.parse(inputSchema ?? z.object({}), args) as ToolArgs;
				const today = await outcomeOf(async () => callback(parsed));
				const without = await outcomeOf(() => server.invokeTool(name, args));
				const declined = await outcomeOf(() => server.invokeTool(name, { ...args, preview: false }));
				outcomes.push(today);
				if (!isSame(without, today) || !isSame(declined, today)) {
					unlike.push({ name, args, today, without, declined });
				}
			}
			if (outcomes.every((outcome) => writesOf(outcome).length === 0)) {
				refusals.set(name, JSON.stringify(outcomes[1].answer));
			}
		}

		expect(unlike).toEqual([]);
		// The comparison means something only where the call goes through: every tool writes here, but for the ones that
		// always refuse because the platform has no route for them
		expect([...refusals].filter(([, reason]) => !/no route|no cancelled status/.test(reason))).toEqual([]);
		expect(legacyWrites.length - refusals.size).toBeGreaterThanOrEqual(130);
	});

	it('is what a call without it answers once the tenant previews by default, and preview: false still writes', async () => {
		setToolSettingsResolver(() => ({ aiAgentsFeature: true, previewByDefault: true }));
		const wrote: string[] = [];
		for (const name of legacyWrites) {
			const { answer, effects: made } = await outcomeOf(() => answerTo(name, samplesOf(name)));
			const previewed = (answer as { generic?: boolean }).generic === true && made.length === 0;
			if (!previewed) {
				wrote.push(name);
			}
		}
		const declined = await outcomeOf(() => server.invokeTool('delete_task', { id: RECORD, preview: false }));

		expect(wrote).toEqual([]);
		expect(declined.effects).toEqual([{ call: 'delete', args: [`/api/tasks/${RECORD}`] }]);
	});
});

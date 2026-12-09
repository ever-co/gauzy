/**
 * The administration console tools that read: each reads the console route it declares, as the signed-in user, takes
 * no tenant or organization, and writes nothing. A refusal answers the API's reason, never the HTTP error.
 *
 * Env for mcp-server module load is set in `src/test-setup.ts`.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { apiClient } from '../common/api-client';
import { registerAdminConsoleTools } from './admin-console';
import { TOOL_HINTS } from './tool-hints';
import { declaredToolMetadata } from './tool-metadata';

const DEAD_LETTER = '00000000-0000-4000-8000-000000000070';

const READ_TOOLS = [
	'admin_dead_letter_get',
	'admin_dead_letters',
	'admin_deployment_switches',
	'admin_installation_settings',
	'admin_job_get',
	'admin_job_runs',
	'admin_jobs_list',
	'admin_plugins',
	'admin_queues',
	'admin_settings_hub',
	'admin_workers'
];

type CallAnswer = { isError?: boolean; content: Array<{ type: string; text: string }> };

const parsed = (answer: CallAnswer) => JSON.parse(answer.content[0].text);

/** The Acme invoice reminders: failing since its last two runs, not paused. */
const reminders = {
	jobId: 'acme.invoice-reminders',
	summary: { jobId: 'acme.invoice-reminders', lastStatus: 'FAILED', consecutiveFailures: 2 },
	control: { jobId: 'acme.invoice-reminders', paused: false, scheduleOverride: null, version: 0 },
	pendingRunRequest: null
};
/** The Acme outbox dispatch: paused by the operator after its last good run. */
const dispatch = {
	jobId: 'acme.outbox-dispatch',
	summary: { jobId: 'acme.outbox-dispatch', lastStatus: 'SUCCEEDED', consecutiveFailures: 0 },
	control: { jobId: 'acme.outbox-dispatch', paused: true, scheduleOverride: 'every:60000', version: 3 },
	pendingRunRequest: null
};
/** A job only controlled so far: no summary yet. */
const nightlyExport = {
	jobId: 'acme.nightly-export',
	summary: null,
	control: { jobId: 'acme.nightly-export', paused: true, scheduleOverride: null, version: 1 },
	pendingRunRequest: null
};

/** An answer of the API for each path these specs read. */
function answerFor(path: string): unknown {
	const answers: Record<string, unknown> = {
		'/api/admin/jobs': [reminders, dispatch, nightlyExport],
		'/api/admin/jobs/acme.invoice-reminders': reminders,
		'/api/admin/jobs/acme%2Fnightly%20export': nightlyExport,
		'/api/admin/jobs/acme.invoice-reminders/runs': { items: [{ id: 'run-1', status: 'FAILED' }], total: 45 },
		'/api/admin/dead-letters': { items: [{ id: DEAD_LETTER, status: 'NEW' }], total: 1 },
		[`/api/admin/dead-letters/${DEAD_LETTER}`]: { id: DEAD_LETTER, payload: { token: '***' } },
		'/api/admin/workers': [{ nodeId: 'api-1', lost: false }],
		'/api/admin/queues': { mode: 'INLINE', queues: [] },
		'/api/admin/plugins': [{ nodeId: 'api-1', plugins: [] }],
		'/api/admin/settings-hub': { areas: [] },
		'/api/admin/deployment-switches': [{ environmentVariable: 'ACME_PLUGIN_ENABLED', enabled: true }],
		'/api/admin/installation/settings': [{ key: 'posthogEnabled', value: false, writable: true }]
	};
	if (!(path in answers)) {
		throw new Error(`No answer for ${path}`);
	}
	return answers[path];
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

describe('the administration console tools that read', () => {
	let client: Client;
	let opened: Opened;
	let get: jest.SpyInstance;
	let writes: jest.SpyInstance[];

	const call = async (name: string, args: Record<string, unknown> = {}) =>
		(await client.callTool({ name, arguments: args })) as CallAnswer;

	beforeEach(async () => {
		get = jest.spyOn(apiClient, 'get').mockImplementation(async (path: string) => answerFor(path) as never);
		writes = [
			jest.spyOn(apiClient, 'post').mockImplementation(unexpectedWrite),
			jest.spyOn(apiClient, 'put').mockImplementation(unexpectedWrite),
			jest.spyOn(apiClient, 'patch').mockImplementation(unexpectedWrite),
			jest.spyOn(apiClient, 'delete').mockImplementation(unexpectedWrite)
		];
		opened = {};
		const server = new McpServer(
			{ name: 'admin-console-reads-spec', version: '0.0.0' },
			{ capabilities: { tools: {} } }
		);
		opened.server = server;
		registerAdminConsoleTools(server);
		client = await connectedClient(server);
		opened.client = client;
	});

	afterEach(async () => {
		try {
			for (const write of writes) {
				expect(write).not.toHaveBeenCalled();
			}
		} finally {
			await closeOpened(opened);
		}
	});

	it('are listed with read-only hints and declare their console route, permission and feature', async () => {
		const tools = (await client.listTools()).tools.filter((tool) => READ_TOOLS.includes(tool.name));

		expect(tools.map((tool) => tool.name).sort()).toEqual(READ_TOOLS);
		expect(tools.map((tool) => tool.annotations)).toEqual(READ_TOOLS.map(() => TOOL_HINTS.readOnly));
		expect(declaredToolMetadata('admin_job_runs')).toEqual({
			group: 'admin-console',
			feature: 'FEATURE_ADMIN_CONSOLE',
			permissions: ['ADMIN_JOBS_VIEW'],
			route: { method: 'GET', path: '/api/admin/jobs/:jobId/runs' },
			writes: false,
			preview: 'none',
			derivedEffects: false,
			legacy: false
		});
		const declared = (name: string) => declaredToolMetadata(name);
		expect(declared('admin_jobs_list')?.route).toEqual({ method: 'GET', path: '/api/admin/jobs' });
		expect(declared('admin_job_get')?.route).toEqual({ method: 'GET', path: '/api/admin/jobs/:jobId' });
		expect(declared('admin_dead_letters')?.permissions).toEqual(['ADMIN_JOBS_MANAGE']);
		expect(declared('admin_dead_letter_get')?.route).toEqual({
			method: 'GET',
			path: '/api/admin/dead-letters/:id'
		});
		expect(declared('admin_workers')?.route).toEqual({ method: 'GET', path: '/api/admin/workers' });
		expect(declared('admin_queues')?.route).toEqual({ method: 'GET', path: '/api/admin/queues' });
		expect(declared('admin_plugins')?.route).toEqual({ method: 'GET', path: '/api/admin/plugins' });
		expect(declared('admin_settings_hub')?.permissions).toEqual([]);
		expect(declared('admin_deployment_switches')?.permissions).toEqual(['TENANT_SETTING']);
		expect(declared('admin_installation_settings')?.permissions).toEqual(['GLOBAL_SETTING']);
		expect(READ_TOOLS.every((name) => declared(name)?.group === 'admin-console')).toBe(true);
		expect(READ_TOOLS.every((name) => declared(name)?.feature === 'FEATURE_ADMIN_CONSOLE')).toBe(true);
	});

	it('take no tenant or organization: every input schema leaves them out', async () => {
		const tools = (await client.listTools()).tools.filter((tool) => READ_TOOLS.includes(tool.name));
		const inputs = tools.flatMap((tool) => Object.keys(tool.inputSchema.properties ?? {}));

		expect(inputs).not.toContain('tenantId');
		expect(inputs).not.toContain('organizationId');
	});

	it('lists every job of the installation, the paused ones or those whose last run failed', async () => {
		const every = parsed(await call('admin_jobs_list'));
		const paused = parsed(await call('admin_jobs_list', { paused: true }));
		const failed = parsed(await call('admin_jobs_list', { lastStatus: 'FAILED' }));
		const pausedSucceeded = parsed(await call('admin_jobs_list', { paused: true, lastStatus: 'SUCCEEDED' }));

		expect(get).toHaveBeenCalledWith('/api/admin/jobs');
		expect(every).toEqual({ items: [reminders, dispatch, nightlyExport], total: 3 });
		expect(paused).toEqual({ items: [dispatch, nightlyExport], total: 2 });
		expect(failed).toEqual({ items: [reminders], total: 1 });
		expect(pausedSucceeded).toEqual({ items: [dispatch], total: 1 });
	});

	it('reads one job by its id, encoded into the path', async () => {
		const answer = await call('admin_job_get', { jobId: 'acme.invoice-reminders' });
		const encoded = await call('admin_job_get', { jobId: 'acme/nightly export' });

		expect(parsed(answer)).toEqual(reminders);
		expect(parsed(encoded)).toEqual(nightlyExport);
		expect(get.mock.calls.map(([path]) => path)).toEqual([
			'/api/admin/jobs/acme.invoice-reminders',
			'/api/admin/jobs/acme%2Fnightly%20export'
		]);
	});

	it("reads a page of a job's runs by status, trigger and start, as the route's limit and offset", async () => {
		const answer = await call('admin_job_runs', {
			jobId: 'acme.invoice-reminders',
			status: 'FAILED',
			trigger: 'SCHEDULED',
			startedAfter: '2026-11-30T00:00:00Z',
			page: 2
		});

		expect(get).toHaveBeenCalledWith('/api/admin/jobs/acme.invoice-reminders/runs', {
			params: {
				status: 'FAILED',
				trigger: 'SCHEDULED',
				startedAfter: '2026-11-30T00:00:00Z',
				startedBefore: undefined,
				limit: 20,
				offset: 20
			}
		});
		expect(parsed(answer)).toEqual({
			items: [{ id: 'run-1', status: 'FAILED' }],
			total: 45,
			page: 2,
			limit: 20,
			nextPage: 3
		});
	});

	it('reads a page of the dead letters by queue, job, status and failure', async () => {
		const answer = await call('admin_dead_letters', {
			queueName: 'webhooks',
			jobName: 'deliver',
			status: 'NEW',
			failedBefore: '2026-12-01T00:00:00Z',
			limit: 50
		});

		expect(get).toHaveBeenCalledWith('/api/admin/dead-letters', {
			params: {
				queueName: 'webhooks',
				jobName: 'deliver',
				status: 'NEW',
				failedAfter: undefined,
				failedBefore: '2026-12-01T00:00:00Z',
				limit: 50,
				offset: 0
			}
		});
		expect(parsed(answer)).toEqual({
			items: [{ id: DEAD_LETTER, status: 'NEW' }],
			total: 1,
			page: 1,
			limit: 50,
			nextPage: null
		});
	});

	it('reads one dead letter as the route answers it, its secrets masked by the route', async () => {
		const answer = await call('admin_dead_letter_get', { deadLetterId: DEAD_LETTER });

		expect(get).toHaveBeenCalledWith(`/api/admin/dead-letters/${DEAD_LETTER}`);
		expect(parsed(answer)).toEqual({ id: DEAD_LETTER, payload: { token: '***' } });
	});

	it.each([
		['admin_workers', '/api/admin/workers'],
		['admin_queues', '/api/admin/queues'],
		['admin_plugins', '/api/admin/plugins'],
		['admin_deployment_switches', '/api/admin/deployment-switches'],
		['admin_installation_settings', '/api/admin/installation/settings']
	])('%s reads %s and answers what the route answers', async (name, path) => {
		const answer = await call(name);

		expect(get).toHaveBeenCalledTimes(1);
		expect(get).toHaveBeenCalledWith(path);
		expect(parsed(answer)).toEqual(answerFor(path));
	});

	it('searches the settings hub with the words given, and lists every page without them', async () => {
		await call('admin_settings_hub', { q: 'invoice' });
		await call('admin_settings_hub');

		expect(get.mock.calls).toEqual([
			['/api/admin/settings-hub', { params: { q: 'invoice' } }],
			['/api/admin/settings-hub', { params: { q: undefined } }]
		]);
	});

	it("answers a refusal with the API's reason only, never the request or its token", async () => {
		get.mockRejectedValueOnce(refusalOf(403, 'Only the operator of this installation may use this page.'));

		const answer = await call('admin_jobs_list');

		expect(answer.isError).toBe(true);
		expect(answer.content[0].text).toContain('Could not list the jobs');
		expect(answer.content[0].text).toContain('Only the operator of this installation may use this page.');
		expect(answer.content[0].text).not.toContain('marie-secret-token');
		expect(answer.content[0].text).not.toContain('Authorization');
	});

	it('refuses a job id longer than the ledger holds, an id that is not a uuid and a date that is not one', async () => {
		const longJob = await call('admin_job_get', { jobId: 'j'.repeat(129) });
		const emptyJob = await call('admin_job_runs', { jobId: '' });
		const letter = await call('admin_dead_letter_get', { deadLetterId: 'letter-42' });
		const date = await call('admin_dead_letters', { failedAfter: 'yesterday' });
		const status = await call('admin_dead_letters', { status: 'LOST' });

		for (const answer of [longJob, emptyJob, letter, date, status]) {
			expect(answer.isError).toBe(true);
		}
		expect(get).not.toHaveBeenCalled();
	});
});

/**
 * `admin_job_run_now` and `admin_job_control` answer a preview read from the job and write nothing, unless called
 * with `preview: false` and an idempotency key; a commit sends only what the jobs routes take, and never a tenant or
 * an organization.
 *
 * Env for mcp-server module load is set in `src/test-setup.ts`.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { apiClient } from '../common/api-client';
import { authManager } from '../common/auth-manager';
import { registerAdminConsoleTools } from './admin-console';
import { TOOL_HINTS } from './tool-hints';
import { declaredToolMetadata } from './tool-metadata';

const TENANT = '00000000-0000-4000-8000-000000000001';
const JOB_ID = 'acme.invoice-reminders';
const JOB_PATH = `/api/admin/jobs/${JOB_ID}`;

type CallAnswer = { isError?: boolean; content: Array<{ type: string; text: string }> };

const parsed = (answer: CallAnswer) => JSON.parse(answer.content[0].text);

/** The Acme invoice reminders, as Marie the operator reads them: failing, controlled once, nothing requested. */
function remindersJob(): Record<string, unknown> {
	return {
		jobId: JOB_ID,
		summary: { jobId: JOB_ID, lastStatus: 'FAILED', consecutiveFailures: 2 },
		control: { jobId: JOB_ID, paused: false, scheduleOverride: null, reason: 'Back after the fix', version: 2 },
		pendingRunRequest: null
	};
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

describe('the administration console tools that act on a job', () => {
	let client: Client;
	let opened: Opened;
	let job: Record<string, unknown>;
	let get: jest.SpyInstance;
	let post: jest.SpyInstance;
	let put: jest.SpyInstance;
	let otherWrites: jest.SpyInstance[];

	const call = async (name: string, args: Record<string, unknown>) =>
		(await client.callTool({ name, arguments: args })) as CallAnswer;

	beforeEach(async () => {
		job = remindersJob();
		jest.spyOn(authManager, 'getDefaultParams').mockReturnValue({ tenantId: TENANT, organizationId: undefined });
		get = jest.spyOn(apiClient, 'get').mockImplementation(async (path: string) => {
			if (path === JOB_PATH) {
				return job as never;
			}
			throw new Error(`No answer for ${path}`);
		});
		post = jest.spyOn(apiClient, 'post').mockResolvedValue({ id: 'request-1', status: 'PENDING' } as never);
		put = jest.spyOn(apiClient, 'put').mockResolvedValue({ jobId: JOB_ID, version: 3 } as never);
		otherWrites = [
			jest.spyOn(apiClient, 'patch').mockImplementation(unexpectedWrite),
			jest.spyOn(apiClient, 'delete').mockImplementation(unexpectedWrite)
		];
		opened = {};
		const server = new McpServer(
			{ name: 'admin-console-jobs-spec', version: '0.0.0' },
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

	it('are listed with preview true by default and declare a domain preview over the jobs routes', async () => {
		const tools = (await client.listTools()).tools;
		const runNow = tools.find((tool) => tool.name === 'admin_job_run_now');
		const control = tools.find((tool) => tool.name === 'admin_job_control');
		const inputs = [runNow, control].flatMap((tool) => Object.keys(tool.inputSchema.properties ?? {}));

		expect((runNow.inputSchema.properties['preview'] as { default?: unknown }).default).toBe(true);
		expect((control.inputSchema.properties['preview'] as { default?: unknown }).default).toBe(true);
		expect(runNow.inputSchema.required).toEqual(['jobId']);
		expect(control.inputSchema.required).toEqual(['jobId', 'reason', 'version']);
		expect(inputs).not.toContain('tenantId');
		expect(inputs).not.toContain('organizationId');
		expect(runNow.annotations).toEqual(TOOL_HINTS.write);
		expect(control.annotations).toEqual(TOOL_HINTS.destructive);
		expect(declaredToolMetadata('admin_job_run_now')).toEqual({
			group: 'admin-console',
			feature: 'FEATURE_ADMIN_CONSOLE',
			permissions: ['ADMIN_JOBS_MANAGE', 'ADMIN_JOBS_VIEW'],
			route: { method: 'POST', path: '/api/admin/jobs/:jobId/run' },
			reads: [{ method: 'GET', path: '/api/admin/jobs/:jobId' }],
			writes: true,
			preview: 'domain',
			derivedEffects: true,
			legacy: false
		});
		expect(declaredToolMetadata('admin_job_control')).toEqual({
			group: 'admin-console',
			feature: 'FEATURE_ADMIN_CONSOLE',
			permissions: ['ADMIN_JOBS_MANAGE', 'ADMIN_JOBS_VIEW'],
			route: { method: 'PUT', path: '/api/admin/jobs/:jobId/control' },
			reads: [{ method: 'GET', path: '/api/admin/jobs/:jobId' }],
			writes: true,
			preview: 'domain',
			derivedEffects: false,
			legacy: false
		});
	});

	it('previews a run of the job from the job, and writes nothing', async () => {
		const answer = await call('admin_job_run_now', { jobId: JOB_ID });

		expect(parsed(answer)).toEqual({
			preview: true,
			effects: { jobId: JOB_ID, runRequest: { status: 'PENDING' }, paused: false, pendingRunRequestId: null },
			warnings: [],
			previewToken: expect.any(String)
		});
		expect(get).toHaveBeenCalledWith(JOB_PATH);
		expect(post).not.toHaveBeenCalled();
	});

	it('warns when a run is already requested or in flight, and that a paused job runs once', async () => {
		job = {
			...remindersJob(),
			summary: { jobId: JOB_ID, lastStatus: 'RUNNING' },
			control: { jobId: JOB_ID, paused: true, scheduleOverride: null, version: 4 },
			pendingRunRequest: { id: 'request-0', status: 'PENDING' }
		};

		const answer = await call('admin_job_run_now', { jobId: JOB_ID });

		expect(parsed(answer).effects.pendingRunRequestId).toBe('request-0');
		expect(parsed(answer).warnings).toEqual([
			`A run of job ${JOB_ID} is already requested and not taken yet: the route will refuse another one.`,
			`Job ${JOB_ID} was running when it was last summarized: the route refuses a run while one is in flight.`,
			`Job ${JOB_ID} is paused: the requested run happens once and the job stays paused.`
		]);
		expect(post).not.toHaveBeenCalled();
	});

	it('requests the run on preview: false, once for a repeated key', async () => {
		const commit = { jobId: JOB_ID, preview: false, idempotencyKey: 'run-reminders-1' };

		const first = await call('admin_job_run_now', commit);
		const again = await call('admin_job_run_now', commit);

		expect(parsed(first)).toEqual({
			preview: false,
			committed: true,
			result: { id: 'request-1', status: 'PENDING' }
		});
		expect(parsed(again)).toEqual(parsed(first));
		expect(post).toHaveBeenCalledTimes(1);
		expect(post).toHaveBeenCalledWith(`${JOB_PATH}/run`);
	});

	it('refuses a run commit without an idempotency key, and writes nothing', async () => {
		const answer = await call('admin_job_run_now', { jobId: JOB_ID, preview: false });

		expect(answer.isError).toBe(true);
		expect(answer.content[0].text).toContain('needs an idempotencyKey');
		expect(post).not.toHaveBeenCalled();
	});

	it("answers the route's refusal of a run with its reason only, never the request or its token", async () => {
		post.mockRejectedValueOnce(refusalOf(409, `A run of job "${JOB_ID}" is already requested.`));

		const answer = await call('admin_job_run_now', { jobId: JOB_ID, preview: false, idempotencyKey: 'run-2' });

		expect(answer.isError).toBe(true);
		expect(answer.content[0].text).toContain('Could not request a run of the job');
		expect(answer.content[0].text).toContain('is already requested');
		expect(answer.content[0].text).not.toContain('marie-secret-token');
		expect(answer.content[0].text).not.toContain('Authorization');
	});

	it('previews a pause with a schedule override as the control before and after, and writes nothing', async () => {
		const answer = await call('admin_job_control', {
			jobId: JOB_ID,
			paused: true,
			scheduleOverride: ' every:600000 ',
			reason: 'The mail provider is down',
			version: 2
		});

		expect(parsed(answer)).toEqual({
			preview: true,
			effects: {
				jobId: JOB_ID,
				before: { paused: false, scheduleOverride: null, version: 2 },
				after: { paused: true, scheduleOverride: 'every:600000', version: 3 },
				reason: 'The mail provider is down'
			},
			warnings: [
				'This preview does not check the schedule "every:600000": the route checks it, and may refuse it with ' +
					'ADMIN_SCHEDULE_INVALID.'
			],
			previewToken: expect.any(String)
		});
		expect(put).not.toHaveBeenCalled();
	});

	it.each([
		['is left as it is', { paused: true }],
		['is cleared with null', { scheduleOverride: null }],
		['is cleared with a blank text', { scheduleOverride: '  ' }]
	])('says nothing of the schedule when it %s: the route has none to check', async (_, change) => {
		const answer = await call('admin_job_control', { jobId: JOB_ID, ...change, reason: 'Checking', version: 2 });

		expect(parsed(answer).warnings).toEqual([]);
	});

	it('previews a cleared override as none and keeps what the change does not state', async () => {
		job = {
			...remindersJob(),
			control: { jobId: JOB_ID, paused: true, scheduleOverride: '0 3 * * *', version: 5 }
		};

		const cleared = await call('admin_job_control', {
			jobId: JOB_ID,
			scheduleOverride: '',
			reason: 'Back to the declared schedule',
			version: 5
		});

		expect(parsed(cleared).effects.after).toEqual({ paused: true, scheduleOverride: null, version: 6 });
		expect(put).not.toHaveBeenCalled();
	});

	it('warns when the control moved past the stated version, and when the change states nothing', async () => {
		const answer = await call('admin_job_control', { jobId: JOB_ID, reason: 'Checking', version: 1 });

		expect(parsed(answer).warnings).toEqual([
			`The control of job ${JOB_ID} is at version 2, not 1: the route will refuse this change. Read the job again.`,
			'The change states neither paused nor scheduleOverride: the route will refuse it.'
		]);
		expect(put).not.toHaveBeenCalled();
	});

	it('changes the control on preview: false with only what the control route takes', async () => {
		const change = { jobId: JOB_ID, paused: true, reason: 'The mail provider is down', version: 2 };
		const { previewToken } = parsed(await call('admin_job_control', change));

		const answer = await call('admin_job_control', {
			...change,
			preview: false,
			idempotencyKey: 'pause-reminders-1',
			previewToken
		});

		expect(parsed(answer)).toEqual({ preview: false, committed: true, result: { jobId: JOB_ID, version: 3 } });
		expect(put).toHaveBeenCalledTimes(1);
		const [path, body] = put.mock.calls[0];
		expect(path).toBe(`${JOB_PATH}/control`);
		expect(JSON.parse(JSON.stringify(body))).toEqual({
			paused: true,
			reason: 'The mail provider is down',
			version: 2
		});
	});

	it('sends a null override to clear it', async () => {
		await call('admin_job_control', {
			jobId: JOB_ID,
			scheduleOverride: null,
			reason: 'Back to the declared schedule',
			version: 2,
			preview: false,
			idempotencyKey: 'clear-reminders-1'
		});

		const [, body] = put.mock.calls[0];
		expect(body).toEqual({
			paused: undefined,
			scheduleOverride: null,
			reason: 'Back to the declared schedule',
			version: 2
		});
	});

	it('refuses a control commit once the control changed since the preview, and writes nothing', async () => {
		const change = { jobId: JOB_ID, paused: true, reason: 'The mail provider is down', version: 2 };
		const { previewToken } = parsed(await call('admin_job_control', change));
		job = { ...remindersJob(), control: { jobId: JOB_ID, paused: true, scheduleOverride: null, version: 3 } };

		const answer = await call('admin_job_control', {
			...change,
			preview: false,
			idempotencyKey: 'pause-reminders-2',
			previewToken
		});

		expect(answer.isError).toBe(true);
		expect(answer.content[0].text).toContain('the effects changed since the preview');
		expect(put).not.toHaveBeenCalled();
	});

	it.each(['.', '..'])(
		'refuses the job id "%s", which would change the path of the route, before any call',
		async (jobId) => {
			const answers = [
				await call('admin_job_get', { jobId }),
				await call('admin_job_runs', { jobId }),
				await call('admin_job_run_now', { jobId }),
				await call('admin_job_run_now', { jobId, preview: false, idempotencyKey: `run-${jobId}` }),
				await call('admin_job_control', { jobId, paused: true, reason: 'x', version: 2 })
			];

			for (const answer of answers) {
				expect(answer.isError).toBe(true);
				expect(answer.content[0].text).toContain('A job id cannot be "." or ".."');
			}
			expect(get).not.toHaveBeenCalled();
			expect(post).not.toHaveBeenCalled();
			expect(put).not.toHaveBeenCalled();
		}
	);

	it('takes any other job id in its own segment of the path, three dots included', async () => {
		get.mockResolvedValue({ ...remindersJob(), jobId: '...' } as never);

		const answer = await call('admin_job_get', { jobId: '...' });

		expect(answer.isError).toBeFalsy();
		expect(get).toHaveBeenCalledWith('/api/admin/jobs/...');
	});

	it('refuses a change without a reason, a negative version or an override longer than stored, before any call', async () => {
		const noReason = await call('admin_job_control', { jobId: JOB_ID, paused: true, reason: '', version: 2 });
		const negative = await call('admin_job_control', { jobId: JOB_ID, paused: true, reason: 'x', version: -1 });
		const longOverride = await call('admin_job_control', {
			jobId: JOB_ID,
			scheduleOverride: `every:${'9'.repeat(64)}`,
			reason: 'x',
			version: 2
		});
		const noJob = await call('admin_job_run_now', { jobId: '' });

		for (const answer of [noReason, negative, longOverride, noJob]) {
			expect(answer.isError).toBe(true);
		}
		expect(get).not.toHaveBeenCalled();
		expect(post).not.toHaveBeenCalled();
		expect(put).not.toHaveBeenCalled();
	});
});

/**
 * The Hubstaff sync tools: the start of a run answers a preview read from the connection and its runs, with the days
 * the run would read planned as the run plans them, and writes nothing unless called with `preview: false` and an
 * idempotency key; a commit sends only the fields of the start route's DTO. The two reads call their route and answer
 * what it answers. No answer carries the connection's tokens.
 *
 * Env for mcp-server module load is set in `src/test-setup.ts`.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { apiClient } from '../common/api-client';
import { authManager } from '../common/auth-manager';
import { registerHubstaffSyncTools } from './hubstaff-sync';
import { TOOL_HINTS } from './tool-hints';
import { declaredToolMetadata } from './tool-metadata';

const TENANT = '00000000-0000-4000-8000-000000000001';
const ORGANIZATION = '00000000-0000-4000-8000-000000000002';
const CONNECTION = '00000000-0000-4000-8000-000000000010';
const RUN = '00000000-0000-4000-8000-000000000020';
const LIVE_RUN = '00000000-0000-4000-8000-000000000021';
const PATH = `/api/integration/hubstaff/${CONNECTION}`;

/** When the previews are asked: noon on 21 December 2026, UTC. */
const NOW = Date.parse('2026-12-21T12:00:00.000Z');

type CallAnswer = { isError?: boolean; content: Array<{ type: string; text: string }> };

const parsed = (answer: CallAnswer) => JSON.parse(answer.content[0].text);

/** Acme's connection: changes since the last run, which read up to 20 December; its token expires next week. */
function connectionState(): Record<string, unknown> {
	return {
		integrationId: CONNECTION,
		syncMode: 'CHANGES',
		updateMarginHours: 48,
		fullRunEveryDays: 7,
		linkClientsByName: false,
		timeWatermark: '2026-12-20T06:00:00.000Z',
		lastFullRunAt: '2026-12-15T06:00:00.000Z',
		hubstaffOrganizationId: '123456',
		lastRunId: RUN,
		authorizationState: 'OK',
		tokenExpiresAt: '2026-12-28T06:00:00.000Z'
	};
}

function endedRun(): Record<string, unknown> {
	return { id: RUN, integrationId: CONNECTION, status: 'COMPLETED', outcome: 'SUCCEEDED', counts: {}, issues: [] };
}

async function connectedClient(server: McpServer): Promise<Client> {
	const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
	const client = new Client({ name: 'Acme assistant', version: '0.0.0' });
	await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
	return client;
}

describe('the Hubstaff sync tools', () => {
	let server: McpServer;
	let client: Client;
	let state: Record<string, unknown>;
	let runs: Array<Record<string, unknown>>;
	let get: jest.SpyInstance;
	let post: jest.SpyInstance;

	const call = async (name: string, args: Record<string, unknown>) =>
		(await client.callTool({ name, arguments: args })) as CallAnswer;

	beforeEach(async () => {
		jest.spyOn(authManager, 'getDefaultParams').mockReturnValue({ tenantId: TENANT, organizationId: ORGANIZATION });
		jest.spyOn(authManager, 'getUserId').mockReturnValue('marie');
		jest.spyOn(Date, 'now').mockReturnValue(NOW);
		state = connectionState();
		runs = [endedRun()];
		get = jest.spyOn(apiClient, 'get').mockImplementation(async (path: string) => {
			if (path === `${PATH}/sync-state`) {
				return state as never;
			}
			if (path === `${PATH}/runs`) {
				return { items: runs, nextCursor: 'page-2' } as never;
			}
			if (path === `${PATH}/runs/${RUN}`) {
				return endedRun() as never;
			}
			throw new Error(`No answer for ${path}`);
		});
		post = jest.spyOn(apiClient, 'post').mockResolvedValue({ id: RUN, status: 'PENDING' } as never);
		server = new McpServer({ name: 'hubstaff-sync-spec', version: '0.0.0' }, { capabilities: { tools: {} } });
		registerHubstaffSyncTools(server);
		client = await connectedClient(server);
	});

	afterEach(async () => {
		await client.close();
		await server.close();
		jest.restoreAllMocks();
	});

	it('declares the start of a run as a write previewed from its reads, and the reads over their routes', async () => {
		const tools = (await client.listTools()).tools;
		const start = tools.find((tool) => tool.name === 'hubstaff_sync_start');
		const properties = start?.inputSchema.properties as Record<string, { default?: unknown }>;

		expect(tools.map((tool) => tool.name).sort()).toEqual([
			'hubstaff_sync_get_run',
			'hubstaff_sync_list_runs',
			'hubstaff_sync_start'
		]);
		expect(properties['preview'].default).toBe(true);
		expect(start?.inputSchema.required).toEqual(['integrationId', 'hubstaffOrganizationId']);
		expect(start?.annotations).toEqual(TOOL_HINTS.destructive);
		expect(declaredToolMetadata('hubstaff_sync_start')).toEqual({
			group: 'hubstaff-sync',
			feature: 'FEATURE_HUBSTAFF_SYNC_RUNS',
			permissions: ['INTEGRATION_EDIT', 'INTEGRATION_VIEW'],
			route: { method: 'POST', path: '/api/integration/hubstaff/:integrationId/runs' },
			reads: [
				{ method: 'GET', path: '/api/integration/hubstaff/:integrationId/sync-state' },
				{ method: 'GET', path: '/api/integration/hubstaff/:integrationId/runs' }
			],
			writes: true,
			preview: 'domain',
			derivedEffects: true,
			legacy: false
		});
		expect(declaredToolMetadata('hubstaff_sync_get_run')).toEqual(
			expect.objectContaining({
				permissions: ['INTEGRATION_VIEW'],
				route: { method: 'GET', path: '/api/integration/hubstaff/:integrationId/runs/:runId' },
				writes: false
			})
		);
		expect(declaredToolMetadata('hubstaff_sync_list_runs')).toEqual(
			expect.objectContaining({
				permissions: ['INTEGRATION_VIEW'],
				route: { method: 'GET', path: '/api/integration/hubstaff/:integrationId/runs' },
				writes: false
			})
		);
	});

	describe('hubstaff_sync_start', () => {
		it('previews a run of the changes since the last one from the connection, and writes nothing', async () => {
			const answer = await call('hubstaff_sync_start', {
				integrationId: CONNECTION,
				hubstaffOrganizationId: '123456'
			});

			expect(answer.isError).toBeFalsy();
			expect(parsed(answer)).toEqual(
				expect.objectContaining({
					preview: true,
					effects: {
						run: { integrationId: CONNECTION, hubstaffOrganizationId: '123456' },
						connection: {
							syncMode: 'CHANGES',
							hubstaffOrganizationId: '123456',
							timeWatermark: '2026-12-20T06:00:00.000Z',
							lastFullRunAt: '2026-12-15T06:00:00.000Z',
							authorizationState: 'OK'
						},
						// From the last run's end less the 48-hour margin to today: the last full run is 6 days old
						reads: { start: '2026-12-18', end: '2026-12-21', full: false }
					},
					warnings: []
				})
			);
			expect(get.mock.calls.map(([path]) => path)).toEqual([`${PATH}/sync-state`, `${PATH}/runs`]);
			expect(post).not.toHaveBeenCalled();
		});

		it('tells no token of the connection, though its state route answers when the token expires', async () => {
			// Were the route to answer the tokens too, the preview would still tell none of them
			state.accessToken = 'hubstaff-access-token-value';
			state.refreshToken = 'hubstaff-refresh-token-value';

			const answer = await call('hubstaff_sync_start', {
				integrationId: CONNECTION,
				hubstaffOrganizationId: '123456'
			});

			expect(answer.isError).toBeUndefined();
			for (const told of ['tokenExpiresAt', '2026-12-28T06:00:00.000Z', 'accessToken', 'refreshToken']) {
				expect(answer.content[0].text).not.toContain(told);
			}
			expect(answer.content[0].text).not.toContain('hubstaff-access-token-value');
			expect(answer.content[0].text).not.toContain('hubstaff-refresh-token-value');
		});

		it('previews the days asked, as asked', async () => {
			const answer = await call('hubstaff_sync_start', {
				integrationId: CONNECTION,
				hubstaffOrganizationId: '123456',
				start: '2026-12-01',
				end: '2026-12-07',
				full: true
			});

			expect(parsed(answer).effects.run).toEqual({
				integrationId: CONNECTION,
				hubstaffOrganizationId: '123456',
				start: '2026-12-01',
				end: '2026-12-07',
				full: true
			});
			expect(parsed(answer).effects.reads).toEqual({ start: '2026-12-01', end: '2026-12-07', full: true });
			expect(parsed(answer).warnings).toEqual([]);
		});

		it('previews a full run asked for from the last full run, less the margin', async () => {
			const answer = await call('hubstaff_sync_start', {
				integrationId: CONNECTION,
				hubstaffOrganizationId: '123456',
				full: true
			});

			expect(parsed(answer).effects.reads).toEqual({ start: '2026-12-13', end: '2026-12-21', full: true });
		});

		it('previews a full run once the last one is as old as the full-run interval', async () => {
			jest.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-23T12:00:00.000Z'));

			const answer = await call('hubstaff_sync_start', {
				integrationId: CONNECTION,
				hubstaffOrganizationId: '123456'
			});

			expect(parsed(answer).effects.reads).toEqual({ start: '2026-12-13', end: '2026-12-23', full: true });
		});

		it('previews a run that catches up the most days after a last run long ago, and says so', async () => {
			state.timeWatermark = '2026-06-01T06:00:00.000Z';
			state.lastFullRunAt = '2026-06-01T06:00:00.000Z';

			const answer = await call('hubstaff_sync_start', {
				integrationId: CONNECTION,
				hubstaffOrganizationId: '123456'
			});

			expect(parsed(answer).effects.reads).toEqual({
				start: '2026-05-30',
				end: '2026-08-29',
				full: true,
				catchUp: true
			});
			expect(parsed(answer).warnings).toEqual([
				"The days to read, from 2026-05-30 (the last run's end less the 48-hour update margin), " +
					'are more than the 92 one run reads: this run reads 2026-05-30 to 2026-08-29, and the ' +
					'next run goes on where this one stops.'
			]);
			expect(post).not.toHaveBeenCalled();
		});

		it.each([
			[
				'a range whose start is after its end',
				{ start: '2026-12-07', end: '2026-12-01' },
				'start is after end: the route refuses the range (400).'
			],
			[
				'a day that is not in the calendar',
				{ start: '2026-02-01', end: '2026-02-30' },
				'2026-02-30 is not a day of the calendar: the route refuses it (400).'
			],
			[
				'a range longer than one run reads',
				{ start: '2026-01-01', end: '2026-04-30' },
				'The range has 120 days: the route refuses a run of more than 92 (400).'
			]
		])('warns of %s, plans no days and writes nothing', async (_case, range, warning) => {
			const answer = await call('hubstaff_sync_start', {
				integrationId: CONNECTION,
				hubstaffOrganizationId: '123456',
				...range
			});

			expect(parsed(answer).effects.reads).toBeNull();
			expect(parsed(answer).warnings).toEqual([warning]);
			expect(post).not.toHaveBeenCalled();
		});

		it.each([
			[
				'a live run',
				() => runs.unshift({ id: LIVE_RUN, status: 'RUNNING' }),
				`Run ${LIVE_RUN} of this connection is still RUNNING: the route refuses another run with 409 ` +
					'HUBSTAFF_SYNC_IN_PROGRESS until it ends.'
			],
			[
				'an authorization Hubstaff refused',
				() => (state.authorizationState = 'EXPIRED'),
				'Hubstaff refused the authorization of this connection: the run ends AUTHORIZATION_EXPIRED until the ' +
					'connection is authorized again.'
			],
			[
				'a connection that imports the range it is given',
				() => (state.syncMode = 'RANGE'),
				'This connection imports the range it is given: the route refuses a run without start and end (400).'
			],
			[
				'a connection that never finished a run',
				() => Object.assign(state, { timeWatermark: null, lastFullRunAt: null }),
				'This connection has no run of this Hubstaff organization to continue: the route refuses a run ' +
					'without start and end (400).'
			]
		])('warns of %s, and writes nothing', async (_case, arrange, warning) => {
			arrange();

			const answer = await call('hubstaff_sync_start', {
				integrationId: CONNECTION,
				hubstaffOrganizationId: '123456'
			});

			expect(parsed(answer).warnings).toEqual([warning]);
			expect(post).not.toHaveBeenCalled();
		});

		it('warns that a run of another Hubstaff organization continues nothing and replaces progress', async () => {
			const answer = await call('hubstaff_sync_start', {
				integrationId: CONNECTION,
				hubstaffOrganizationId: '777'
			});

			expect(parsed(answer).effects.reads).toBeNull();
			expect(parsed(answer).warnings).toEqual([
				'This connection has no run of this Hubstaff organization to continue: the route refuses a run ' +
					'without start and end (400).',
				"This connection's progress is of Hubstaff organization 123456: a run of 777 that succeeds replaces it."
			]);
		});

		it('warns that start and end go together', async () => {
			const answer = await call('hubstaff_sync_start', {
				integrationId: CONNECTION,
				hubstaffOrganizationId: '123456',
				start: '2026-12-01'
			});

			expect(parsed(answer).warnings).toEqual([
				'start and end go together: the route refuses one without the other (400).'
			]);
		});

		it('commits on preview: false, sending the fields of the start DTO and the key to the route', async () => {
			const answer = await call('hubstaff_sync_start', {
				integrationId: CONNECTION,
				hubstaffOrganizationId: '123456',
				start: '2026-12-01',
				end: '2026-12-07',
				preview: false,
				idempotencyKey: 'acme-december-week-1'
			});

			expect(parsed(answer)).toEqual({ preview: false, committed: true, result: { id: RUN, status: 'PENDING' } });
			expect(post).toHaveBeenCalledTimes(1);
			// The route reads the body as JSON, which leaves out a field that is undefined
			expect(post.mock.calls[0]).toEqual([
				`${PATH}/runs`,
				{ hubstaffOrganizationId: '123456', start: '2026-12-01', end: '2026-12-07', full: undefined },
				{ headers: { 'Idempotency-Key': 'acme-december-week-1' } }
			]);
		});

		it('refuses a commit without a key, writing nothing', async () => {
			const answer = await call('hubstaff_sync_start', {
				integrationId: CONNECTION,
				hubstaffOrganizationId: '123456',
				start: '2026-12-01',
				end: '2026-12-07',
				preview: false
			});

			expect(answer.isError).toBe(true);
			expect(answer.content[0].text).toContain('needs an idempotencyKey');
			expect(post).not.toHaveBeenCalled();
		});

		it.each(['acme-1', '        ', '  acme-1  '])(
			'refuses the key %j, shorter than the start route takes once trimmed, writing nothing',
			async (idempotencyKey) => {
				const answer = await call('hubstaff_sync_start', {
					integrationId: CONNECTION,
					hubstaffOrganizationId: '123456',
					start: '2026-12-01',
					end: '2026-12-07',
					preview: false,
					idempotencyKey
				});

				expect(answer.isError).toBe(true);
				expect(answer.content[0].text).toContain('at least 8 characters');
				expect(post).not.toHaveBeenCalled();
			}
		);

		it('sends the key as the route keeps it, trimmed', async () => {
			await call('hubstaff_sync_start', {
				integrationId: CONNECTION,
				hubstaffOrganizationId: '123456',
				start: '2026-12-01',
				end: '2026-12-07',
				preview: false,
				idempotencyKey: '  acme-december-week-1 '
			});

			expect(post.mock.calls[0][2]).toEqual({ headers: { 'Idempotency-Key': 'acme-december-week-1' } });
		});

		it('tells a commit refused for its token to repeat its key without one when it may have started', async () => {
			const answer = await call('hubstaff_sync_start', {
				integrationId: CONNECTION,
				hubstaffOrganizationId: '123456',
				start: '2026-12-01',
				end: '2026-12-07',
				preview: false,
				idempotencyKey: 'acme-stale-preview-1',
				previewToken: 'a-token-of-another-process'
			});

			expect(answer.isError).toBe(true);
			expect(answer.content[0].text).toContain(
				'repeat the call with the same idempotencyKey and no previewToken'
			);
			expect(post).not.toHaveBeenCalled();
		});

		it('refuses a Hubstaff organization id that is not digits, before any call', async () => {
			const answer = await call('hubstaff_sync_start', {
				integrationId: CONNECTION,
				hubstaffOrganizationId: 'acme',
				preview: false,
				idempotencyKey: 'acme-1'
			});

			expect(answer.isError).toBe(true);
			expect(get).not.toHaveBeenCalled();
			expect(post).not.toHaveBeenCalled();
		});
	});

	describe('the reads', () => {
		it("lists a connection's runs, passing the cursor of the page asked", async () => {
			const first = await call('hubstaff_sync_list_runs', { integrationId: CONNECTION });
			await call('hubstaff_sync_list_runs', { integrationId: CONNECTION, cursor: 'page-2' });

			expect(parsed(first)).toEqual({ items: [endedRun()], nextCursor: 'page-2' });
			expect(get.mock.calls).toEqual([
				[`${PATH}/runs`, undefined],
				[`${PATH}/runs`, { params: { cursor: 'page-2' } }]
			]);
		});

		it('reads one run as its route answers it', async () => {
			const answer = await call('hubstaff_sync_get_run', { integrationId: CONNECTION, runId: RUN });

			expect(parsed(answer)).toEqual(endedRun());
			expect(get).toHaveBeenCalledWith(`${PATH}/runs/${RUN}`);
		});
	});
});

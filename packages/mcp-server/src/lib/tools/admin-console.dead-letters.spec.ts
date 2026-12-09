/**
 * `admin_dead_letter_replay` and `admin_dead_letter_discard` answer a preview read from each selected letter, never
 * its payload, and write nothing, unless called with `preview: false` and an idempotency key; a commit sends only the
 * selection, and the reason of a discard.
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

const NEW_LETTER = '00000000-0000-4000-8000-000000000071';
const REPLAYED_LETTER = '00000000-0000-4000-8000-000000000072';
const MISSING_LETTER = '00000000-0000-4000-8000-000000000073';
/** An id whose hex letters change case, so a selection can name it in upper case. */
const LETTERED_LETTER = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';

type CallAnswer = { isError?: boolean; content: Array<{ type: string; text: string }> };

const parsed = (answer: CallAnswer) => JSON.parse(answer.content[0].text);

/** A webhook delivery to Acme that failed five times, with the payload the route masks. */
function letterOf(id: string, status: string): Record<string, unknown> {
	return {
		id,
		tenantId: '00000000-0000-4000-8000-000000000001',
		queueName: 'webhooks',
		jobName: 'deliver',
		status,
		attemptCount: 5,
		failedAt: '2026-11-30T08:00:00.000Z',
		lastError: 'connect ECONNREFUSED',
		payload: { url: 'https://hooks.acme.example/orders', signingSecret: '***' },
		metadata: {}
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

describe('the administration console tools that act on dead letters', () => {
	let client: Client;
	let opened: Opened;
	let letters: Map<string, Record<string, unknown>>;
	let get: jest.SpyInstance;
	let post: jest.SpyInstance;
	let otherWrites: jest.SpyInstance[];

	const call = async (name: string, args: Record<string, unknown>) =>
		(await client.callTool({ name, arguments: args })) as CallAnswer;

	beforeEach(async () => {
		letters = new Map([
			[NEW_LETTER, letterOf(NEW_LETTER, 'NEW')],
			[REPLAYED_LETTER, letterOf(REPLAYED_LETTER, 'REPLAYED')]
		]);
		get = jest.spyOn(apiClient, 'get').mockImplementation(async (path: string) => {
			const id = path.replace('/api/admin/dead-letters/', '');
			const letter = letters.get(id);
			if (!letter) {
				throw refusalOf(404, `JOB_DEAD_LETTER_NOT_FOUND: no dead letter ${id}.`);
			}
			return letter as never;
		});
		post = jest.spyOn(apiClient, 'post').mockResolvedValue({ succeededCount: 1, failedCount: 0 } as never);
		otherWrites = [
			jest.spyOn(apiClient, 'put').mockImplementation(unexpectedWrite),
			jest.spyOn(apiClient, 'patch').mockImplementation(unexpectedWrite),
			jest.spyOn(apiClient, 'delete').mockImplementation(unexpectedWrite)
		];
		opened = {};
		const server = new McpServer(
			{ name: 'admin-console-dead-letters-spec', version: '0.0.0' },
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

	it('are listed with preview true by default, the discard requiring its reason', async () => {
		const tools = (await client.listTools()).tools;
		const replay = tools.find((tool) => tool.name === 'admin_dead_letter_replay');
		const discard = tools.find((tool) => tool.name === 'admin_dead_letter_discard');
		const inputs = [replay, discard].flatMap((tool) => Object.keys(tool.inputSchema.properties ?? {}));

		expect((replay.inputSchema.properties['preview'] as { default?: unknown }).default).toBe(true);
		expect((discard.inputSchema.properties['preview'] as { default?: unknown }).default).toBe(true);
		expect(replay.inputSchema.required).toEqual(['deadLetterIds']);
		expect(discard.inputSchema.required).toEqual(['deadLetterIds', 'reason']);
		expect(inputs).not.toContain('tenantId');
		expect(inputs).not.toContain('organizationId');
		expect(replay.annotations).toEqual(TOOL_HINTS.destructive);
		expect(discard.annotations).toEqual(TOOL_HINTS.destructive);
		expect(declaredToolMetadata('admin_dead_letter_replay')).toEqual({
			group: 'admin-console',
			feature: 'FEATURE_ADMIN_CONSOLE',
			permissions: ['ADMIN_JOBS_MANAGE'],
			route: { method: 'POST', path: '/api/admin/dead-letters/replay' },
			reads: [{ method: 'GET', path: '/api/admin/dead-letters/:id' }],
			writes: true,
			preview: 'domain',
			derivedEffects: true,
			legacy: false
		});
		expect(declaredToolMetadata('admin_dead_letter_discard')).toEqual(
			expect.objectContaining({
				route: { method: 'POST', path: '/api/admin/dead-letters/discard' },
				writes: true,
				derivedEffects: false
			})
		);
	});

	it('previews a replay from each letter without its payload, and writes nothing', async () => {
		const answer = await call('admin_dead_letter_replay', { deadLetterIds: [NEW_LETTER] });

		expect(parsed(answer)).toEqual({
			preview: true,
			effects: {
				letters: [
					{
						id: NEW_LETTER,
						found: true,
						queueName: 'webhooks',
						jobName: 'deliver',
						status: 'NEW',
						attemptCount: 5,
						failedAt: '2026-11-30T08:00:00.000Z',
						hasPayload: true
					}
				],
				replayed: [NEW_LETTER]
			},
			warnings: [],
			previewToken: expect.any(String)
		});
		expect(answer.content[0].text).not.toContain('hooks.acme.example');
		expect(get).toHaveBeenCalledWith(`/api/admin/dead-letters/${NEW_LETTER}`);
		expect(post).not.toHaveBeenCalled();
	});

	it('warns of the letters the route would refuse: settled, missing or named twice', async () => {
		const answer = await call('admin_dead_letter_replay', {
			deadLetterIds: [NEW_LETTER, REPLAYED_LETTER, MISSING_LETTER, NEW_LETTER.toUpperCase()]
		});

		expect(parsed(answer).effects.replayed).toEqual([NEW_LETTER]);
		expect(parsed(answer).effects.letters.map((letter: { found: boolean }) => letter.found)).toEqual([
			true,
			true,
			false
		]);
		expect(parsed(answer).warnings).toEqual([
			`Dead letter ${REPLAYED_LETTER} is REPLAYED: the route acts on a letter once, and will refuse it.`,
			`Dead letter ${MISSING_LETTER} was not found: the route will refuse it.`,
			'A letter is named more than once: the route acts on it once.'
		]);
		expect(get).toHaveBeenCalledTimes(3);
		expect(post).not.toHaveBeenCalled();
	});

	it('leaves out of a replay, with a warning, a new letter that carries no payload, which a discard still takes', async () => {
		letters.set(NEW_LETTER, { ...letterOf(NEW_LETTER, 'NEW'), payload: null });

		const replay = await call('admin_dead_letter_replay', { deadLetterIds: [NEW_LETTER] });
		const discard = await call('admin_dead_letter_discard', {
			deadLetterIds: [NEW_LETTER],
			reason: 'The Acme endpoint was retired'
		});

		expect(parsed(replay).effects.replayed).toEqual([]);
		expect(parsed(replay).effects.letters[0].hasPayload).toBe(false);
		expect(parsed(replay).warnings).toEqual([
			`Dead letter ${NEW_LETTER} carries no payload to put back on its queue: the route will refuse it. Discard ` +
				'it with a reason instead.'
		]);
		expect(parsed(discard).effects.discarded).toEqual([NEW_LETTER]);
		expect(parsed(discard).warnings).toEqual([]);
		expect(post).not.toHaveBeenCalled();
	});

	it('replays on preview: false with the selection only, once for a repeated key', async () => {
		const { previewToken } = parsed(await call('admin_dead_letter_replay', { deadLetterIds: [NEW_LETTER] }));
		const commit = { deadLetterIds: [NEW_LETTER], preview: false, idempotencyKey: 'replay-acme-1', previewToken };

		const first = await call('admin_dead_letter_replay', commit);
		const again = await call('admin_dead_letter_replay', commit);

		expect(parsed(first)).toEqual({
			preview: false,
			committed: true,
			result: { succeededCount: 1, failedCount: 0 }
		});
		expect(parsed(again)).toEqual(parsed(first));
		expect(post).toHaveBeenCalledTimes(1);
		expect(post).toHaveBeenCalledWith('/api/admin/dead-letters/replay', { ids: [NEW_LETTER] });
	});

	it('refuses a replay commit once a letter changed since the preview, and writes nothing', async () => {
		const { previewToken } = parsed(await call('admin_dead_letter_replay', { deadLetterIds: [NEW_LETTER] }));
		letters.set(NEW_LETTER, letterOf(NEW_LETTER, 'DISCARDED'));

		const answer = await call('admin_dead_letter_replay', {
			deadLetterIds: [NEW_LETTER],
			preview: false,
			idempotencyKey: 'replay-acme-2',
			previewToken
		});

		expect(answer.isError).toBe(true);
		expect(answer.content[0].text).toContain('the effects changed since the preview');
		expect(post).not.toHaveBeenCalled();
	});

	it('previews a discard with its reason, and writes nothing', async () => {
		const answer = await call('admin_dead_letter_discard', {
			deadLetterIds: [NEW_LETTER, REPLAYED_LETTER],
			reason: 'The Acme endpoint was retired'
		});

		expect(parsed(answer).effects.discarded).toEqual([NEW_LETTER]);
		expect(parsed(answer).effects.reason).toBe('The Acme endpoint was retired');
		expect(parsed(answer).warnings).toEqual([
			`Dead letter ${REPLAYED_LETTER} is REPLAYED: the route acts on a letter once, and will refuse it.`
		]);
		expect(post).not.toHaveBeenCalled();
	});

	it('discards on preview: false with the selection and the reason', async () => {
		await call('admin_dead_letter_discard', {
			deadLetterIds: [NEW_LETTER],
			reason: 'The Acme endpoint was retired',
			preview: false,
			idempotencyKey: 'discard-acme-1'
		});

		expect(post).toHaveBeenCalledTimes(1);
		expect(post).toHaveBeenCalledWith('/api/admin/dead-letters/discard', {
			ids: [NEW_LETTER],
			reason: 'The Acme endpoint was retired'
		});
	});

	it('replays a letter named twice once: the commit sends the selection the preview showed', async () => {
		const selection = { deadLetterIds: [NEW_LETTER, NEW_LETTER] };
		const { effects, previewToken } = parsed(await call('admin_dead_letter_replay', selection));

		const answer = await call('admin_dead_letter_replay', {
			...selection,
			preview: false,
			idempotencyKey: 'replay-acme-4',
			previewToken
		});

		expect(effects.replayed).toEqual([NEW_LETTER]);
		expect(answer.isError).toBeFalsy();
		expect(post).toHaveBeenCalledTimes(1);
		expect(post).toHaveBeenCalledWith('/api/admin/dead-letters/replay', { ids: [NEW_LETTER] });
	});

	it('discards a letter named again in another case once, in lower case', async () => {
		letters.set(LETTERED_LETTER, letterOf(LETTERED_LETTER, 'NEW'));
		const selection = {
			deadLetterIds: [LETTERED_LETTER.toUpperCase(), LETTERED_LETTER],
			reason: 'The Acme endpoint was retired'
		};
		const { effects, previewToken } = parsed(await call('admin_dead_letter_discard', selection));

		await call('admin_dead_letter_discard', {
			...selection,
			preview: false,
			idempotencyKey: 'discard-acme-2',
			previewToken
		});

		expect(LETTERED_LETTER.toUpperCase()).not.toBe(LETTERED_LETTER);
		expect(effects.discarded).toEqual([LETTERED_LETTER]);
		expect(post).toHaveBeenCalledTimes(1);
		expect(post).toHaveBeenCalledWith('/api/admin/dead-letters/discard', {
			ids: [LETTERED_LETTER],
			reason: 'The Acme endpoint was retired'
		});
	});

	it('refuses a discard without a reason, an empty selection, ids that are not uuids or too many, before any call', async () => {
		const noReason = await call('admin_dead_letter_discard', { deadLetterIds: [NEW_LETTER], reason: '' });
		const missingReason = await call('admin_dead_letter_discard', { deadLetterIds: [NEW_LETTER] });
		const empty = await call('admin_dead_letter_replay', { deadLetterIds: [] });
		const notUuid = await call('admin_dead_letter_replay', { deadLetterIds: ['letter-42'] });
		const tooMany = await call('admin_dead_letter_replay', { deadLetterIds: Array(101).fill(NEW_LETTER) });
		const longReason = await call('admin_dead_letter_discard', {
			deadLetterIds: [NEW_LETTER],
			reason: 'r'.repeat(256)
		});

		for (const answer of [noReason, missingReason, empty, notUuid, tooMany, longReason]) {
			expect(answer.isError).toBe(true);
		}
		expect(get).not.toHaveBeenCalled();
		expect(post).not.toHaveBeenCalled();
	});

	it("answers the route's refusal with its reason only, never the request or its token", async () => {
		post.mockRejectedValueOnce(refusalOf(503, 'No letter replayed: the queue is unavailable.'));

		const answer = await call('admin_dead_letter_replay', {
			deadLetterIds: [NEW_LETTER],
			preview: false,
			idempotencyKey: 'replay-acme-3'
		});

		expect(answer.isError).toBe(true);
		expect(answer.content[0].text).toContain('Could not replay the dead letters');
		expect(answer.content[0].text).toContain('the queue is unavailable');
		expect(answer.content[0].text).not.toContain('marie-secret-token');
	});

	it('answers a preview that cannot read a letter for another reason than its absence as a refusal', async () => {
		get.mockRejectedValueOnce(refusalOf(403, 'Only the operator of this installation may use this page.'));

		const answer = await call('admin_dead_letter_replay', { deadLetterIds: [NEW_LETTER] });

		expect(answer.isError).toBe(true);
		expect(answer.content[0].text).toContain('Could not preview the replay');
		expect(answer.content[0].text).toContain('Only the operator of this installation may use this page.');
		expect(post).not.toHaveBeenCalled();
	});
});

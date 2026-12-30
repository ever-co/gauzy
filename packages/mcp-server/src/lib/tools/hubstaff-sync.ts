import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { apiClient } from '../common/api-client';
import { explained } from '../common/error-utils';
import { registerReadTool, registerWriteTool, WriteCommitContext, WritePreview } from './tool-conventions';
import { ToolArgs } from './tool-helper';
import { TOOL_HINTS } from './tool-hints';
import { McpToolRoute } from './tool-metadata';

const HUBSTAFF_PATH = '/api/integration/hubstaff';

/** What every Hubstaff sync tool declares: its group and the feature code its routes are gated by. */
const HUBSTAFF_SYNC = { group: 'hubstaff-sync', feature: 'FEATURE_HUBSTAFF_SYNC_RUNS' };

const SYNC_STATE: McpToolRoute = { method: 'GET', path: '/api/integration/hubstaff/:integrationId/sync-state' };
const START_RUN: McpToolRoute = { method: 'POST', path: '/api/integration/hubstaff/:integrationId/runs' };
const RUNS: McpToolRoute = { method: 'GET', path: '/api/integration/hubstaff/:integrationId/runs' };
const RUN: McpToolRoute = { method: 'GET', path: '/api/integration/hubstaff/:integrationId/runs/:runId' };

/** A day as the start route reads it. */
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The most days one run reads: the start route refuses a longer range, and a run of changes catches up by as many. */
const RUN_MAX_DAYS = 92;

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** The start route refuses an `Idempotency-Key` shorter than this, once trimmed. */
const SHORTEST_IDEMPOTENCY_KEY = 8;

/** What a commit refused for its preview token is told: a start that may have reached the route is sent again. */
const STALE_TOKEN_ADVICE =
	'If an earlier call with this idempotencyKey may have reached the API (its answer was lost or timed out), its ' +
	'run may be what changed the preview: repeat the call with the same idempotencyKey and no previewToken. The ' +
	'route answers with the run that key started if there is one, and otherwise starts the run. If no earlier call ' +
	'with this key can have reached the API, preview again and show the new preview to the person.';

/** The statuses of a run that has not ended: the start route refuses another run while one is listed. */
const LIVE_STATUSES: ReadonlySet<string> = new Set(['PENDING', 'RUNNING', 'COMPENSATING']);

/** What the sync-state route answers that a preview tells: never the connection's tokens, nor when they expire. */
interface SyncStateRow {
	syncMode: string;
	updateMarginHours: number;
	fullRunEveryDays: number;
	timeWatermark?: string | null;
	lastFullRunAt?: string | null;
	hubstaffOrganizationId?: string | null;
	authorizationState: string;
}

interface RunRow {
	id: string;
	status: string;
}

interface RunPage {
	items: RunRow[];
}

/** The days a run reads, and whether it reads the tasks of every project. */
interface RunWindow {
	start: string;
	end: string;
	full: boolean;
	/** The last run ended too long ago to read up to today: this run reads the most days from there. */
	catchUp?: boolean;
}

/** The days the run would read, or why the start route would refuse it. */
type PlannedRun = { window: RunWindow; refusal?: undefined } | { window?: undefined; refusal: string };

interface StartRunArgs extends ToolArgs {
	integrationId: string;
	hubstaffOrganizationId: string;
	start?: string;
	end?: string;
	full?: boolean;
}

interface ListRunsArgs extends ToolArgs {
	integrationId: string;
	cursor?: string;
}

interface GetRunArgs extends ToolArgs {
	integrationId: string;
	runId: string;
}

/** The body of `POST /integration/hubstaff/:integrationId/runs`: the fields of its DTO the call states. */
function startBodyOf(args: StartRunArgs) {
	const { hubstaffOrganizationId, start, end, full } = args;
	return { hubstaffOrganizationId, start, end, full };
}

/** The UTC day of an instant, `YYYY-MM-DD`. */
function utcDayOf(at: number): string {
	return new Date(at).toISOString().slice(0, 10);
}

/** The instant a day starts, UTC. */
function startOfDay(day: string): number {
	return Date.parse(`${day}T00:00:00Z`);
}

function instantOf(value: string | null | undefined): number | undefined {
	const at = value ? Date.parse(value) : NaN;
	return Number.isNaN(at) ? undefined : at;
}

/** Whether a `YYYY-MM-DD` is a day of the calendar: `2026-02-30` is not. */
function isCalendarDay(day: string): boolean {
	const at = startOfDay(day);
	return !Number.isNaN(at) && utcDayOf(at) === day;
}

/** Why the start route would refuse the days asked (400), checked as it checks them; nothing when it takes them. */
function rangeRefusalOf({ start, end }: StartRunArgs): string | undefined {
	if (!start && !end) {
		return undefined;
	}
	if (!start || !end) {
		return 'start and end go together: the route refuses one without the other (400).';
	}
	const notADay = [start, end].find((day) => !isCalendarDay(day));
	if (notADay) {
		return `${notADay} is not a day of the calendar: the route refuses it (400).`;
	}
	if (start > end) {
		return 'start is after end: the route refuses the range (400).';
	}
	const days = (startOfDay(end) - startOfDay(start)) / DAY_MS + 1;
	if (days > RUN_MAX_DAYS) {
		return `The range has ${days} days: the route refuses a run of more than ${RUN_MAX_DAYS} (400).`;
	}
	return undefined;
}

/**
 * The days the run would read, planned as the Hubstaff plugin plans a run when it starts, at the time of the preview:
 *
 * - a connection that imports the range it is given reads the days asked, and every project's tasks;
 * - one that imports the changes since the last run reads the days asked, if any; otherwise from the end of its last
 *   run less the update margin (for a full run, from its last full run), up to today, at most {@link RUN_MAX_DAYS}
 *   days back. A run is full when asked to be, when the connection has no progress for this Hubstaff organization,
 *   or when its last full run is as old as the full-run interval. When the last run ended longer ago than that, the
 *   run catches up: it reads the {@link RUN_MAX_DAYS} days from there, and the next run goes on where it stopped.
 *
 * The progress of another Hubstaff organization is none: a run of a second organization starts from nothing.
 */
function plannedRunOf(state: SyncStateRow, args: StartRunArgs, now: number): PlannedRun {
	const range = args.start && args.end ? { start: args.start, end: args.end } : undefined;
	if (state.syncMode !== 'CHANGES') {
		if (!range) {
			return {
				refusal:
					'This connection imports the range it is given: the route refuses a run without start and ' +
					'end (400).'
			};
		}
		return { window: { ...range, full: true } };
	}
	const ours = !state.hubstaffOrganizationId || state.hubstaffOrganizationId === args.hubstaffOrganizationId;
	const watermark = ours ? instantOf(state.timeWatermark) : undefined;
	const lastFull = ours ? instantOf(state.lastFullRunAt) : undefined;
	const full =
		args.full === true ||
		watermark === undefined ||
		lastFull === undefined ||
		now - lastFull >= state.fullRunEveryDays * DAY_MS;
	if (range) {
		return { window: { ...range, full } };
	}
	const since = full ? (lastFull ?? watermark) : watermark;
	if (since === undefined) {
		return {
			refusal:
				'This connection has no run of this Hubstaff organization to continue: the route refuses a run ' +
				'without start and end (400).'
		};
	}
	const end = utcDayOf(now);
	const earliest = startOfDay(end) - (RUN_MAX_DAYS - 1) * DAY_MS;
	const margin = state.updateMarginHours * HOUR_MS;
	if (watermark !== undefined && watermark - margin < earliest) {
		const from = startOfDay(utcDayOf(watermark - margin));
		const until = utcDayOf(Math.min(from + (RUN_MAX_DAYS - 1) * DAY_MS, now));
		return { window: { start: utcDayOf(from), end: until, full, catchUp: true } };
	}
	return { window: { start: utcDayOf(Math.max(Math.min(since - margin, now), earliest)), end, full } };
}

/** Why the start route would refuse the run, or what the run would not do as asked. */
function startWarningsOf(state: SyncStateRow, runs: RunRow[], args: StartRunArgs, planned?: PlannedRun): string[] {
	const warnings: string[] = [];
	const live = runs.find((run) => LIVE_STATUSES.has(run.status));
	if (live) {
		warnings.push(
			`Run ${live.id} of this connection is still ${live.status}: the route refuses another run with 409 ` +
				'HUBSTAFF_SYNC_IN_PROGRESS until it ends.'
		);
	}
	const rangeRefusal = rangeRefusalOf(args);
	if (rangeRefusal) {
		warnings.push(rangeRefusal);
	} else if (planned?.refusal) {
		warnings.push(planned.refusal);
	}
	if (planned?.window?.catchUp) {
		const { start, end } = planned.window;
		warnings.push(
			`The days to read, from ${start} (the last run's end less the ${state.updateMarginHours}-hour ` +
				`update margin), are more than the ${RUN_MAX_DAYS} one run reads: this run reads ${start} ` +
				`to ${end}, and the next run goes on where this one stops.`
		);
	}
	if (state.hubstaffOrganizationId && state.hubstaffOrganizationId !== args.hubstaffOrganizationId) {
		warnings.push(
			`This connection's progress is of Hubstaff organization ${state.hubstaffOrganizationId}: a run of ` +
				`${args.hubstaffOrganizationId} that succeeds replaces it.`
		);
	}
	if (state.authorizationState === 'EXPIRED') {
		warnings.push(
			'Hubstaff refused the authorization of this connection: the run ends AUTHORIZATION_EXPIRED until the ' +
				'connection is authorized again.'
		);
	}
	return warnings;
}

async function previewStartRun(args: StartRunArgs): Promise<WritePreview> {
	const path = `${HUBSTAFF_PATH}/${args.integrationId}`;
	const state = await apiClient.get<SyncStateRow>(`${path}/sync-state`);
	const page = await apiClient.get<RunPage>(`${path}/runs`);
	// A range the route refuses is refused before any planning
	const planned = rangeRefusalOf(args) ? undefined : plannedRunOf(state, args, Date.now());
	const effects = {
		run: { integrationId: args.integrationId, ...startBodyOf(args) },
		connection: {
			syncMode: state.syncMode,
			hubstaffOrganizationId: state.hubstaffOrganizationId ?? null,
			timeWatermark: state.timeWatermark ?? null,
			lastFullRunAt: state.lastFullRunAt ?? null,
			authorizationState: state.authorizationState
		},
		// Planned at the preview: the run plans its days again when it starts
		reads: planned?.window ?? null
	};
	return { effects, warnings: startWarningsOf(state, page?.items ?? [], args, planned) };
}

/**
 * Starts the run, sending the caller's key as the route's `Idempotency-Key`: a start tried again with it, from any
 * process of this server, answers the first run instead of starting another, as long as the route keeps the key.
 */
function startRun(args: StartRunArgs, { idempotencyKey }: WriteCommitContext) {
	// The route trims the key and keeps none that is blank: the key it would keep is checked, and sent. The write
	// convention refuses a commit without a key before this runs; one that reached it without one is refused here too
	const key = (idempotencyKey ?? '').trim();
	if (key.length < SHORTEST_IDEMPOTENCY_KEY) {
		throw new Error(
			`The start route takes an idempotencyKey of at least ${SHORTEST_IDEMPOTENCY_KEY} characters, spaces ` +
				'aside. Nothing was written.'
		);
	}
	const headers = { 'Idempotency-Key': key };
	return apiClient.post(`${HUBSTAFF_PATH}/${args.integrationId}/runs`, startBodyOf(args), { headers });
}

function registerStartRunTool(server: McpServer): void {
	registerWriteTool<StartRunArgs>(server, {
		name: 'hubstaff_sync_start',
		description:
			"Starts a run of a Hubstaff connection's sync: it imports the Hubstaff organization's projects, " +
			'clients and tasks, and its time, activities and screenshots over the days asked or, for a connection ' +
			'that imports the changes since the last run, over those changes. It can grow and join existing time ' +
			'entries of the same sessions. The run goes on after the answer; follow it with hubstaff_sync_get_run. ' +
			'The preview reads the connection and its runs, tells the days the run would read and whether it is ' +
			'full, as the run plans them when it starts, and warns when the route would refuse the run. Calls ' +
			'POST /integration/hubstaff/:integrationId/runs under INTEGRATION_EDIT, its preview GET ' +
			'/integration/hubstaff/:integrationId/sync-state and GET /integration/hubstaff/:integrationId/runs ' +
			'under INTEGRATION_VIEW, where FEATURE_HUBSTAFF_SYNC_RUNS is on. The idempotencyKey (at least ' +
			`${SHORTEST_IDEMPOTENCY_KEY} characters, spaces aside) goes to the route as its Idempotency-Key: a start ` +
			'tried again with it answers the run it started, from the answer the route keeps for a day, and after ' +
			'that from the run, which keeps the key.',
		schema: {
			integrationId: z
				.string()
				.uuid()
				.describe(
					'The Hubstaff connection (integration tenant), for example 6f1c2a4e-8b3d-4c5e-9f60-1a2b3c4d5e6f'
				),
			hubstaffOrganizationId: z
				.string()
				.regex(/^\d{1,20}$/, 'The Hubstaff id, digits only')
				.describe('The Hubstaff organization to import, for example 123456'),
			start: z
				.string()
				.regex(DAY, 'A day, for example 2026-12-01')
				.optional()
				.describe('The first day of the time imported, with end; needed for a first run'),
			end: z
				.string()
				.regex(DAY, 'A day, for example 2026-12-07')
				.optional()
				.describe('The last day of the time imported, with start'),
			full: z.boolean().optional().describe('Read the tasks of every project, whatever the mode')
		},
		metadata: {
			...HUBSTAFF_SYNC,
			permissions: ['INTEGRATION_EDIT', 'INTEGRATION_VIEW'],
			route: START_RUN,
			reads: [SYNC_STATE, RUNS],
			derivedEffects: true
		},
		annotations: TOOL_HINTS.destructive,
		staleTokenAdvice: STALE_TOKEN_ADVICE,
		preview: (args) => explained('Could not preview the Hubstaff sync run', () => previewStartRun(args)),
		commit: (args, context) => explained('Could not start the Hubstaff sync run', () => startRun(args, context))
	});
}

function registerListRunsTool(server: McpServer): void {
	registerReadTool<ListRunsArgs>(server, {
		name: 'hubstaff_sync_list_runs',
		description:
			"A Hubstaff connection's sync runs, newest first, fifty a page: each with its status, its outcome once " +
			'ended, the days it read, what it imported and the issues it left. Pass the cursor of the answer for the ' +
			'next page (nextCursor; none on the last page). Reads GET /integration/hubstaff/:integrationId/runs ' +
			'under INTEGRATION_VIEW, where ' +
			'FEATURE_HUBSTAFF_SYNC_RUNS is on.',
		schema: {
			integrationId: z.string().uuid().describe('The Hubstaff connection (integration tenant)'),
			cursor: z.string().min(1).optional().describe('The cursor an earlier page answered, for the next page')
		},
		metadata: { ...HUBSTAFF_SYNC, permissions: ['INTEGRATION_VIEW'], route: RUNS },
		read: ({ integrationId, cursor }) =>
			explained('Could not list the Hubstaff sync runs', () =>
				apiClient.get(`${HUBSTAFF_PATH}/${integrationId}/runs`, cursor ? { params: { cursor } } : undefined)
			)
	});
}

function registerGetRunTool(server: McpServer): void {
	registerReadTool<GetRunArgs>(server, {
		name: 'hubstaff_sync_get_run',
		description:
			'One Hubstaff sync run: where it is, what it imported, what it left and why, and how it ended. ' +
			'Reads GET /integration/hubstaff/:integrationId/runs/:runId under INTEGRATION_VIEW, where ' +
			'FEATURE_HUBSTAFF_SYNC_RUNS is on.',
		schema: {
			integrationId: z.string().uuid().describe('The Hubstaff connection (integration tenant)'),
			runId: z.string().uuid().describe('The run, for example the id hubstaff_sync_start answers')
		},
		metadata: { ...HUBSTAFF_SYNC, permissions: ['INTEGRATION_VIEW'], route: RUN },
		read: ({ integrationId, runId }) =>
			explained('Could not read the Hubstaff sync run', () =>
				apiClient.get(`${HUBSTAFF_PATH}/${integrationId}/runs/${runId}`)
			)
	});
}

/**
 * The Hubstaff sync tools, over the sync routes of the Hubstaff plugin: each call runs as the signed-in user, under
 * the route's permission. No answer carries the connection's tokens: the routes answer none.
 */
export function registerHubstaffSyncTools(server: McpServer): void {
	registerStartRunTool(server);
	registerListRunsTool(server);
	registerGetRunTool(server);
}
